'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { hash, sha, uuid, imageId, SafetyError } = require('./safety.cjs');
const { SCENARIOS, selectScenarios } = require('./scenarios.cjs');
const { ACCEPTANCE_ROOT, INPUT_ROOT, canonicalPath, confined, inspectPath, readProtected,
  makeNamespace, describeNamespace, requireUnused, resourceGate } = require('./fixtures.cjs');
const { HOST_APPROVAL, IMAGE_APPROVAL, runPreflight } = require('./preflight.cjs');
const gate = require('./docker-gate.cjs');
const { createOwnershipRegistry } = require('./ownership.cjs');
const { result, failure, humanSummary, selfTestResult } = require('./report.cjs');
const { compareInventory, observationSession } = require('./observe.cjs');
const { parse, main, exitCode } = require('./main.cjs');
const id = text => `sha256:${hash(text)}`;

const {fixture} = require('./attestation-fixture.cjs');

async function rejected(change, code) {
  const f = fixture(); change(f);
  await assert.rejects(runPreflight(f.request, f.observer), {code});
  assert.equal(f.calls.mutations, 0);
  return f;
}

test('positive controlled preflight checks identities and all immutable images but verifies no scenario', async () => {
  const f = fixture(); const observed = await runPreflight(f.request, f.observer);
  assert.equal(observed.status, 'PASS'); assert.equal(observed.evidenceKind, 'MOCKED'); assert.equal(observed.executionEnabled, false);
  assert.equal(f.calls.gets.filter(p => p.includes('/images/')).length, 3);
  assert.equal(f.calls.gets.filter(p => p === '/v1.56/info').length, 2);
  const report = result(observed);
  assert.equal(report.evidence.hostFingerprint, f.request.expectHost);
  assert.equal(report.evidence.daemonFingerprint, hash(f.request.expectDaemon));
  assert(!JSON.stringify(report).includes('must-not-be-logged'));
  assert(report.scenarios.every(s => s.status === 'NOT EXECUTED' && s.verification === 'NOT VERIFIED'));
});
for (const [name, change, code] of [
  ['wrong daemon', f => {f.data.daemon.ID = 'foreign';}, 'DAEMON_IDENTITY'],
  ['remote endpoint', f => {f.request.expectEndpoint = 'ssh://example.invalid';}, 'UNSAFE_SOCKET'],
  ['localhost TCP is still remote transport', f => {f.request.expectEndpoint = 'tcp://127.0.0.1:2375';}, 'UNSAFE_SOCKET'],
  ['wrong daemon OS', f => {f.data.daemon.OSType = 'windows';}, 'DAEMON_OS'],
  ['wrong daemon architecture', f => {f.data.daemon.Architecture = 'aarch64';}, 'DAEMON_OS'],
  ['unknown approved context', f => {f.host.docker.context = 'production';}, 'CONTEXT_REJECTED'],
  ['unknown actual context', f => {f.data.context.name = 'other';}, 'CONTEXT_REJECTED'],
  ['context endpoint drift', f => {f.data.context.endpoint = 'unix:///tmp/other.sock';}, 'CONTEXT_REJECTED'],
  ['wrong socket inode', f => {f.data.socket.ino = '778';}, 'UNSAFE_SOCKET'],
  ['world-accessible socket approval', f => {f.host.docker.socket.mode = 0o666;}, 'UNSAFE_SOCKET'],
  ['non-Linux host', f => {f.data.runtime.platform = 'win32';}, 'HOST_REQUIRES_LINUX'],
  ['missing Node prerequisite', f => {f.data.runtime.nodeVersion = 'v20.0.0';}, 'MISSING_PREREQUISITE'],
  ['missing approved executable', f => {delete f.data.files.binaryHashes[f.host.docker.executable];}, 'MISSING_PREREQUISITE'],
  ['changed executable bytes', f => {f.data.files.binaryHashes[f.host.docker.executable] = hash('changed');}, 'MISSING_PREREQUISITE'],
  ['hostname alone cannot establish host identity', f => {f.data.facts.machineIdSha256 = hash('foreign');}, 'HOST_IDENTITY'],
  ['wrong disk device', f => {f.data.facts.rootDevice = '999';}, 'HOST_IDENTITY'],
  ['numeric disk identity cannot replace canonical string', f => {f.host.identity.rootDevice = 2049; f.request.expectHost = hash(f.host.identity);}, 'HOST_IDENTITY'],
  ['missing disposable approval', f => {f.host.disposable = false;}, 'HOST_IDENTITY'],
  ['unsafe fixture root', f => {f.host.acceptanceRoot = '/srv/production';}, 'HOST_IDENTITY'],
  ['missing isolated root evidence', f => {f.data.files.isolatedRoot = false;}, 'UNSAFE_PATH'],
  ['already existing run path', f => {f.data.files.freshRunPath = false;}, 'UNSAFE_PATH'],
  ['altered image bytes', f => {f.data.images[id('candidate')].Id = id('foreign');}, 'FIXTURE_IDENTITY'],
  ['altered image defaults', f => {f.data.images[id('candidate')].Config.Env.push('UNAPPROVED=1');}, 'FIXTURE_IDENTITY'],
  ['wrong image platform', f => {f.data.images[id('candidate')].Architecture = 'arm64';}, 'FIXTURE_IDENTITY'],
  ['altered fixture program', f => {f.data.files.artifactHashes[f.approval.artifactFiles[0].path] = hash('other');}, 'FIXTURE_IDENTITY'],
  ['tampered fixture approval', f => {f.approval.sourceRevision = '6'.repeat(40);}, 'FIXTURE_IDENTITY'],
  ['unsafe artifact path even with a new bundle digest', f => {f.approval.artifactFiles[0].path = '/srv/production/secret'; f.request.expectFixtures = hash(f.approval);}, 'UNSAFE_PATH'],
  ['mutable image reference even when reapproved', f => {f.approval.images.candidate.id = 'node:latest'; f.request.expectFixtures = hash(f.approval);}, 'FIXTURE_IDENTITY'],
  ['newline-suffixed image reference', f => {f.approval.images.candidate.id += '\n'; f.request.expectFixtures = hash(f.approval);}, 'FIXTURE_IDENTITY'],
  ['unreviewed Engine version', f => {f.data.version.Version = '30.0.0';}, 'UNSUPPORTED_VERSION'],
  ['unsupported minimum API', f => {f.data.version.MinAPIVersion = '1.57';}, 'UNSUPPORTED_VERSION'],
  ['missing volume inventory', f => {f.data.volumes = {Volumes: null};}, 'INVENTORY_INVALID'],
  ['inventory warning', f => {f.data.volumes.Warnings = ['secret unsafe diagnostics'];}, 'INVENTORY_INVALID'],
]) test(`preflight refuses ${name}`, () => rejected(change, code));

