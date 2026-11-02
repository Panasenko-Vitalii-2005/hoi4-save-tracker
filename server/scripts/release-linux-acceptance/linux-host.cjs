'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {check, exact, hash, sha, digits, uuid, SafetyError} = require('./safety.cjs');
const {inspectPath, readProtected, canonicalPath, ACCEPTANCE_ROOT, INPUT_ROOT} = require('./fixtures.cjs');
const {readCommand, jsonRead} = require('./read-command.cjs');
const {validatePlan} = require('./network.cjs');

const PATHS = Object.freeze({repository: '/home/tester/save-tracker', fixtureRoot: ACCEPTANCE_ROOT,
  inputRoot: INPUT_ROOT, evidenceRoot: '/home/tester/hoi4-release-evidence', scratchRoot: '/home/tester/hoi4-release-scratch'});
const CAPABILITIES = Object.freeze(['flock', 'fdInheritance', 'processGroups', 'startIdentity', 'procFd', 'pidfd']);
function validateLinuxPolicy(host) {
  const p = host.linux;
  exact(p, ['repository', 'evidenceRoot', 'scratchRoot', 'os', 'mounts', 'tools', 'networkPool', 'proposedSubnets', 'disposableAttestation'], 'LINUX_POLICY');
  for (const k of ['repository', 'evidenceRoot', 'scratchRoot']) check(p[k] === PATHS[k], 'LINUX_POLICY');
  exact(p.os, ['id', 'versionId', 'kernelRelease'], 'LINUX_POLICY');
  check(p.os.id === 'ubuntu' && typeof p.os.versionId === 'string' && p.os.versionId.length === 5 && /^\d{2}\.\d{2}$/.test(p.os.versionId) &&
    typeof p.os.kernelRelease === 'string' && /^[a-zA-Z0-9._+-]{1,128}$/.test(p.os.kernelRelease) && !/\s/.test(p.os.kernelRelease), 'LINUX_POLICY');
  exact(p.disposableAttestation, ['asserted', 'recordSha256'], 'LINUX_POLICY');
  check(p.disposableAttestation.asserted === true && sha(p.disposableAttestation.recordSha256), 'LINUX_POLICY');
  exact(p.tools, ['python', 'ip', 'flock', 'helperSha256'], 'LINUX_POLICY');
  for (const k of ['python', 'ip', 'flock']) {
    exact(p.tools[k], ['path', 'sha256'], 'LINUX_POLICY'); canonicalPath(p.tools[k].path, 'linux');
    check(p.tools[k].path.startsWith('/usr/') && sha(p.tools[k].sha256), 'LINUX_POLICY');
  }
  check(sha(p.tools.helperSha256) && Array.isArray(p.mounts) && p.mounts.length > 0 && p.mounts.length <= 16, 'LINUX_POLICY');
  const points = new Set();
  for (const m of p.mounts) {
    exact(m, ['point', 'id', 'device', 'root', 'fsType', 'sourceSha256', 'statDevice'], 'LINUX_POLICY');
    canonicalPath(m.point, 'linux');
    check(!points.has(m.point) && digits(m.id) && /^\d+:\d+$/.test(m.device) && m.root === '/' &&
      ['ext4', 'xfs', 'btrfs'].includes(m.fsType) && sha(m.sourceSha256) && digits(m.statDevice), 'LINUX_POLICY');
    points.add(m.point);
  }
  validatePlan(p);
}
function boundedRead(file, limit = 1024 * 1024, io = fs) {
  const fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(limit + 1); let size = 0, read;
    while (size < bytes.length && (read = io.readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += read;
    check(size <= limit, 'INSPECTION_INVALID'); return bytes.subarray(0, size).toString('utf8');
  } finally { io.closeSync(fd); }
}
function parseMounts(text) {
  check(typeof text === 'string' && text.length > 0 && text.length <= 1024 * 1024, 'MOUNT_UNSAFE');
  const unescape = s => s.replace(/\\(040|011|012|134)/g, (_, n) => String.fromCharCode(parseInt(n, 8)));
  const mounts = text.trimEnd().split('\n').map(line => {
    const f = line.split(' '), separator = f.indexOf('-');
    check(separator >= 6 && f.length >= separator + 4 && digits(f[0]) && /^\d+:\d+$/.test(f[2]), 'MOUNT_UNSAFE');
    return {id: f[0], device: f[2], root: unescape(f[3]), point: unescape(f[4]),
      options: f[5].split(','), fsType: f[separator + 1], sourceSha256: hash(unescape(f[separator + 2]))};
  });
  check(mounts.length <= 4096 && new Set(mounts.map(m => m.id)).size === mounts.length, 'MOUNT_UNSAFE');
  return mounts;
}
const within = (file, dir) => file === dir || file.startsWith(dir === '/' ? '/' : dir + '/');
function attestMounts(policy, mounts, devices) {
  for (const file of Object.values(PATHS)) {
    const candidates = mounts.filter(m => within(file, m.point)).sort((a,b) => b.point.length - a.point.length);
    check(new Set(candidates.map(m => m.point)).size === candidates.length, 'MOUNT_UNSAFE');
    const actual = candidates[0], expected = policy.mounts.find(m => m.point === actual?.point);
    check(actual && expected && actual.options.includes('rw') && actual.root === '/' &&
      ['id', 'device', 'root', 'fsType', 'sourceSha256'].every(k => actual[k] === expected[k]) &&
      devices[file] === expected.statDevice, 'MOUNT_UNSAFE');
    // No unreviewed nested bind/mount can hide state inside a checked root.
    check(mounts.every(m => !within(m.point, file) || m.point === actual.point), 'MOUNT_UNSAFE');
  }
  return hash({mounts, devices});
}
function parseProcStat(text, expectedPid) {
  check(typeof text === 'string' && text.length <= 16384, 'PROC_UNAVAILABLE');
  const close = text.lastIndexOf(')'), prefix = text.match(/^([1-9][0-9]*) \(/);
  check(prefix && Number(prefix[1]) === expectedPid && close > 0, 'PROC_UNAVAILABLE');
  const fields = text.slice(close + 1).trim().split(/\s+/);
  check(fields.length >= 20 && [fields[1], fields[2], fields[3], fields[19]].every(digits) &&
    BigInt(fields[19]) > 0n, 'PROC_UNAVAILABLE');
  return {pid: expectedPid, ppid: fields[1], pgid: fields[2], sid: fields[3], startTicks: fields[19]};
}
function validateCapabilities(value) {
  exact(value, CAPABILITIES, 'CAPABILITY_UNSUPPORTED');
  check(CAPABILITIES.every(k => ['SUPPORTED', 'UNSUPPORTED', 'NOT EXECUTED'].includes(value[k])), 'CAPABILITY_UNSUPPORTED');
  return {...value};
}
function publicHost(value) {
  exact(value, ['policyFingerprint', 'propertiesFingerprint', 'mountFingerprint', 'procFingerprint', 'properties', 'paths', 'disposable', 'dmiIdentity', 'capabilities']);
  check(['policyFingerprint', 'propertiesFingerprint', 'mountFingerprint', 'procFingerprint'].every(k => sha(value[k])) &&
    value.disposable === 'OPERATOR_ATTESTATION' && ['OBSERVED', 'UNAVAILABLE'].includes(value.dmiIdentity), 'LINUX_POLICY');
  exact(value.paths, Object.keys(PATHS));
  check(Object.keys(PATHS).every(k => value.paths[k] === PATHS[k]), 'LINUX_POLICY');
  exact(value.properties, ['os', 'versionId', 'kernelRelease', 'user', 'uid', 'architecture']);
  const p = value.properties;
  check(p.os === 'ubuntu' && typeof p.versionId === 'string' && p.versionId.length === 5 && /^\d{2}\.\d{2}$/.test(p.versionId) && typeof p.kernelRelease === 'string' &&
    /^[a-zA-Z0-9._+-]{1,128}$/.test(p.kernelRelease) && !/\s/.test(p.kernelRelease) &&
    p.user === 'tester' && Number.isSafeInteger(p.uid) && p.uid > 0 && p.architecture === 'x64', 'HOST_IDENTITY');
  return {...value, properties: {...p}, paths: {...PATHS}, capabilities: validateCapabilities(value.capabilities)};
}
function nativeHostAttestation(host) {
  try {
    check(process.platform === 'linux', 'HOST_REQUIRES_LINUX'); validateLinuxPolicy(host);
    const p = host.linux, options = {platform: 'linux', uid: process.getuid()};
    check(process.cwd() === PATHS.repository && path.resolve(__dirname, '../../..') === PATHS.repository &&
      os.userInfo().username === 'tester' && process.getuid() === host.identity.uid && process.arch === 'x64', 'HOST_IDENTITY');
    const devices = {};
    for (const [key, file] of Object.entries(PATHS)) devices[file] = String(inspectPath(file, {...options,
      kind: 'directory', privatePath: key !== 'repository'}).dev);
    // Conservative preservation: no existing fixture/receipt/lock tree is adopted
    // or bypassed by generating another random project.
    const existing = fs.opendirSync(ACCEPTANCE_ROOT);
    try {check(existing.readSync() === null, 'HOST_STATE_PRESENT');} finally {existing.closeSync();}
    const osText = readProtected('/usr/lib/os-release', {...options, uid: 0, privatePath: false}).toString('utf8');
    const field = key => {
      const lines = osText.split('\n').filter(l => l.startsWith(key + '='));
      check(lines.length === 1, 'HOST_IDENTITY'); return lines[0].slice(key.length + 1).replace(/^"([^"]*)"$/, '$1');
    };
    const actualOS = {id: field('ID'), versionId: field('VERSION_ID'), kernelRelease: os.release()};
    check(hash(actualOS) === hash(p.os), 'HOST_IDENTITY');
    const mounts = parseMounts(boundedRead('/proc/self/mountinfo'));
    const mountFingerprint = attestMounts(p, mounts, devices);
    let proc;
    try {
      proc = parseProcStat(boundedRead('/proc/self/stat', 16384), process.pid);
      const boot = boundedRead('/proc/sys/kernel/random/boot_id', 64).trim(); check(uuid(boot), 'PROC_UNAVAILABLE');
      const fd = fs.openSync('/proc/self/stat', fs.constants.O_RDONLY);
      try {
        check(fs.readdirSync('/proc/self/fd').includes(String(fd)) &&
          boundedRead(`/proc/self/fdinfo/${fd}`, 16384).includes('flags:'), 'PROC_UNAVAILABLE');
      } finally { fs.closeSync(fd); }
      proc.bootId = boot;
    } catch { throw new SafetyError('PROC_UNAVAILABLE'); }
    for (const tool of Object.values(p.tools).filter(t => typeof t === 'object')) {
      check(hash(readProtected(tool.path, {...options, uid: 0, privatePath: false, maxBytes: 128 * 1024 * 1024})) === tool.sha256, 'MISSING_PREREQUISITE');
    }
    check(process.execPath === host.docker.nodeExecutable && hash(readProtected(process.execPath,
      {...options, uid: 0, privatePath: false, maxBytes: 128 * 1024 * 1024})) === host.docker.nodeSha256, 'MISSING_PREREQUISITE');
    check(hash(readProtected(path.join(__dirname, 'capabilities.py'), {...options, privatePath: false})) === p.tools.helperSha256, 'MISSING_PREREQUISITE');
    return publicHost({policyFingerprint: hash(host), propertiesFingerprint: hash({actualOS, identity: host.identity}),
      mountFingerprint, procFingerprint: hash(proc), properties: {os: actualOS.id, versionId: actualOS.versionId,
        kernelRelease: actualOS.kernelRelease, user: 'tester', uid: process.getuid(), architecture: process.arch},
      paths: PATHS, disposable: 'OPERATOR_ATTESTATION', dmiIdentity: host.identity.dmiProductUuid === null ? 'UNAVAILABLE' : 'OBSERVED',
      capabilities: Object.fromEntries(CAPABILITIES.map(k => [k, 'NOT EXECUTED']))});
  } catch (e) { if (e instanceof SafetyError) throw e; throw new SafetyError('READ_FAILED'); }
}
function probeCapabilities(host, remainingMs) {
  // The helper revalidates the root-owned approval and fingerprint itself.
  const data = jsonRead(readCommand(host.linux.tools.python.path,
    ['-I', '-S', path.join(__dirname, 'capabilities.py'), '--probe', hash(host)],
    {remainingMs, cwd: host.linux.scratchRoot, maxBytes: 16384}));
  exact(data, ['complete', 'capabilities'], 'CAPABILITY_UNSUPPORTED');
  check(data.complete === true, 'CAPABILITY_UNSUPPORTED'); return validateCapabilities(data.capabilities);
}
module.exports = {PATHS, CAPABILITIES, validateLinuxPolicy, boundedRead, parseMounts, attestMounts, parseProcStat,
  validateCapabilities, publicHost, nativeHostAttestation, probeCapabilities};
