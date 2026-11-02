'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {fixture} = require('./attestation-fixture.cjs');
const {hash, SafetyError} = require('./safety.cjs');
const {runPreflight, runHostCheck, normalizeInventory} = require('./preflight.cjs');
const {PATHS, CAPABILITIES, validateLinuxPolicy, parseMounts, attestMounts, parseProcStat, boundedRead} = require('./linux-host.cjs');
const {cidr, overlap, attestNetwork} = require('./network.cjs');
const {readCommand, jsonRead} = require('./read-command.cjs');
const {result, failure} = require('./report.cjs');
const {main, parse} = require('./main.cjs');
const refresh = f => {f.request.expectPolicy = hash(f.host); f.data.hostEvidence.policyFingerprint = f.request.expectPolicy;};
const hostRequest = (f, approved = false) => ({hostApproval: f.request.hostApproval, expectHost: f.request.expectHost,
  expectPolicy: f.request.expectPolicy, approveScratchProbes: approved ? f.request.expectPolicy : undefined});
const network = (subnet = '172.17.0.0/16') => ({Id: hash('network'), Name: 'unrelated-bridge', Driver: 'bridge', EnableIPv6: false,
  Labels: {}, IPAM: {Config: [{Subnet: subnet}]}});

test('controlled complete Docker observation cannot grant any real infrastructure or fixture authority', async () => {
  const f = fixture(), observed = await runPreflight(f.request, f.observer), r = result(observed);
  assert.equal(observed.status, 'PASS'); assert.equal(r.status, 'NOT EXECUTED'); assert.equal(r.code, 'MODEL_ONLY');
  assert.equal(r.evidenceKind, 'MOCKED'); assert.equal(r.authorization.dockerPreflight, 'NOT EXECUTED');
  assert.equal(r.authorization.linuxCapabilities, 'NOT EXECUTED'); assert.equal(r.authorization.fixtureExecution, 'DISABLED');
  assert.equal(r.hostEvidence.disposable, 'OPERATOR_ATTESTATION'); assert.equal(r.hostEvidence.evidenceKind, 'MOCKED');
  assert.equal(r.networkEvidence.reservation, 'NOT RESERVED'); assert.equal(f.calls.mutations, 0);
  assert(r.scenarios.every(s => s.verification === 'NOT VERIFIED'));
});
for (const [name, change, code] of [
  ['missing socket', f => {f.data.socket = null;}, 'UNSAFE_SOCKET'],
  ['CLI points to another daemon', f => {f.data.cli.daemon.ID = 'wrong-daemon';}, 'DAEMON_IDENTITY'],
  ['CLI daemon is Windows', f => {f.data.cli.daemon.OSType = 'windows';}, 'DAEMON_OS'],
  ['unsupported Compose', f => {f.data.cli.composeVersion = '5.7.0';}, 'UNSUPPORTED_VERSION'],
  ['unsupported CLI', f => {f.data.cli.clientVersion = '30.0.0';}, 'UNSUPPORTED_VERSION'],
  ['malformed CLI response', f => {f.data.cli = {};}, 'UNSUPPORTED_VERSION'],
  ['Docker CLI timeout', f => {f.observer.dockerCLI = () => {throw new SafetyError('COMMAND_FAILED');};}, 'COMMAND_FAILED'],
  ['missing proc visibility', f => {f.observer.hostAttestation = () => {throw new SafetyError('PROC_UNAVAILABLE');};}, 'PROC_UNAVAILABLE'],
  ['unsafe host mount', f => {f.observer.hostAttestation = () => {throw new SafetyError('MOUNT_UNSAFE');};}, 'MOUNT_UNSAFE'],
  ['retained fixture/receipt/lock state', f => {f.observer.hostAttestation = () => {throw new SafetyError('HOST_STATE_PRESENT');};}, 'HOST_STATE_PRESENT'],
  ['incomplete Linux evidence', f => {delete f.data.hostEvidence.procFingerprint;}, 'INVALID_APPROVAL'],
  ['wrong Linux policy observation', f => {f.data.hostEvidence.policyFingerprint = hash('other');}, 'HOST_IDENTITY'],
  ['unsafe observed repository', f => {f.data.hostEvidence.paths = {...PATHS, repository: '/srv/production'};}, 'LINUX_POLICY'],
  ['malformed container names', f => {f.data.containers = [{Id: hash('c'), Names: 'bad'}];}, 'INVENTORY_INVALID'],
  ['malformed network IPAM', f => {f.data.networks = [{Id: hash('n'), Name: 'bad'}];}, 'NETWORK_INVALID'],
  ['Docker subnet collision', f => {f.data.networks = [network('172.29.1.0/24')];}, 'NETWORK_COLLISION'],
  ['host route collision', f => {f.data.routes.v4.push({dst: '172.29.0.0/16'});}, 'NETWORK_COLLISION'],
  ['host address collision', f => {f.data.routes.v4.push({dst: '172.29.2.5'});}, 'NETWORK_COLLISION'],
  ['missing IPv6 routes', f => {delete f.data.routes.v6;}, 'NETWORK_INVALID'],
  ['incomplete IPv6 IPAM', f => {f.data.networks = [{...network(), EnableIPv6: true}];}, 'NETWORK_INVALID'],
]) test(`preflight blocks ${name} with zero mutation calls`, async () => {
  const f = fixture(); change(f);
  await assert.rejects(runPreflight(f.request, f.observer), {code}); assert.equal(f.calls.mutations, 0);
});
test('mock observer cannot label itself as real Linux/Docker evidence', async () => {
  for (const evidenceKind of ['REAL_LINUX_READ_ONLY', 'REAL_DOCKER_READ_ONLY', 'REAL_OPERATOR_CLI']) {
    const f = fixture(); f.observer.evidenceKind = evidenceKind;
    await assert.rejects(runPreflight(f.request, f.observer), {code: 'INVALID_APPROVAL'});
    await assert.rejects(runHostCheck(hostRequest(f, true), f.observer), {code: 'INVALID_APPROVAL'});
  }
});
test('unreadable DMI is accepted only as an explicitly approved unavailable observation, never disposable proof', async () => {
  const f = fixture(); f.host.identity.dmiProductUuid = null; f.data.facts.dmiProductUuid = null;
  f.request.expectHost = hash(f.host.identity); f.data.hostEvidence.dmiIdentity = 'UNAVAILABLE'; refresh(f);
  const observed = await runHostCheck(hostRequest(f), f.observer);
  assert.equal(observed.hostEvidence.disposable, 'OPERATOR_ATTESTATION');
  assert.equal(observed.hostEvidence.dmiIdentity, 'UNAVAILABLE'); assert.equal(observed.status, 'BLOCKED');
  f.data.facts.dmiProductUuid = 'a925cc02-3bbc-46e1-937e-77de46c180a2';
  await assert.rejects(runHostCheck(hostRequest(f), f.observer), {code:'HOST_IDENTITY'});
});
test('resource and route enumeration order alone does not manufacture observed drift', () => {
  const f = fixture(), a = network(), b = {...network('172.18.0.0/16'), Id:hash('other'), Name:'other'};
  const r4 = [{dst:'default'},{dst:'192.168.1.0/24'}];
  assert.equal(attestNetwork(f.host.linux,[a,b],r4,[]).fingerprint, attestNetwork(f.host.linux,[b,a],[...r4].reverse(),[]).fingerprint);
  assert.deepEqual(normalizeInventory([], [a,b], {Volumes:[]}), normalizeInventory([], [b,a], {Volumes:[]}));
});
test('network/route changes and lost inspection prevent a completed preflight', async () => {
  const f = fixture(), get = f.observer.get; let count = 0;
  f.observer.get = async (...args) => args[1] === '/v1.56/networks' && ++count === 2 ? [network()] : get(...args);
  await assert.rejects(runPreflight(f.request, f.observer), {code: 'ISOLATION_CHANGED'});
  const g = fixture(); let observed = 0;
  g.observer.routes = () => {if (++observed === 2) throw Error('interrupted SECRET'); return g.data.routes;};
  await assert.rejects(runPreflight(g.request, g.observer), e => failure(e).code === 'READ_FAILED' && !failure(e).message.includes('SECRET'));
});
test('host capability checks require distinct explicit scratch authorization', async () => {
  const f = fixture(); let probes = 0;
  f.observer.capabilities = () => {probes++; return f.data.capabilities;};
  const passive = await runHostCheck(hostRequest(f), f.observer);
  assert.equal(passive.status, 'BLOCKED'); assert.equal(passive.code, 'CAPABILITY_PENDING'); assert.equal(probes, 0);
  const complete = await runHostCheck(hostRequest(f, true), f.observer);
  assert.equal(complete.status, 'PASS'); assert.equal(probes, 1); assert.equal(result(complete).status, 'NOT EXECUTED');
  await assert.rejects(runHostCheck({...hostRequest(f), approveScratchProbes: hash('unapproved')}, f.observer), {code: 'LINUX_POLICY'});
  assert.equal(probes, 1); assert.equal(f.calls.gets.length, 0); assert.equal(f.calls.contexts, 0);
});
for (const capability of CAPABILITIES) test(`unsupported ${capability} is BLOCKED, never a completed native capability PASS`, async () => {
  const f = fixture(); f.data.capabilities[capability] = 'UNSUPPORTED';
  const observed = await runHostCheck(hostRequest(f, true), f.observer);
  assert.equal(observed.status, 'BLOCKED'); assert.equal(observed.code, 'CAPABILITY_UNSUPPORTED');
  assert.equal(result(observed).authorization.fixtureExecution, 'DISABLED');
});
test('partial native probe and incomplete real-labelled report cannot become PASS', async () => {
  const f = fixture(); delete f.data.capabilities.flock;
  await assert.rejects(runHostCheck(hostRequest(f, true), f.observer), {code: 'CAPABILITY_UNSUPPORTED'});
  assert.throws(() => result({scope:'LINUX_HOST', status:'PASS', code:'LINUX_CHECKED', evidenceKind:'REAL_LINUX_READ_ONLY',
    hostEvidence:f.data.hostEvidence}), {code:'INCOMPLETE'});
  assert.throws(() => result({scope:'PREFLIGHT', status:'PASS', code:'PREFLIGHT_PASSED', evidenceKind:'REAL_DOCKER_READ_ONLY'}), {code:'INCOMPLETE'});
  const partial = result({scope:'PREFLIGHT', status:'PASS', code:'PREFLIGHT_PASSED', evidenceKind:'REAL_LINUX_READ_ONLY'});
  assert.equal(partial.status,'NOT EXECUTED'); assert.equal(partial.authorization.dockerPreflight,'NOT EXECUTED');
});
for (const [name, change] of [
  ['legacy approval schema', f => {f.host.schemaVersion = 1;}],
  ['no explicit disposable assertion', f => {f.host.linux.disposableAttestation.asserted = false;}],
  ['scratch outside fixed root', f => {f.host.linux.scratchRoot = '/tmp';}],
  ['repository symlink-like traversal', f => {f.host.linux.repository = '/home/tester/../production';}],
  ['unapproved executable path', f => {f.host.linux.tools.ip.path = '/tmp/ip';}],
  ['external filesystem', f => {f.host.linux.mounts[0].fsType = 'nfs';}],
  ['nonprivate fixture subnets', f => {f.host.linux.networkPool = '62.83.0.0/16';}],
]) test(`current Linux policy rejects ${name}`, async () => {
  const f = fixture(); change(f); refresh(f);
  await assert.rejects(runPreflight(f.request, f.observer)); assert.equal(f.calls.gets.length, 0);
});