for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_API_VERSION', 'DOCKER_CONFIG', 'DOCKER_DEFAULT_PLATFORM', 'COMPOSE_FILE', 'NODE_OPTIONS', 'LD_PRELOAD', 'HTTP_PROXY', 'BASH_ENV']) {
  test(`ambient ${key} rejected before Docker observation`, async () => {
    const f = await rejected(f => {f.data.env[key] = 'must-not-be-logged';}, 'ENVIRONMENT_OVERRIDE');
    assert.equal(f.calls.contexts, 0); assert.equal(f.calls.gets.length, 0);
  });
}
test('daemon drift between before/after observations fails closed', async () => {
  const f = fixture(), get = f.observer.get; let count = 0;
  f.observer.get = async (...args) => {const value = await get(...args); if (args[1] === '/v1.56/info' && ++count === 2) value.ID = 'foreign'; return value;};
  await assert.rejects(runPreflight(f.request, f.observer), {code: 'DAEMON_IDENTITY'});
});
test('project collision includes stopped containers and not merely running services', async () => {
  await rejected(f => {f.data.containers = ns => [{Id: hash('stopped'), Names: ['/retained'], State: 'exited', Labels: {'com.docker.compose.project': ns.project}}];}, 'PROJECT_COLLISION');
});
test('generated name collision is rejected even without project label', async () => {
  await rejected(f => {f.data.containers = ns => [{Id: hash('stopped'), Names: [`/${ns.project}_backend`], Labels: {}}];}, 'PROJECT_COLLISION');
});
test('missing explicit daemon approval never falls back to an ambient/default daemon', async () => {
  const f = await rejected(f => {delete f.request.expectDaemon;}, 'INVALID_APPROVAL');
  assert.equal(f.calls.contexts, 0);
});

