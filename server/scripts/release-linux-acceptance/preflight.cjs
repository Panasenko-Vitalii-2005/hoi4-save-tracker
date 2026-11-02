'use strict';
const fs = require('node:fs');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { check, exact, hash, sha, uuid, imageId, digits, SafetyError } = require('./safety.cjs');
const { ACCEPTANCE_ROOT, INPUT_ROOT, confined, canonicalPath, inspectPath, readProtected,
  makeNamespace, describeNamespace, requireUnused, validateInventory } = require('./fixtures.cjs');
const { requireNoOverrides, approvedEndpoint, inspectDefaultContext, readDockerCLI, localGet, imageRoute } = require('./docker-gate.cjs');
const {validateLinuxPolicy, nativeHostAttestation, probeCapabilities, publicHost, CAPABILITIES} = require('./linux-host.cjs');
const {attestNetwork, inspectNetworks} = require('./network.cjs');
const compat = require('../release-compose-compatibility.cjs');
function approvedProfile(host) {
  try { return compat.forDocker(host.docker); } catch { throw new SafetyError('UNSUPPORTED_VERSION'); }
}
const {readCommand, jsonRead} = require('./read-command.cjs');
const natives = new WeakSet();

const HOST_APPROVAL = '/etc/hoi4-release-acceptance/host.json';
const IMAGE_APPROVAL = `${INPUT_ROOT}/images.json`;
const pending = Object.freeze([
  'REAL_LINUX_CLI_SCENARIOS', 'NATIVE_PIDFD_AND_FLOCK_LIFECYCLE', 'ATOMIC_RESOURCE_RESERVATION',
  'NETWORK_RESERVATION_AND_ACTION_RECHECKS', 'INDEPENDENT_DISPOSABLE_VM_PROOF', 'COMPOSE_CREATOR_RUNTIME_EVIDENCE', 'E4_EVENTS_OBSERVER_NOT_IMPLEMENTED',
]);
function validateRequest(request) {
  exact(request, ['hostApproval', 'imageApproval', 'expectHost', 'expectPolicy', 'expectFixtures', 'expectDaemon', 'expectEndpoint']);
  check(request.hostApproval === HOST_APPROVAL && request.imageApproval === IMAGE_APPROVAL, 'UNSAFE_PATH');
  check(sha(request.expectHost) && sha(request.expectPolicy) && sha(request.expectFixtures) &&
    typeof request.expectDaemon === 'string' && !/\s/.test(request.expectDaemon) && /^[a-zA-Z0-9][a-zA-Z0-9:-]{5,127}$/.test(request.expectDaemon), 'INVALID_APPROVAL');
  approvedEndpoint(request.expectEndpoint);
}
function validateHostApproval(request, host) {
  exact(host, ['schemaVersion', 'disposable', 'identity', 'acceptanceRoot', 'inputRoot', 'docker', 'linux']);
  check([2, 3].includes(host.schemaVersion) && host.disposable === true && host.acceptanceRoot === ACCEPTANCE_ROOT &&
    host.inputRoot === INPUT_ROOT, 'HOST_IDENTITY');
  exact(host.identity, ['platform', 'architecture', 'user', 'uid', 'machineIdSha256', 'dmiProductUuid', 'rootDevice']);
  check(host.identity.platform === 'linux' && host.identity.architecture === 'x64' && host.identity.user === 'tester' &&
    Number.isSafeInteger(host.identity.uid) && host.identity.uid > 0 && sha(host.identity.machineIdSha256) &&
    (host.identity.dmiProductUuid === null || uuid(host.identity.dmiProductUuid)) && digits(host.identity.rootDevice), 'HOST_IDENTITY');
  check(hash(host.identity) === request.expectHost, 'HOST_IDENTITY');
  exact(host.docker, ['context', 'endpoint', 'socket', 'executable', 'executableSha256',
    'composeExecutable', 'composeSha256', 'nodeExecutable', 'nodeSha256', 'configDirectory', 'engineVersion', ...(host.schemaVersion === 3 ? ['compatibilityProfile', 'daemonId'] : [])]);
  if (host.schemaVersion === 2) check(host.docker.engineVersion === '29.9.1', 'INVALID_APPROVAL');
  const profile = approvedProfile(host);
  if (host.schemaVersion === 3) check(typeof host.docker.daemonId === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9:-]{5,127}$/.test(host.docker.daemonId) &&
    (request.expectDaemon === undefined || host.docker.daemonId === request.expectDaemon), 'DAEMON_IDENTITY');
  const d = host.docker;
  check(d.context === 'default', 'CONTEXT_REJECTED');
  check(d.endpoint === 'unix:///var/run/docker.sock' &&
    (request.expectEndpoint === undefined || d.endpoint === request.expectEndpoint), 'UNSAFE_SOCKET');
  exact(d.socket, ['path', 'dev', 'ino', 'uid', 'gid', 'mode']);
  check(d.socket.path === '/run/docker.sock' && digits(d.socket.dev) && digits(d.socket.ino) &&
    d.socket.uid === 0 && Number.isInteger(d.socket.gid) && d.socket.gid >= 0 &&
    Number.isInteger(d.socket.mode) && d.socket.mode >= 0 && d.socket.mode <= 0o777 &&
    (d.socket.mode & 0o007) === 0, 'UNSAFE_SOCKET');
  for (const [key, digest] of [['executable', 'executableSha256'], ['composeExecutable', 'composeSha256'], ['nodeExecutable', 'nodeSha256']]) {
    canonicalPath(d[key], 'linux');
    check(d[key].startsWith('/usr/') && sha(d[digest]), 'MISSING_PREREQUISITE');
  }
  check(d.configDirectory === `${INPUT_ROOT}/docker-config` && d.engineVersion === profile.engineVersion, 'INVALID_APPROVAL');
  validateLinuxPolicy(host);
  check(hash(host) === request.expectPolicy, 'LINUX_POLICY');
}
function validateApprovals(request, host, fixture) {
  validateHostApproval(request, host);
  exact(fixture, ['schemaVersion', 'sourceRevision', 'artifactFiles', 'images']);
  check(fixture.schemaVersion === 1 && typeof fixture.sourceRevision === 'string' && fixture.sourceRevision.length === 40 &&
    /^[a-f0-9]{40}$/.test(fixture.sourceRevision) &&
    hash(fixture) === request.expectFixtures && Array.isArray(fixture.artifactFiles) &&
    fixture.artifactFiles.length > 0 && fixture.artifactFiles.length <= 20, 'FIXTURE_IDENTITY');
  const paths = new Set();
  for (const file of fixture.artifactFiles) {
    exact(file, ['path', 'sha256']);
    confined(file.path, `${INPUT_ROOT}/fixtures`, 'linux');
    check(sha(file.sha256) && !paths.has(file.path), 'FIXTURE_IDENTITY'); paths.add(file.path);
  }
  exact(fixture.images, ['baseline', 'candidate', 'edge']);
  for (const image of Object.values(fixture.images)) {
    exact(image, ['id', 'configSha256', 'os', 'architecture']);
    check(imageId(image.id) && sha(image.configSha256) && image.os === 'linux' && image.architecture === 'amd64', 'FIXTURE_IDENTITY');
  }
  check(fixture.images.baseline.id !== fixture.images.candidate.id &&
    fixture.images.baseline.configSha256 === fixture.images.candidate.configSha256, 'FIXTURE_IDENTITY');
}
function validateFilesEvidence(host, fixture, evidence) {
  check(evidence && evidence.isolatedRoot === true && evidence.freshRunPath === true, 'UNSAFE_PATH');
  for (const file of fixture.artifactFiles) check(evidence.artifactHashes?.[file.path] === file.sha256, 'FIXTURE_IDENTITY');
  for (const [fileKey, digestKey] of [['executable', 'executableSha256'], ['composeExecutable', 'composeSha256'], ['nodeExecutable', 'nodeSha256']]) {
    check(evidence.binaryHashes?.[host.docker[fileKey]] === host.docker[digestKey], 'MISSING_PREREQUISITE');
  }
}
function validateSocket(expected, observed) {
  check(observed && hash(observed) === hash(expected), 'UNSAFE_SOCKET');
}
function normalizeInventory(containers, networks, volumes) {
  check(Array.isArray(containers) && Array.isArray(networks) && volumes && Array.isArray(volumes.Volumes) &&
    (!volumes.Warnings || (Array.isArray(volumes.Warnings) && volumes.Warnings.length === 0)), 'INVENTORY_INVALID');
  check(containers.every(c => c && Array.isArray(c.Names) && c.Names.every(n => typeof n === 'string')) &&
    networks.every(n => n && typeof n.Name === 'string') && volumes.Volumes.every(v => v && typeof v.Name === 'string'), 'INVENTORY_INVALID');
  const result = [
    ...containers.map(c => ({kind: 'container', id: c.Id, names: c.Names.map(n => n.replace(/^\//, '')), project: c.Labels?.['com.docker.compose.project'] ?? ''})),
    ...networks.map(n => ({kind: 'network', id: n.Id, names: [n.Name], project: n.Labels?.['com.docker.compose.project'] ?? ''})),
    ...volumes.Volumes.map(v => ({kind: 'volume', id: v.Name, names: [v.Name], project: v.Labels?.['com.docker.compose.project'] ?? ''})),
  ];
  validateInventory(result);
  return result.map(r => ({...r, names: [...r.names].sort()})).sort((a,b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
}
function provenance(observer, kind) {
  check(natives.has(observer) || ['MOCKED', 'SIMULATED'].includes(observer.evidenceKind), 'INVALID_APPROVAL');
  return natives.has(observer) ? kind : 'MOCKED';
}
function checkCLI(cli, expected, d, profile) {
  check(cli && cli.clientVersion === profile.clientVersion && cli.serverVersion === profile.engineVersion && cli.composeVersion === profile.cliVersion, 'UNSUPPORTED_VERSION');
  check(cli.plugin?.path === d.composeExecutable && cli.plugin.sha256 === d.composeSha256 && cli.plugin.version === profile.cliVersion, 'MISSING_PREREQUISITE');
  check(cli.daemon?.ID === expected, 'DAEMON_IDENTITY');
  check(cli.daemon.OSType === 'linux' && ['amd64', 'x86_64'].includes(cli.daemon.Architecture), 'DAEMON_OS');
}
async function runHostCheck(request, observer = nativeObserver()) {
  exact(request, ['hostApproval', 'expectHost', 'expectPolicy', 'approveScratchProbes']);
  check(request.hostApproval === HOST_APPROVAL && sha(request.expectHost) && sha(request.expectPolicy) &&
    (request.approveScratchProbes === undefined || request.approveScratchProbes === request.expectPolicy), 'LINUX_POLICY');
  const evidenceKind = provenance(observer, 'REAL_LINUX_READ_ONLY');
  let linuxObserved = false;
  try {
    const runtime = observer.runtime(); linuxObserved = runtime.platform === 'linux';
    check(linuxObserved, 'HOST_REQUIRES_LINUX');
    check(/^v22\./.test(runtime.nodeVersion), 'MISSING_PREREQUISITE'); requireNoOverrides(observer.environment());
    const host = observer.readApproval(request.hostApproval, 'host'); validateHostApproval(request, host);
    check(hash(observer.hostFacts()) === request.expectHost, 'HOST_IDENTITY');
    let hostEvidence = publicHost(observer.hostAttestation(host));
    check(hostEvidence.policyFingerprint === request.expectPolicy && hostEvidence.properties.uid === host.identity.uid &&
      hostEvidence.dmiIdentity === (host.identity.dmiProductUuid === null ? 'UNAVAILABLE' : 'OBSERVED'), 'HOST_IDENTITY');
    if (request.approveScratchProbes !== undefined) hostEvidence = publicHost({...hostEvidence, capabilities: observer.capabilities(host)});
    const after = publicHost(observer.hostAttestation(host));
    check(after.mountFingerprint === hostEvidence.mountFingerprint && after.propertiesFingerprint === hostEvidence.propertiesFingerprint &&
      hash(observer.hostFacts()) === request.expectHost && hash(observer.readApproval(request.hostApproval, 'host')) === request.expectPolicy, 'HOST_IDENTITY');
    const complete = CAPABILITIES.every(k => hostEvidence.capabilities[k] === 'SUPPORTED');
    return {scope: 'LINUX_HOST', status: complete ? 'PASS' : 'BLOCKED', evidenceKind,
      code: complete ? 'LINUX_CHECKED' : request.approveScratchProbes === undefined ? 'CAPABILITY_PENDING' : 'CAPABILITY_UNSUPPORTED', hostEvidence};
  } catch(e) {
    const error = e instanceof SafetyError ? e : new SafetyError('READ_FAILED');
    error.evidenceKind = linuxObserved ? evidenceKind : 'NONE'; throw error;
  }
}
async function runPreflight(request, observer = nativeObserver()) {
  validateRequest(request);return observePreflight(request,observer,false);
}
async function runCandidateInspection(request,observer=nativeObserver()) {
  check(request.imageApproval===`${INPUT_ROOT}/images.candidate.json`,'UNSAFE_PATH');
  validateRequest({...request,imageApproval:IMAGE_APPROVAL});return observePreflight(request,observer,true);
}
async function observePreflight(request, observer, candidateOnly) {
  const evidenceKind = provenance(observer, 'REAL_DOCKER_READ_ONLY');
  let linuxObserved = false, dockerStarted = false;
  try {
    const runtime = observer.runtime();
    linuxObserved = runtime.platform === 'linux'; check(linuxObserved, 'HOST_REQUIRES_LINUX');
    check(/^v22\./.test(runtime.nodeVersion), 'MISSING_PREREQUISITE');
    requireNoOverrides(observer.environment());
    const host = observer.readApproval(request.hostApproval, 'host');
    const fixture = observer.readApproval(request.imageApproval, 'images');
    validateApprovals(request, host, fixture);
    const profile = approvedProfile(host), route = suffix => compat.route(profile, suffix);
    const get = path => observer.get(request.expectEndpoint, path, profile);
    check(hash(observer.hostFacts()) === request.expectHost, 'HOST_IDENTITY');
    const namespace = makeNamespace(host.acceptanceRoot);
    validateFilesEvidence(host, fixture, observer.filesEvidence(host, fixture, describeNamespace(namespace)));
    const hostEvidence = publicHost(observer.hostAttestation(host));
    check(hostEvidence.policyFingerprint === request.expectPolicy && hostEvidence.properties.uid === host.identity.uid &&
      hostEvidence.dmiIdentity === (host.identity.dmiProductUuid === null ? 'UNAVAILABLE' : 'OBSERVED'), 'HOST_IDENTITY');
    const socket = observer.socket(host);
    validateSocket(host.docker.socket, socket);
    dockerStarted = true;
    const context = observer.context(host);
    check(context.name === host.docker.context && context.endpoint === request.expectEndpoint, 'CONTEXT_REJECTED');
    const version = await get('/version');
    check(version.Version === host.docker.engineVersion && version.ApiVersion === profile.maxApi && version.MinAPIVersion === profile.minApi, 'UNSUPPORTED_VERSION');
    const info = await get(route('/info'));
    if (profile.id === compat.RECOVERY) check(info.Driver === 'overlayfs' && Array.isArray(info.DriverStatus) &&
      JSON.stringify(info.DriverStatus).includes('containerd'), 'INSPECTION_INVALID');
    check(info.ID === request.expectDaemon, 'DAEMON_IDENTITY');
    check(info.OSType === 'linux' && ['x86_64', 'amd64'].includes(info.Architecture), 'DAEMON_OS');
    const cli = await observer.dockerCLI(host); checkCLI(cli, request.expectDaemon, host.docker, profile);
    for (const expected of Object.values(fixture.images)) {
      const image = await get(imageRoute(expected.id, profile));
      check(image.Id === expected.id && image.Os === expected.os && image.Architecture === expected.architecture &&
        image.Config && hash(image.Config) === expected.configSha256, 'FIXTURE_IDENTITY');
      require('./fixture-probe.cjs').validateRuntimeDefaults(image,expected.id===fixture.images.edge.id?'edge':'node');
    }
    if(!candidateOnly)await observer.compatibility(host,fixture,request.expectDaemon);
    const summaries = await get(route('/networks'));
    attestNetwork(host.linux, summaries, [], []);
    const networks = await inspectNetworks(get, profile, summaries);
    const routes = observer.routes(host);
    const networkEvidence = attestNetwork(host.linux, networks, routes.v4, routes.v6);
    const inventory = normalizeInventory(
      await get(route('/containers/json?all=true')),
      networks,
      await get(route('/volumes')),
    );
    requireUnused(namespace, inventory);
    const after = await get(route('/info'));
    check(after.ID === info.ID && after.OSType === info.OSType && after.Architecture === info.Architecture, 'DAEMON_IDENTITY');
    validateSocket(socket, observer.socket(host));
    checkCLI(await observer.dockerCLI(host), request.expectDaemon, host.docker, profile);
    const finalRoutes = observer.routes(host);
    const finalNetworks = await inspectNetworks(get, profile, await get(route('/networks')));
    check(attestNetwork(host.linux, finalNetworks, finalRoutes.v4, finalRoutes.v6).fingerprint ===
      networkEvidence.fingerprint, 'ISOLATION_CHANGED');
    const finalInventory = normalizeInventory(await get(route('/containers/json?all=true')), finalNetworks,
      await get(route('/volumes')));
    requireUnused(namespace, finalInventory); check(hash(finalInventory) === hash(inventory), 'ISOLATION_CHANGED');
    const finalHost = publicHost(observer.hostAttestation(host));
    check(finalHost.mountFingerprint === hostEvidence.mountFingerprint && finalHost.propertiesFingerprint === hostEvidence.propertiesFingerprint &&
      hash(observer.readApproval(request.hostApproval, 'host')) === request.expectPolicy &&
      hash(observer.readApproval(request.imageApproval, 'images')) === request.expectFixtures, 'HOST_IDENTITY');
    check(hash(observer.hostFacts()) === request.expectHost, 'HOST_IDENTITY');
    return Object.freeze({ status: 'PASS', scope: candidateOnly?'FIXTURE_CANDIDATE':'PREFLIGHT', code: candidateOnly?'CANDIDATE_CHECKED':'PREFLIGHT_PASSED',
      evidenceKind, executionEnabled: false, pending, hostEvidence, networkEvidence,
      dockerEvidence: {context: context.name, endpoint: context.endpoint, daemonId: info.ID, daemonOS: info.OSType,
        architecture: 'amd64', engineVersion: version.Version, composeVersion: cli.composeVersion, clientVersion: cli.clientVersion,
        compatibilityProfile: profile.id, directApi: profile.directApi, composeSdkApi: profile.composeSdkApi,
        minApi: version.MinAPIVersion, maxApi: version.ApiVersion, creatorVersion: profile.creatorVersion,
        proposedProject: describeNamespace(namespace).project, resourceCount: inventory.length},
      evidence: Object.freeze({hostFingerprint: request.expectHost, fixtureFingerprint: request.expectFixtures,
        daemonFingerprint: hash(info.ID), socketFingerprint: hash(socket), inventoryFingerprint: hash(inventory),
        sourceRevision: fixture.sourceRevision, engineVersion: version.Version}),
      checked: Object.freeze(['HOST', 'LOCAL_SOCKET', 'CONTEXT', 'DAEMON', 'IMMUTABLE_FIXTURES', 'PATHS', 'COLLISIONS']) });
  } catch (error) {
    const safe = error instanceof SafetyError ? error : new SafetyError('READ_FAILED');
    safe.evidenceKind = linuxObserved ? natives.has(observer) && !dockerStarted ? 'REAL_LINUX_READ_ONLY' : evidenceKind : 'NONE'; throw safe;
  }
}
function nativeObserver() {
  const started = performance.now();
  const remaining = () => { const left = 60000 - (performance.now() - started); check(left > 0, 'READ_FAILED'); return left; };
  function options() { return { platform: 'linux', uid: process.getuid() }; }
  function read(file, extra = {}) { return readProtected(file, { ...options(), ...extra }); }
  const observer = Object.freeze({
    evidenceKind: 'REAL_LINUX_READ_ONLY',
    runtime: () => ({platform: process.platform, nodeVersion: process.version}),
    environment: () => process.env,
    readApproval(file, role) {
      const protection = {...options(), uid: role === 'host' ? 0 : process.getuid(), privatePath: role !== 'host'};
      // The host record and every ancestor are root-owned, including readable
      // 0644 approval files. A user-owned directory cannot replace that record.
      return JSON.parse(readProtected(file, protection).toString('utf8'));
    },
    hostFacts() {
      const machine = fs.readFileSync('/etc/machine-id', 'utf8').trim();
      check(/^[a-f0-9]{32}$/.test(machine), 'HOST_IDENTITY');
      let dmiProductUuid;
      try { dmiProductUuid = fs.readFileSync('/sys/class/dmi/id/product_uuid', 'utf8').trim().toLowerCase(); }
      catch (e) {check(['EACCES', 'EPERM', 'ENOENT'].includes(e.code), 'HOST_IDENTITY'); dmiProductUuid = null;}
      return {platform: process.platform, architecture: process.arch, user: os.userInfo().username,
        uid: process.getuid(), machineIdSha256: hash(machine),
        dmiProductUuid,
        rootDevice: String(fs.statSync('/').dev)};
    },
    filesEvidence(host, fixture, namespace) {
      inspectPath(host.acceptanceRoot, {...options(), kind: 'directory'});
      inspectPath(host.inputRoot, {...options(), kind: 'directory'});
      confined(namespace.root, host.acceptanceRoot, 'linux');
      check(!fs.existsSync(namespace.root), 'PROJECT_COLLISION');
      check(process.execPath === host.docker.nodeExecutable, 'MISSING_PREREQUISITE');
      const binaryHashes = {};
      for (const key of ['executable', 'composeExecutable', 'nodeExecutable']) {
        const file = host.docker[key]; binaryHashes[file] = hash(read(file, {uid: 0, privatePath: false, maxBytes: 128 * 1024 * 1024}));
      }
      inspectPath(host.docker.configDirectory, {...options(), kind: 'directory'});
      check(JSON.stringify(fs.readdirSync(host.docker.configDirectory).sort()) === '["config.json"]', 'CONTEXT_REJECTED');
      const config = JSON.parse(read(`${host.docker.configDirectory}/config.json`).toString('utf8'));
      check(hash(config) === hash({}) || hash(config) === hash({auths: {}}), 'CONTEXT_REJECTED');
      const artifactHashes = Object.fromEntries(fixture.artifactFiles.map(file => [file.path, hash(read(file.path))]));
      require('./fixture-package.cjs').verifyInstalled(fixture,options());
      return {isolatedRoot: true, freshRunPath: true, artifactHashes, binaryHashes};
    },
    socket(host) {
      inspectPath('/run', {...options(), uid: 0, kind: 'directory', privatePath: false});
      inspectPath('/var', {...options(), uid: 0, kind: 'directory', privatePath: false});
      const alias = fs.lstatSync('/var/run');
      check(alias.isSymbolicLink() && alias.uid === 0 && fs.realpathSync('/var/run') === '/run' &&
        fs.realpathSync('/var/run/docker.sock') === host.docker.socket.path, 'UNSAFE_SOCKET');
      const s = fs.lstatSync(host.docker.socket.path);
      check(s.isSocket() && !s.isSymbolicLink(), 'UNSAFE_SOCKET');
      return {path: host.docker.socket.path, dev: String(s.dev), ino: String(s.ino), uid: s.uid, gid: s.gid, mode: s.mode & 0o777};
    },
    context: host => inspectDefaultContext(host.docker, remaining()),
    dockerCLI: host => readDockerCLI(host.docker, remaining),
    hostAttestation: host => {remaining(); return nativeHostAttestation(host);},
    capabilities: host => probeCapabilities(host, remaining()),
    compatibility: (host,fixture,daemonId)=>require('./fixture-probe.cjs').verifyCompatibility(host,fixture,{daemonId}),
    routes: host => ({v4: jsonRead(readCommand(host.linux.tools.ip.path, ['-j', '-4', 'route', 'show', 'table', 'all'], {remainingMs: remaining()})),
      v6: jsonRead(readCommand(host.linux.tools.ip.path, ['-j', '-6', 'route', 'show', 'table', 'all'], {remainingMs: remaining()}))}),
    get: (endpoint, route, profile) => localGet(endpoint, route, remaining(), profile),
  });
  const budgeted = Object.freeze(Object.fromEntries(Object.entries(observer).map(([key, value]) => [key,
    typeof value !== 'function' ? value : (...args) => {
      remaining(); const observed = value(...args);
      if (observed && typeof observed.then === 'function') return observed.then(data => {remaining(); return data;});
      remaining(); return observed;
    },
  ])));
  natives.add(budgeted); return budgeted;
}
module.exports = { HOST_APPROVAL, IMAGE_APPROVAL, validateRequest, validateHostApproval, validateApprovals, validateFilesEvidence,
  validateSocket, normalizeInventory, runHostCheck, runPreflight, runCandidateInspection, nativeObserver, pending, approvedProfile };