const mountText = '1 0 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n';
const devices = () => Object.fromEntries(Object.values(PATHS).map(p => [p, '2049']));
test('native mount parser and approved local filesystem have a positive controlled case', () => {
  const f = fixture(); validateLinuxPolicy(f.host);
  assert.equal(typeof attestMounts(f.host.linux, parseMounts(mountText), devices()), 'string');
});
for (const [name, text, changeDevices] of [
  ['wrong mount ID', mountText.replace(/^1 /, '2 ')],
  ['read-only mount', mountText.replace('rw,relatime', 'ro,relatime')],
  ['foreign bind root', mountText.replace(' / / ', ' /foreign / ')],
  ['overlay filesystem', mountText.replace(' - ext4 ', ' - overlay ')],
  ['nested bind under fixture root', mountText + `2 1 8:1 /other ${PATHS.fixtureRoot}/escape rw - ext4 /dev/sda1 rw\n`],
  ['stacked mount ambiguity', mountText + mountText.replace(/^1 /, '2 ')],
  ['device identity mismatch', mountText, d => {d[PATHS.scratchRoot] = '999';}],
]) test(`mount attestation rejects ${name}`, () => {
  const f = fixture(), d = devices(); changeDevices?.(d);
  assert.throws(() => attestMounts(f.host.linux, parseMounts(text), d), {code:'MOUNT_UNSAFE'});
});
test('proc stat parses embedded closing parentheses safely; missing/truncated identity is rejected', () => {
  const fields = ['S','2','3','3', ...Array(15).fill('0'), '12345'];
  assert.equal(parseProcStat('4100 (strange ) process) ' + fields.join(' '), 4100).startTicks, '12345');
  for (const raw of ['4100 (short) S', '4101 (other) ' + fields.join(' '), 'garbage']) {
    assert.throws(() => parseProcStat(raw, 4100), {code:'PROC_UNAVAILABLE'});
  }
});
test('bounded pseudo-file reads close only their own descriptor on oversized data', () => {
  let closed = false;
  const io = {openSync: () => 5, readSync: (_fd, buf) => {buf.fill(65); return buf.length;}, closeSync: fd => {assert.equal(fd,5); closed=true;}};
  assert.throws(() => boundedRead('/proc/self/mountinfo', 10, io), {code:'INSPECTION_INVALID'}); assert(closed);
});
test('IPv4 and IPv6 CIDR overlap math handles exact and nested allocations', () => {
  assert(overlap(cidr('172.29.0.0/16'), cidr('172.29.3.0/24')));
  assert(overlap(cidr('fd00:1::/48'), cidr('fd00:1:0:2::/64')));
  assert(!overlap(cidr('fd00:2::/48'), cidr('fd00:1::/48')));
  assert(!overlap(cidr('172.29.0.0/16'), cidr('::ffff:172.29.1.0/120')));
  const f = fixture();
  assert.equal(attestNetwork(f.host.linux, [network()], [{dst:'default'}], [{dst:'::/0'}]).reservation, 'NOT RESERVED');
  for (const invalid of ['172.29.0.1/999', '1.2.3.4/24\n', 'fd00::/129', 'garbage']) assert.throws(() => cidr(invalid), {code:'NETWORK_INVALID'});
});
test('read command uses strict arrays, a clean environment and bounded subprocess options', () => {
  let calls = 0;
  const output = readCommand('/usr/bin/docker', ['version','--format','{{json .}}'], {executor: (exe,args,options) => {
    calls++; assert.equal(exe,'/usr/bin/docker'); assert.deepEqual(args,['version','--format','{{json .}}']);
    assert.equal(options.shell,false); assert.equal(options.timeout,10000); assert.equal(options.env.NODE_OPTIONS,undefined);
    assert.equal(options.env.DOCKER_HOST,undefined); assert.equal(options.maxBuffer,1048576);
    return {status:0,signal:null,stdout:'{}',stderr:''};
  }});
  assert.deepEqual(jsonRead(output),{}); assert.equal(calls,1);
  assert.throws(() => readCommand('/usr/../tmp/payload',['info'],{executor:()=>{calls++;}}),{code:'UNSAFE_PATH'});
  assert.equal(calls,1);
});
for (const [name, completion, code = 'COMMAND_FAILED'] of [
  ['timeout', {status:null, error:Object.assign(Error('SECRET timeout'),{code:'ETIMEDOUT'})}, 'COMMAND_TIMEOUT'],
  ['buffer overflow', {status:null, error:{code:'ENOBUFS'}}, 'COMMAND_OUTPUT'],
  ['signal', {status:null, signal:'SIGTERM'}],
  ['nonzero exit', {status:1, stdout:'SECRET', stderr:'SECRET'}],
  ['truncated output', {status:0, stdout:null, stderr:''}, 'INSPECTION_INVALID'],
  ['oversized output', {status:0, stdout:'x'.repeat(33), stderr:''}, 'COMMAND_OUTPUT'],
  ['raw warning', {status:0, stdout:'{}', stderr:'SECRET'}],
]) test(`read-only subprocess rejects ${name} without printing diagnostics`, () => {
  assert.throws(() => readCommand('/usr/bin/docker',['info'],{maxBytes:32,executor:()=>completion}),
    e => e.code===code && !e.message.includes('SECRET'));
});
test('unexpected observer interruption is sanitized without re-entering a failed runtime probe', async () => {
  const f = fixture(); let calls=0;
  f.observer.runtime=()=>{calls++; throw Error('SECRET runtime interrupted');};
  await assert.rejects(runPreflight(f.request,f.observer), e=>e.code==='READ_FAILED' && !e.message.includes('SECRET'));
  assert.equal(calls,1);
});
test('malformed Docker JSON is sanitized and unexpected inventory shapes are rejected', () => {
  assert.throws(() => jsonRead('SECRET invalid'),{code:'INSPECTION_INVALID'});
  assert.throws(() => normalizeInventory([{}],[],{Volumes:[]}),{code:'INVENTORY_INVALID'});
});
test('host-check flags remain separate from Docker and execution approvals', async () => {
  const f = fixture();
  const args = ['host-check','--host-approval',f.request.hostApproval,'--expect-host',f.request.expectHost,'--expect-policy',f.request.expectPolicy];
  assert.equal(parse(args).command,'host-check');
  for (const tail of [['--approve-fixture-provisioning','true'],['--pid','1'],['--expect-daemon','foreign']]) assert.throws(()=>parse([...args,...tail]),{code:'USAGE'});
  const disabled = await main(['run','--select','all']); assert.equal(disabled.report.code,'EXECUTION_DISABLED');
  assert.equal(disabled.report.authorization.fixtureExecution,'DISABLED');
});