test('read failure and missing image evidence block without raw Docker diagnostics', async () => {
  for (const missingImage of [false, true]) {
    const f = fixture();
    if (missingImage) delete f.data.images[id('edge')];
    else f.observer.get = async () => {throw Error('RAW_DOCKER_PASSWORD_TOKEN');};
    let rejected;
    await assert.rejects(runPreflight(f.request, f.observer), error => {rejected = error; return error.code === 'READ_FAILED';});
    const report = failure(rejected, 'PREFLIGHT');
    assert.equal(report.status, 'BLOCKED'); assert.equal(f.calls.mutations, 0);
    assert(!JSON.stringify(report).includes('RAW_DOCKER_PASSWORD_TOKEN'));
  }
});

test('immutable identity validators reject trailing newlines instead of regex end-anchor ambiguity', () => {
  assert.equal(sha(hash('approved') + '\n'), false);
  assert.equal(imageId(id('approved') + '\n'), false);
  assert.equal(uuid('a925cc02-3bbc-46e1-937e-77de46c180a2\n'), false);
});

function fakeFs(overrides = {}) {
  const defaults = {dev: 1, ino: 2, nlink: 1, uid: 1000, mode: 0o100600, size: 2, mtimeMs: 1, ctimeMs: 1,
    isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false};
  const info = {...defaults, ...overrides}; let opens = 0, closed = false;
  const io = {lstatSync(file) {return file === '/safe/data.json' ? info : {...defaults, uid: 0, mode: 0o40755, isDirectory: () => true, isFile: () => false};},
    realpathSync: file => file, openSync: () => {opens++; return 5;}, closeSync: () => {closed = true;},
    readFileSync: () => Buffer.from('{}'), fstatSync: () => ({...info})};
  return {io, options: {io, platform: 'linux', uid: 1000}, opens: () => opens, closed: () => closed};
}
test('protected file reader validates original identity and closes its own descriptor', () => {
  const f = fakeFs(); assert.equal(readProtected('/safe/data.json', f.options).toString(), '{}');
  assert.equal(f.opens(), 1); assert.equal(f.closed(), true);
});
for (const [name, change] of [
  ['symlink', {isSymbolicLink: () => true}], ['hardlink', {nlink: 2}],
  ['foreign owner', {uid: 2000}], ['world-writable file', {mode: 0o100666}], ['oversized file', {size: 1024 * 1024 + 1}],
]) test(`protected reader rejects ${name} before open`, () => {
  const f = fakeFs(change); assert.throws(() => readProtected('/safe/data.json', f.options), {code: 'UNSAFE_PATH'}); assert.equal(f.opens(), 0);
});
test('symlink ancestor escape cannot pass canonical-path validation', () => {
  const f = fakeFs(), stat = f.io.lstatSync;
  f.io.lstatSync = file => file === '/safe' ? {...stat(file), isSymbolicLink: () => true} : stat(file);
  f.io.realpathSync = file => file === '/safe' ? '/production' : file;
  assert.throws(() => inspectPath('/safe/data.json', f.options), {code: 'UNSAFE_PATH'});
});
test('directory writable by another user is rejected', () => {
  const f = fakeFs(), stat = f.io.lstatSync;
  f.io.lstatSync = file => file === '/safe' ? {...stat(file), mode: 0o40777} : stat(file);
  assert.throws(() => inspectPath('/safe/data.json', f.options), {code: 'UNSAFE_PATH'});
});

test('root-only approval protection rejects a user-owned ancestor even for a root-owned final file', () => {
  const f = fakeFs({uid: 0, mode: 0o100644}), stat = f.io.lstatSync;
  f.io.lstatSync = file => file === '/safe' ? {...stat(file), uid: 1000} : stat(file);
  assert.throws(() => readProtected('/safe/data.json', {...f.options, uid: 0, privatePath: false}), {code: 'UNSAFE_PATH'});
  assert.equal(f.opens(), 0);
});
test('protected reader detects descriptor replacement and post-read writes', () => {
  const f = fakeFs(); f.io.fstatSync = () => ({...f.io.lstatSync('/safe/data.json'), ino: 999});
  assert.throws(() => readProtected('/safe/data.json', f.options), {code: 'FILE_CHANGED'}); assert.equal(f.closed(), true);
  const g = fakeFs(); let calls = 0;
  g.io.fstatSync = () => ({...g.io.lstatSync('/safe/data.json'), ctimeMs: ++calls});
  assert.throws(() => readProtected('/safe/data.json', g.options), {code: 'FILE_CHANGED'}); assert.equal(g.closed(), true);
});
for (const file of ['/safe/../production/file', '/safe/./file', '/safe//file', '/safe2/file', '/safe/link/../../etc/passwd', 'relative/file', '/safe/file\0bad', '/safe\\escape']) {
  test(`path traversal/confinement refuses ${JSON.stringify(file)}`, () => assert.throws(() => confined(file, '/safe', 'linux'), {code: 'UNSAFE_PATH'}));
}
test('Windows path rules reject UNC and alternate data streams', () => {
  assert.throws(() => canonicalPath('\\\\server\\share\\file', 'win32'), {code: 'UNSAFE_PATH'});
  assert.throws(() => canonicalPath('D:\\safe\\file:stream', 'win32'), {code: 'UNSAFE_PATH'});
});

