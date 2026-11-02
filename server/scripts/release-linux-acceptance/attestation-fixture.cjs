'use strict';
const assert = require('node:assert/strict');
const {hash} = require('./safety.cjs');
const {ACCEPTANCE_ROOT, INPUT_ROOT} = require('./fixtures.cjs');
const {HOST_APPROVAL, IMAGE_APPROVAL} = require('./preflight.cjs');
const gate = require('./docker-gate.cjs');
const {PATHS, CAPABILITIES} = require('./linux-host.cjs');
const id = text => `sha256:${hash(text)}`;
function fixture(profileId = require('../release-compose-compatibility.cjs').BASELINE) {
  const compat = require('../release-compose-compatibility.cjs'), profile = compat.profile(profileId);
  const config = {Env: ['SYNTHETIC_PASSWORD=must-not-be-logged'], Labels: {fixture: 'synthetic'}};
  const host = {schemaVersion: 2, disposable: true, acceptanceRoot: ACCEPTANCE_ROOT, inputRoot: INPUT_ROOT,
    identity: {platform: 'linux', architecture: 'x64', user: 'tester', uid: 1000,
      machineIdSha256: hash('machine'), dmiProductUuid: 'a925cc02-3bbc-46e1-937e-77de46c180a2', rootDevice: '2049'},
    docker: {context: 'default', endpoint: 'unix:///var/run/docker.sock',
      socket: {path: '/run/docker.sock', dev: '25', ino: '777', uid: 0, gid: 999, mode: 0o660},
      executable: '/usr/bin/docker', executableSha256: hash('docker'), composeExecutable: '/usr/libexec/docker/cli-plugins/docker-compose',
      composeSha256: hash('compose'), nodeExecutable: '/usr/bin/node', nodeSha256: hash('node'),
      configDirectory: `${INPUT_ROOT}/docker-config`, engineVersion: '29.9.1'}};
  host.linux = {repository: PATHS.repository, evidenceRoot: PATHS.evidenceRoot, scratchRoot: PATHS.scratchRoot,
    os: {id: 'ubuntu', versionId: '26.04', kernelRelease: '6.17.0-test'},
    mounts: [{point: '/', id: '1', device: '8:1', root: '/', fsType: 'ext4', sourceSha256: hash('/dev/sda1'), statDevice: '2049'}],
    tools: {python: {path: '/usr/bin/python3.14', sha256: hash('python')}, ip: {path: '/usr/sbin/ip', sha256: hash('ip')},
      flock: {path: '/usr/bin/flock', sha256: hash('flock')}, helperSha256: hash('probe helper')},
    networkPool: '172.29.0.0/16', proposedSubnets: ['172.29.1.0/24', '172.29.2.0/24', '172.29.3.0/24'],
    disposableAttestation: {asserted: true, recordSha256: hash('operator assertion only')}};
  const approval = {schemaVersion: 1, sourceRevision: '5'.repeat(40),
    artifactFiles: [{path: `${INPUT_ROOT}/fixtures/server.cjs`, sha256: hash('synthetic program')}],
    images: Object.fromEntries(['baseline', 'candidate', 'edge'].map(role => [role,
      {id: id(role), configSha256: hash(config), os: 'linux', architecture: 'amd64'}]))};
  const request = {hostApproval: HOST_APPROVAL, imageApproval: IMAGE_APPROVAL, expectHost: hash(host.identity), expectPolicy: hash(host),
    expectFixtures: hash(approval), expectDaemon: 'approved-disposable-daemon', expectEndpoint: host.docker.endpoint};
  const calls = {gets: [], contexts: 0, mutations: 0};
  const data = {runtime: {platform: 'linux', nodeVersion: 'v22.20.0'}, env: {}, facts: structuredClone(host.identity),
    context: {name: 'default', endpoint: host.docker.endpoint}, socket: structuredClone(host.docker.socket),
    version: {Version: '29.9.1', ApiVersion: '1.56', MinAPIVersion: '1.44'},
    daemon: {ID: request.expectDaemon, OSType: 'linux', Architecture: 'x86_64'},
    images: Object.fromEntries(Object.values(approval.images).map(image => [image.id,
      {Id: image.id, Config: structuredClone(config), Os: 'linux', Architecture: 'amd64'}])),
    files: {isolatedRoot: true, freshRunPath: true,
      artifactHashes: Object.fromEntries(approval.artifactFiles.map(f => [f.path, f.sha256])),
      binaryHashes: {[host.docker.executable]: host.docker.executableSha256,
        [host.docker.composeExecutable]: host.docker.composeSha256, [host.docker.nodeExecutable]: host.docker.nodeSha256}},
    hostEvidence: {policyFingerprint: hash(host), propertiesFingerprint: hash('actual OS and identity'), mountFingerprint: hash('mounts'),
      procFingerprint: hash('actual self proc'), properties: {os: 'ubuntu', versionId: '26.04', kernelRelease: '6.17.0-test',
        user: 'tester', uid: 1000, architecture: 'x64'}, paths: PATHS, disposable: 'OPERATOR_ATTESTATION', dmiIdentity: 'OBSERVED',
      capabilities: Object.fromEntries(CAPABILITIES.map(k => [k, 'NOT EXECUTED']))},
    capabilities: Object.fromEntries(CAPABILITIES.map(k => [k, 'SUPPORTED'])),
    routes: {v4: [{dst: 'default'}, {dst: '192.168.1.0/24'}], v6: [{dst: 'default'}, {dst: 'fe80::/64'}]},
    cli: {clientVersion: '29.9.1', serverVersion: '29.9.1', composeVersion: '5.6.0',
      daemon: {ID: request.expectDaemon, OSType: 'linux', Architecture: 'x86_64'}},
    containers: [], networks: [], volumes: {Volumes: [], Warnings: []}};
  host.schemaVersion = 3; host.docker.daemonId = request.expectDaemon; host.docker.compatibilityProfile = profile.id; host.docker.engineVersion = profile.engineVersion;
  host.docker.composeSha256 = profile.composeSha256 || host.docker.composeSha256;
  data.files.binaryHashes[host.docker.composeExecutable] = host.docker.composeSha256;
  data.version = {Version: profile.engineVersion, ApiVersion: profile.maxApi, MinAPIVersion: profile.minApi};
  Object.assign(data.daemon, {Driver: 'overlayfs', DriverStatus: [['driver-type', 'io.containerd.snapshotter.v1']]});
  Object.assign(data.cli, {clientVersion: profile.clientVersion, serverVersion: profile.engineVersion, composeVersion: profile.cliVersion,
    plugin: {path: host.docker.composeExecutable, sha256: host.docker.composeSha256, version: profile.cliVersion}});
  request.expectPolicy = hash(host); data.hostEvidence.policyFingerprint = request.expectPolicy;
  let namespace;
  const observer = {evidenceKind: 'MOCKED', runtime: () => data.runtime, environment: () => data.env,
    mutate: () => {calls.mutations++; throw Error('forbidden mutation');},
    cleanup: () => {calls.mutations++; throw Error('forbidden cleanup');},
    readApproval: (_file, role) => structuredClone(role === 'host' ? host : approval), hostFacts: () => structuredClone(data.facts),
    filesEvidence: (_host, _fixture, ns) => { namespace = ns; return structuredClone(data.files); },
    socket: () => structuredClone(data.socket), context: () => {calls.contexts++; return structuredClone(data.context);},
    hostAttestation: () => structuredClone(data.hostEvidence), capabilities: () => structuredClone(data.capabilities),
    compatibility: async () => ({compatibilityFingerprint:hash('MOCKED only')}),
    routes: () => structuredClone(data.routes), dockerCLI: () => structuredClone(data.cli),
    async get(endpoint, route, selected = profile) {
      assert.equal(endpoint, request.expectEndpoint); gate.requireRead('GET', route, selected); calls.gets.push(route);
      if (route.startsWith(compat.route(profile, '/networks/'))) {
        const n = data.networks.find(n => n.Id === route.split('/').at(-1)); return n && {...structuredClone(n), Containers: {}};
      }
      if (route === '/version') return structuredClone(data.version);
      if (route === compat.route(profile, '/info')) return structuredClone(data.daemon);
      if (route.includes('/images/')) return structuredClone(data.images[route.split('/')[3]]);
      if (route === compat.route(profile, '/containers/json?all=true')) return typeof data.containers === 'function' ? data.containers(namespace) : structuredClone(data.containers);
      if (route === compat.route(profile, '/networks')) return structuredClone(data.networks);
      if (route === compat.route(profile, '/volumes')) return structuredClone(data.volumes);
      throw Error('unexpected fake route');
    }};
  return {host, approval, request, observer, data, calls};
}
module.exports = {fixture};
