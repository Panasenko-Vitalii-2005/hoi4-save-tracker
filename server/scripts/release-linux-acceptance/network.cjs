'use strict';
const net = require('node:net');
const {check, hash} = require('./safety.cjs');

function cidr(text, hostRoute = false) {
  check(typeof text === 'string' && text.length <= 80 && !/[\s%]/.test(text), 'NETWORK_INVALID');
  let [address, prefix, extra] = text.split('/');
  const family = net.isIP(address), bits = family === 4 ? 32 : 128;
  check(family && extra === undefined && (prefix !== undefined || hostRoute), 'NETWORK_INVALID');
  if (prefix === undefined) prefix = String(bits);
  check(/^(0|[1-9][0-9]{0,2})$/.test(prefix) && Number(prefix) <= bits, 'NETWORK_INVALID');
  let value;
  if (family === 4) value = address.split('.').reduce((a, n) => (a << 8n) + BigInt(n), 0n);
  else {
    if (address.includes('.')) {
      const tail = address.slice(address.lastIndexOf(':') + 1).split('.').map(Number);
      address = address.slice(0, address.lastIndexOf(':') + 1) +
        ((tail[0] << 8) + tail[1]).toString(16) + ':' + ((tail[2] << 8) + tail[3]).toString(16);
    }
    const halves = address.split('::'), left = halves[0] ? halves[0].split(':') : [],
      right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
    check(groups.length === 8, 'NETWORK_INVALID');
    value = groups.reduce((a, n) => (a << 16n) + BigInt('0x' + n), 0n);
  }
  const size = 1n << BigInt(bits - Number(prefix)), start = value / size * size;
  return {family, start, end: start + size - 1n, value, prefix: Number(prefix)};
}
const overlap = (a, b) => a.family === b.family && a.start <= b.end && b.start <= a.end;
function validatePlan(policy) {
  const pool = cidr(policy.networkPool);
  check(pool.family === 4 && pool.value === pool.start &&
    ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].some(p => {
      const privateRange = cidr(p); return pool.start >= privateRange.start && pool.end <= privateRange.end;
    }), 'NETWORK_INVALID');
  check(Array.isArray(policy.proposedSubnets) && policy.proposedSubnets.length === 3, 'NETWORK_INVALID');
  const planned = policy.proposedSubnets.map(s => cidr(s));
  for (const [i, p] of planned.entries()) {
    check(p.family === 4 && p.value === p.start && p.prefix >= 24 && p.prefix <= 28 &&
      p.start >= pool.start && p.end <= pool.end && planned.slice(0, i).every(q => !overlap(p, q)), 'NETWORK_INVALID');
  }
  return planned;
}
function attestNetwork(policy, networks, routes4, routes6) {
  const planned = validatePlan(policy), allocations = [];
  check(Array.isArray(networks) && networks.length <= 4096 && Array.isArray(routes4) &&
    Array.isArray(routes6) && routes4.length + routes6.length <= 8192, 'NETWORK_INVALID');
  for (const n of networks) {
    check(n && ['bridge', 'host', 'null'].includes(n.Driver) && typeof n.EnableIPv6 === 'boolean' && n.IPAM &&
      (Array.isArray(n.IPAM.Config) || (n.IPAM.Config === null && n.Driver !== 'bridge')), 'NETWORK_INVALID');
    const configs = n.IPAM.Config || [];
    check(configs.length <= 32, 'NETWORK_INVALID');
    let ipv6 = false;
    for (const c of configs) {
      check(c && typeof c.Subnet === 'string', 'NETWORK_INVALID');
      const subnet = cidr(c.Subnet); allocations.push(subnet); ipv6 ||= subnet.family === 6;
      if (c.IPRange) {const range = cidr(c.IPRange); check(range.family === subnet.family && range.start >= subnet.start && range.end <= subnet.end, 'NETWORK_INVALID');}
    }
    check(!n.EnableIPv6 || ipv6, 'NETWORK_INVALID');
  }
  for (const [routes, family] of [[routes4, 4], [routes6, 6]]) for (const r of routes) {
    check(r && typeof r.dst === 'string', 'NETWORK_INVALID');
    // A default gateway is not an allocated conflicting private subnet.
    if (r.dst === 'default') continue;
    const route = cidr(r.dst, true); check(route.family === family, 'NETWORK_INVALID');
    if (route.prefix !== 0) allocations.push(route);
  }
  check(planned.every(p => allocations.every(a => !overlap(p, a))), 'NETWORK_COLLISION');
  const ordered = values => [...values].sort((a,b) => hash(a).localeCompare(hash(b)));
  return Object.freeze({fingerprint: hash({networks: ordered(networks), routes4: ordered(routes4), routes6: ordered(routes6)}), proposedSubnets: [...policy.proposedSubnets],
    reservation: 'NOT RESERVED', ipv6Inspected: true});
}
function detailedNetwork(n) {
  const {sha} = require('./safety.cjs');
  check(n && sha(n.Id) && typeof n.Name === 'string' && n.Name.length > 0 &&
    n.Containers && typeof n.Containers === 'object' && !Array.isArray(n.Containers) &&
    Object.keys(n.Containers).length <= 4096, 'NETWORK_INVALID');
  for (const [id, e] of Object.entries(n.Containers)) check(sha(id) && e && typeof e.Name === 'string' &&
    sha(e.EndpointID) && ['IPv4Address', 'IPv6Address', 'MacAddress'].every(k => typeof e[k] === 'string'), 'NETWORK_INVALID');
  return n;
}
async function inspectNetworks(get, profile, summaries) {
  const compat = require('../release-compose-compatibility.cjs'), {sha} = require('./safety.cjs');
  compat.validated(profile);
  check(Array.isArray(summaries) && summaries.length <= 128, 'NETWORK_INVALID');
  const ids = new Set(), result = []; let bytes = 0;
  for (const summary of summaries) {
    check(summary && sha(summary.Id) && !ids.has(summary.Id), 'NETWORK_INVALID'); ids.add(summary.Id);
    const actual = detailedNetwork(await get(compat.route(profile, `/networks/${summary.Id}`)));
    check(Object.entries(summary).every(([k,v]) => k !== 'Containers' && Object.hasOwn(actual, k) && hash(actual[k]) === hash(v)), 'NETWORK_INVALID');
    bytes += Buffer.byteLength(JSON.stringify(actual)); check(bytes <= 8 * 1024 * 1024, 'NETWORK_INVALID');
    result.push(actual);
  }
  const again = await get(compat.route(profile, '/networks'));
  const sorted = values => values.slice().sort((a,b) => a.Id.localeCompare(b.Id));
  check(Array.isArray(again) && hash(sorted(again)) === hash(sorted(summaries)), 'ISOLATION_CHANGED');
  return sorted(result);
}
module.exports = {cidr, overlap, validatePlan, attestNetwork, detailedNetwork, inspectNetworks};