test('namespace handles cannot be forged from public names, and resources have exact role allowlists', () => {
  const ns = makeNamespace(), description = describeNamespace(ns), r = resourceGate(ns, []);
  assert.throws(() => describeNamespace({...description}), {code: 'RESOURCE_UNOWNED'});
  assert.throws(() => r.validateCreationIntent('toString', 'unrelated'), {code: 'RESOURCE_UNOWNED'});
  assert.equal(r.validateCreationIntent('container', `${description.project}_backend`).executionEnabled, false);
  for (const name of ['production', 'hoi4-release-test-fe1fbc24_backend', `${description.project}_foreign`]) {
    assert.throws(() => r.validateCreationIntent('container', name), {code: 'RESOURCE_UNOWNED'});
  }
});
for (const kind of ['container', 'network', 'volume']) test(`pre-existing ${kind} namespace collision denied`, () => {
  const ns = makeNamespace(), description = describeNamespace(ns);
  assert.throws(() => requireUnused(ns, [{kind, id: kind === 'volume' ? 'retained' : hash(kind), names: ['retained'], project: description.project}]), {code: 'PROJECT_COLLISION'});
});
test('unresolved operation fences and partial receipts cannot be cleared or bypassed by cleanup', () => {
  const r = resourceGate(makeNamespace(), []);
  for (const state of [undefined, {}, {fencePresent: true}, {fencePresent: false, receiptResolved: false},
    {fencePresent: false, receiptResolved: true, descendantsSettled: false, daemonSettled: true}]) {
    assert.throws(() => r.cleanup({allowDestructiveCleanup: true}, state), {code: 'UNRESOLVED_STATE'});
  }
  assert.throws(() => r.deleteFence(), {code: 'UNRESOLVED_STATE'});
  assert.throws(() => r.cleanup({}, {}), {code: 'CLEANUP_APPROVAL'});
});
test('cleanup cannot adopt an unrelated resource even with explicit approval and settled state', () => {
  const r = resourceGate(makeNamespace(), []);
  assert.throws(() => r.cleanup({allowDestructiveCleanup: true, id: hash('foreign')},
    {fencePresent: false, receiptResolved: true, descendantsSettled: true, daemonSettled: true}), {code: 'RESOURCE_UNOWNED'});
  assert.throws(() => gate.cleanup(), {code: 'CLEANUP_DISABLED'});
});

function processModel() {
  const identity = {pid: 4100, ppid: 4000, pgid: 4100, sid: 4100, uid: 1000, startTicks: '123456',
    bootId: 'a925cc02-3bbc-46e1-937e-77de46c180a2', executableSha256: hash('node'), cgroup: `/hoi4-p2b/${'a'.repeat(32)}`};
  const child = {}, pidfd = {}; const signals = [];
  const data = {identity, pidfd: true, nonce: true, members: [identity.pid]};
  const backend = {evidenceKind: 'MOCKED',
    spawnOwned: spec => ({child, identity: structuredClone(identity), pidfd, readyNonce: data.nonce ? spec.nonce : 'forged'}),
    observe: ref => {assert.equal(ref, child); return structuredClone(data.identity);},
    pidfdMatches: (fd, ref) => fd === pidfd && ref === child && data.pidfd,
    sendPidfdSignal: (fd, signal) => {assert.equal(fd, pidfd); signals.push(signal);},
    groupMembers: () => data.members};
  const registry = createOwnershipRegistry({backend, programs: {operator: hash('node')}});
  return {registry, backend, data, signals};
}
test('no native process launch/signaling backend is enabled', () => {
  assert.throws(() => createOwnershipRegistry().launch('operator'), {code: 'SIGNALING_DISABLED'});
  assert.throws(() => createOwnershipRegistry({backend: {evidenceKind: 'REAL_OPERATOR_CLI'}}), {code: 'SIGNALING_DISABLED'});
});
test('process capability is bound to launcher identity and cannot be forged by PID substitution', () => {
  const f = processModel(), owned = f.registry.launch('operator');
  const copied = f.registry.describe(owned);
  assert.throws(() => f.registry.signal({...copied, pid: 1}, 'SIGKILL'), {code: 'PROCESS_UNOWNED'});
  assert.throws(() => f.registry.signal(4100, 'SIGTERM'), {code: 'PROCESS_UNOWNED'});
  assert.throws(() => f.registry.signal({}, 'SIGTERM'), {code: 'PROCESS_UNOWNED'});
  assert.equal(f.signals.length, 0);
  f.registry.signal(owned, 'SIGTERM'); assert.deepEqual(f.signals, ['SIGTERM']); // mock callback, never process.kill
});
for (const [key, value] of [['pid', 1], ['startTicks', '999999'], ['bootId', 'b925cc02-3bbc-46e1-937e-77de46c180a2'],
  ['executableSha256', hash('foreign')], ['uid', 2000], ['pgid', 9999], ['cgroup', `/hoi4-p2b/${'b'.repeat(32)}`]]) {
  test(`identity drift/PID reuse ${key} denied before mock signal`, () => {
    const f = processModel(), owned = f.registry.launch('operator'); f.data.identity[key] = value;
    assert.throws(() => f.registry.signal(owned, 'SIGKILL'), error => ['PROCESS_CHANGED', 'PROCESS_UNOWNED'].includes(error.code));
    assert.equal(f.signals.length, 0);
  });
}
test('a missing or closed pidfd cannot fall back to numeric kill', () => {
  const f = processModel(), owned = f.registry.launch('operator'); f.data.pidfd = false;
  assert.throws(() => f.registry.signal(owned, 'SIGTERM'), {code: 'PIDFD_REQUIRED'}); assert.equal(f.signals.length, 0);
});
test('ready-barrier ownership nonce cannot be omitted or forged', () => {
  const f = processModel(); f.data.nonce = false;
  assert.throws(() => f.registry.launch('operator'), {code: 'PROCESS_CHANGED'});
});
test('mixed/unowned process groups are rejected and group signaling is always disabled', () => {
  const f = processModel(), owned = f.registry.launch('operator');
  assert.equal(f.registry.validateGroup([owned], 4100).executionEnabled, false);
  f.data.members.push(9999);
  assert.throws(() => f.registry.validateGroup([owned], 4100), {code: 'GROUP_REJECTED'});
  assert.throws(() => f.registry.validateGroup([{}], 4100), {code: 'GROUP_REJECTED'});
  assert.throws(() => f.registry.signalGroup(-1, 'SIGKILL'), {code: 'GROUP_REJECTED'});
  assert.equal(f.signals.length, 0);
});

test('read-only adapter permits only fixed GETs and immutable image requests', () => {
  gate.requireRead('GET', '/version'); gate.requireRead('GET', gate.imageRoute(id('baseline')));
  for (const [method, route] of [['POST', '/containers/create'], ['DELETE', '/v1.56/volumes/foreign'],
    ['GET', '//example.invalid'], ['GET', '/v1.56/images/node:latest/json'], ['GET', '/events'], ['POST', '/v1.56/containers/prune']]) {
    assert.throws(() => gate.requireRead(method, route), {code: 'READ_NOT_ALLOWED'});
  }
  assert.throws(() => gate.requireRead('GET', gate.imageRoute(id('baseline')) + '\n'), {code: 'READ_NOT_ALLOWED'});
  assert.throws(() => gate.mutate('prune'), {code: 'EXECUTION_DISABLED'});
  assert.throws(() => gate.executeScenario('P2B-01'), {code: 'EXECUTION_DISABLED'});
});

// Transport fakes replace http.get only for these sequential tests. No socket
// is opened; this exercises the production reader's response/error boundaries.
for (const [name, statusCode, chunks, expected] of [
  ['valid JSON', 200, [Buffer.from('{"ID":"synthetic"}')], 'PASS'],
  ['HTTP failure', 500, [Buffer.from('RAW_DOCKER_SECRET')], 'READ_FAILED'],
  ['redirect', 302, [Buffer.from('{}')], 'READ_FAILED'],
  ['invalid JSON', 200, [Buffer.from('RAW_DOCKER_SECRET')], 'READ_FAILED'],
  ['oversized trailing whitespace after valid JSON', 200, [Buffer.from('{}'), Buffer.alloc(8 * 1024 * 1024, ' ')], 'READ_FAILED'],
]) test(`bounded read-only transport handles ${name} without raw diagnostics`, async () => {
  const original = http.get; let calls = 0;
  http.get = (options, callback) => {
    calls++; assert.equal(options.socketPath, '/var/run/docker.sock');
    assert.equal(options.path, '/v1.56/info'); assert.equal(options.method, 'GET');
    const request = new EventEmitter(); request.destroy = () => request.emit('close');
    setImmediate(() => {
      const response = Object.assign(new EventEmitter(), {statusCode}); callback(response);
      for (const chunk of chunks) response.emit('data', chunk);
      response.emit('end'); request.emit('close');
    });
    return request;
  };
  try {
    const read = gate.localGet('unix:///var/run/docker.sock', '/v1.56/info');
    if (expected === 'PASS') assert.deepEqual(await read, {ID: 'synthetic'});
    else await assert.rejects(read, error => error.code === expected && !error.message.includes('RAW_DOCKER_SECRET'));
    assert.equal(calls, 1);
  } finally { http.get = original; }
});

test('bounded read-only transport times out without a numeric-PID kill or cleanup callback', async () => {
  const original = http.get; let destroyed = false;
  http.get = () => {
    const request = new EventEmitter(); request.destroy = () => {destroyed = true; request.emit('close');};
    return request;
  };
  try {
    await assert.rejects(gate.localGet('unix:///var/run/docker.sock', '/version', 1), {code: 'READ_FAILED'});
    assert.equal(destroyed, true);
  } finally { http.get = original; }
});
for (const selection of ['', 'P2B-00', 'P2B-26', 'P2B-1', 'P2B-01,P2B-01', 'P2B-01,', 'all,P2B-01', '../P2B-01', 'P2B-01\n']) {
  test(`malformed scenario selection ${JSON.stringify(selection)} rejected`, () => assert.throws(() => selectScenarios(selection), {code: 'INVALID_SELECTION'}));
}
test('registry has exactly the Stage 1 stable IDs and no execution functions', () => {
  const design = fs.readFileSync(path.resolve(__dirname, '../../..', 'docs/release-phase-2b-linux-acceptance.md'), 'utf8');
  const ids = [...design.matchAll(/^### \d{2} — (P2B-\d{2}):/gm)].map(m => m[1]);
  assert.deepEqual(SCENARIOS.map(s => s.id), ids); assert.equal(ids.length, 25);
  assert(SCENARIOS.every(s => !s.executionEnabled && !s.run));
  assert.deepEqual(selectScenarios('P2B-25,P2B-01').map(s => s.id), ['P2B-25', 'P2B-01']);
});
for (const argv of [[], ['--run'], ['activate'], ['run'], ['run', '--select', 'P2B-01', '--enable', 'true'],
  ['run', '--select', 'P2B-01', '--pid', '1'], ['discover', '--select', 'all', '--select', 'all'], ['self-test', '--prune', 'true']]) {
  test(`CLI rejects unsupported invocation ${JSON.stringify(argv)}`, () => assert.throws(() => parse(argv), {code: 'USAGE'}));
}
test('attempted scenario execution stops before any observer/provisioning regardless of selection', async () => {
  for (const selection of ['all', 'P2B-01', 'P2B-20,P2B-25']) {
    const {report} = await main(['run', '--select', selection]);
    assert.equal(report.code, 'EXECUTION_DISABLED'); assert.equal(exitCode(report), 2);
    assert(report.scenarios.every(s => s.status === 'NOT EXECUTED' && s.verification === 'NOT VERIFIED'));
  }
});
test('mock or claimed-real scenario success cannot become VERIFIED', () => {
  for (const evidenceKind of ['MOCKED', 'SIMULATED', 'REAL_DOCKER', 'REAL_OPERATOR_CLI']) {
    const r = result({scope: 'SCENARIO', status: 'PASS', evidenceKind, code: 'PREFLIGHT_PASSED', selected: ['P2B-01']});
    assert.equal(r.status, 'NOT EXECUTED'); assert.equal(r.code, 'EXECUTION_DISABLED');
    assert(r.scenarios.every(s => s.verification === 'NOT VERIFIED'));
  }
});
test('schema projection suppresses secrets, tokens, credentials, error stacks and raw Docker data', () => {
  const secret = 'NEVER_LOG_password_token_authorization';
  const r = result({scope: 'CLI', status: 'BLOCKED', code: 'READ_FAILED', rawDocker: secret,
    token: secret, credentials: {password: secret}, message: secret, counts: undefined});
  assert(!JSON.stringify(r).includes(secret));
  const error = Object.assign(new Error(secret), {code: secret, stack: secret});
  assert(!JSON.stringify(failure(error)).includes(secret));
  assert(!humanSummary({...r, message: secret, rawDocker: secret}).includes(secret));
});
test('incomplete and interrupted observation cannot be reported as PASS', () => {
  const session = observationSession('P2B-01'); session.interrupt(); const r = session.finish();
  assert.equal(r.status, 'BLOCKED'); assert.equal(r.code, 'INCOMPLETE');
  assert(r.scenarios.every(s => s.status === 'NOT EXECUTED'));
  assert.throws(() => session.finish(), {code: 'INCOMPLETE'});
  assert.throws(() => observationSession().clearFence(), {code: 'UNRESOLVED_STATE'});
});
const tap = '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n1..2\n';
test('self-test reporting requires completed exit, full counts and TAP plan', () => {
  assert.equal(selfTestResult({status: 0, stdout: tap}).status, 'PASS');
  for (const completion of [{status: null, signal: 'SIGTERM', stdout: tap}, {status: 0, stdout: '# pass 2\n'},
    {status: 0, stdout: tap.replace('1..2', '1..1')}, {status: 1, error: Error('secret'), stdout: tap},
    {status: 0, stdout: tap.replace('# pass 2', '# pass 1').replace('# skipped 0', '# skipped 1')},
    {status: 0, stdout: tap.replace('# todo 0', '# todo 1')}, {status: 0, stdout: tap.replace('# todo 0\n', '')}]) {
    assert.equal(selfTestResult(completion).status, 'BLOCKED');
  }
  assert.equal(selfTestResult({status: 1, stdout: tap.replace('# pass 2', '# pass 1').replace('# fail 0', '# fail 1')}).status, 'FAIL');
});
test('isolation observer catches unrelated changes outside the project filter and rejects evidence gaps', () => {
  const before = [{kind: 'container', id: hash('unrelated'), names: ['retained-other'], project: 'unrelated', metadataHash: hash('before')}];
  assert.equal(compareInventory(before, structuredClone(before), {complete: true, eventGap: false}).status, 'PASS');
  const after = structuredClone(before); after[0].metadataHash = hash('changed');
  assert.throws(() => compareInventory(before, after, {complete: true, eventGap: false}), {code: 'ISOLATION_CHANGED'});
  assert.throws(() => compareInventory(before, before, {complete: false, eventGap: false}), {code: 'INVENTORY_INVALID'});
  assert.throws(() => compareInventory(before, before, {complete: true, eventGap: true}), {code: 'INVENTORY_INVALID'});
});
test('real Node CLI discovery and execution denial have sanitized JSON and safe exit codes without Docker', () => {
  for (const [argv, expectedExit] of [[['discover'], 0], [['run', '--select', 'all'], 2], [[], 2], [['run', '--select', 'P2B-99'], 2]]) {
    const child = spawnSync(process.execPath, [path.join(__dirname, 'main.cjs'), ...argv], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000, windowsHide: true,
      env: {...process.env, DOCKER_HOST: 'tcp://example.invalid:2375', DOCKER_CONTEXT: 'unapproved'},
    });
    assert.equal(child.status, expectedExit); const r = JSON.parse(child.stdout);
    assert.equal(r.executionEnabled, false); assert.equal(r.scenarios.length, 25);
    assert(!child.stdout.includes('example.invalid')); assert(!child.stderr.includes('example.invalid'));
  }
});
