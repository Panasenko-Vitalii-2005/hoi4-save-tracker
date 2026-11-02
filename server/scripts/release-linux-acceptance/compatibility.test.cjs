'use strict';
// Controlled sources, Engine responses and filesystem models only. No Docker.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const compat = require('../release-compose-compatibility.cjs');
const {fixture} = require('./attestation-fixture.cjs');
const {runPreflight} = require('./preflight.cjs');
const {hash} = require('./safety.cjs');
const gate = require('./docker-gate.cjs');
const {result} = require('./report.cjs');
const {inspectNetworks} = require('./network.cjs');
const base = compat.profile(compat.BASELINE), recovery = compat.profile(compat.RECOVERY);

for (const p of [base, recovery]) test(`reviewed ${p.id} passes MOCKED preflight with exact observed versions`, async () => {
  const f = fixture(p.id), observed = await runPreflight(f.request, f.observer), report = result(observed);
  assert.equal(observed.dockerEvidence.compatibilityProfile, p.id);
  assert.equal(observed.dockerEvidence.composeVersion, p.cliVersion);
  assert.equal(observed.dockerEvidence.creatorVersion, p.creatorVersion);
  assert.equal(observed.dockerEvidence.directApi, p.directApi);
  assert.equal(observed.dockerEvidence.composeSdkApi, p.composeSdkApi);
  assert.equal(report.e4.status, 'BLOCKED'); assert.equal(report.executionEnabled, false);
  assert.equal(report.evidenceKind, 'MOCKED'); assert.equal(f.calls.mutations, 0);
  assert(f.calls.gets.every(r => r === '/version' || r.startsWith(`/v${p.directApi}/`)));
});
test('historical schema-2 policy retains exactly the baseline meaning', async () => {
  const f = fixture(); f.host.schemaVersion = 2;
  delete f.host.docker.compatibilityProfile; delete f.host.docker.daemonId;
  f.request.expectPolicy = hash(f.host); f.data.hostEvidence.policyFingerprint = f.request.expectPolicy;
  assert.equal((await runPreflight(f.request, f.observer)).status, 'PASS');
});
for (const [name, change] of [
  ['Engine', f => {f.data.version.Version = '29.1.4';}],
  ['client', f => {f.data.cli.clientVersion = '29.9.1';}],
  ['API max', f => {f.data.version.ApiVersion = '1.56';}],
  ['API min', f => {f.data.version.MinAPIVersion = '1.43';}],
  ['numeric Compose CLI', f => {f.data.cli.composeVersion = '2.40.3';}],
  ['unapproved Ubuntu suffix', f => {f.data.cli.composeVersion = '2.40.3+ds1-0ubuntu2';}],
  ['binary hash', f => {f.host.docker.composeSha256 = hash('other');}],
  ['executable resolution', f => {f.data.cli.plugin.path = '/usr/local/bin/docker-compose';}],
  ['actual executable hash', f => {f.data.cli.plugin.sha256 = hash('other');}],
  ['image Config', f => {Object.values(f.data.images)[0].Config.NewUnrecognizedField = 'drift';}],
  ['classic-store substitution', f => {f.data.daemon.Driver = 'overlay2';}],
]) test(`recovery rejects ${name} without mutation`, async () => {
  const f = fixture(recovery.id); change(f);
  await assert.rejects(runPreflight(f.request, f.observer)); assert.equal(f.calls.mutations, 0);
});
test('unknown profiles, copied profile objects and mixed transport routes cannot gain authority', () => {
  assert.throws(() => compat.profile('unreviewed'));
  assert.throws(() => compat.route({...recovery}, '/info'));
  for (const p of [base, recovery]) {
    const other = p === base ? recovery : base;
    gate.requireRead('GET', compat.route(p, '/info'), p);
    assert.throws(() => gate.requireRead('GET', compat.route(other, '/info'), p), {code: 'READ_NOT_ALLOWED'});
    for (const route of ['/containers/prune', '/volumes/prune', '/events', '/containers/'+hash('x')+'/json'])
      assert.throws(() => gate.requireRead('POST', compat.route(p, route), p));
  }
});
test('metadata comes only from the pinned Compose executable and must match its profile', () => {
  const d = fixture(recovery.id).host.docker;
  const entry = {SchemaVersion:'0.1.0',Vendor:'Docker Inc.',Version:recovery.cliVersion,ShortDescription:'Docker Compose'};
  assert.equal(compat.composeMetadata(entry,d,recovery).path,d.composeExecutable);
  for(const metadata of [null,[],{}, {...entry,Version:'2.40.3'},{...entry,SchemaVersion:'2.0.0'},{...entry,Vendor:'unapproved'},{...entry,Err:'bad'}])
    assert.throws(()=>compat.composeMetadata(metadata,d,recovery));
});

function metadataModel({rogue=false,symlink=false,replaced=false,shadow=false,outside=false,badMetadata=false,replaceAfterMetadata=false}={}){
 const d=fixture().host.docker,bytes=Buffer.from('approved Compose test bytes');d.composeSha256=hash(bytes);
 const files=new Map([[d.composeExecutable,bytes],[compat.CONFIG+'/config.json',Buffer.from(outside?'{"cliPluginsExtraDirs":["/outside"]}':'{}')]]);
 if(rogue)files.set(compat.CONFIG+'/cli-plugins/docker-evil',Buffer.from('UNTRUSTED NEVER EXECUTE'));
 if(shadow)files.set(compat.CONFIG+'/cli-plugins/docker-compose',bytes);
 const stat=file=>({uid:0,mode:files.has(file)?0o100600:0o40755,nlink:1,dev:1,ino:file,size:files.get(file)?.length||0,mtimeMs:1,ctimeMs:1,
  isFile:()=>files.has(file),isDirectory:()=>!files.has(file),isSymbolicLink:()=>symlink&&file===d.composeExecutable});
 let changed=false;
 const io={lstatSync(file){if(file.endsWith('/docker-compose')&&!files.has(file))throw Object.assign(Error('missing'),{code:'ENOENT'});return stat(file);},
  realpathSync:file=>file,openSync:file=>file,closeSync(){},fstatSync:stat,readFileSync:file=>(replaced||changed)&&file===d.composeExecutable?Buffer.from('replaced'):files.get(file)};
 const executions=[],gets=[];
 const dependencies={io,read:(file,options)=>compat.rootBinary(file,io,{uid:1000,privatePath:!options?.maxBytes,...options}),
  execute(executable,args){executions.push([executable,args]);assert([d.executable,d.composeExecutable].includes(executable));
   if(executable===d.executable){compat.dockerBuiltinArgs(args.slice(4));return JSON.stringify({Client:{Version:base.clientVersion},Server:{Version:base.engineVersion}});}
   if(args[0]==='docker-cli-plugin-metadata'){changed=replaceAfterMetadata;return JSON.stringify(badMetadata?{Version:base.cliVersion}:{SchemaVersion:'0.1.0',Vendor:'Docker Inc.',Version:base.cliVersion,ShortDescription:'Compose'});}
   assert.deepEqual(args,['version','--short']);return base.cliVersion;
  },async get(endpoint,route,_remaining,profile){gets.push(route);assert.equal(endpoint,d.endpoint);assert.equal(profile,base);return {ID:d.daemonId,OSType:'linux',Architecture:'amd64'};}};
 return {d,dependencies,executions,gets};
}
test('legitimate Compose beside an unapproved plugin never invokes the rogue executable or Docker info',async()=>{
 const f=metadataModel({rogue:true});const observed=await gate.readDockerCLI(f.d,()=>1000,f.dependencies);
 assert.equal(observed.composeVersion,base.cliVersion);assert.deepEqual(f.gets,['/v1.56/info']);
 assert.equal(f.executions.length,3);assert(f.executions.every(([exe,args])=>!exe.endsWith('docker-evil')&&!args.includes('info')));
});
for(const [name,options] of [['symlink',{symlink:true}],['replacement',{replaced:true}],['shadow candidate',{shadow:true}],['outside discovery path',{outside:true}]])
 test(`Compose ${name} blocks before any executable or API call`,async()=>{
  const f=metadataModel(options);await assert.rejects(gate.readDockerCLI(f.d,()=>1000,f.dependencies));assert.equal(f.executions.length,0);assert.equal(f.gets.length,0);
 });
test('malformed pinned Compose metadata cannot reach Docker CLI or daemon observation',async()=>{
 const f=metadataModel({rogue:true,badMetadata:true});await assert.rejects(gate.readDockerCLI(f.d,()=>1000,f.dependencies));
 assert.equal(f.executions.length,1);assert.equal(f.executions[0][0],f.d.composeExecutable);assert.equal(f.gets.length,0);
});
test('replacement after approved metadata cannot reach another executable invocation',async()=>{
 const f=metadataModel({rogue:true,replaceAfterMetadata:true});await assert.rejects(gate.readDockerCLI(f.d,()=>1000,f.dependencies));
 assert.deepEqual(f.executions,[[f.d.composeExecutable,['docker-cli-plugin-metadata']]]);assert.equal(f.gets.length,0);
});
test('closed Docker builtins deny plugin/help/completion and injected flags before execution',()=>{
 for(const args of [['info','--format','{{json .}}'],['help'],['__complete','version',''],['evil'],['version','--help'],['inspect','--help'],
  ['image','inspect','--help'],['network','inspect','--help'],['volume','inspect','--help'],['exec',hash('id'),'sh','-c','evil']])
  assert.throws(()=>compat.dockerBuiltinArgs(args));
 for(const args of [['version','--format','{{json .}}'],['context','inspect','default'],['inspect',hash('id')],
  ['exec',hash('id'),'cat','/config/caddy/autosave.json']])assert.deepEqual(compat.dockerBuiltinArgs(args),args);
});
test('actual recovery release adapter never launches Docker info or discovery commands',t=>{
 const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),filename=path.resolve(__dirname,'../verify-release-plan.cjs');
 const mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));const original=mod.require.bind(mod),calls=[];
 const d=fixture(recovery.id).host.docker;
 t.mock.method(compat,'attestRecovery',()=>({docker:d}));
 mod.require=name=>name==='node:child_process'?{...original(name),execFileSync:(exe,args)=>{calls.push([exe,args]);return '{}';}}:
  name==='./release-image-identity.cjs'?{...original(name),readDaemonEvidence:()=>({ID:d.daemonId,OSType:'linux'})}:original(name);
 mod._compile(fs.readFileSync(filename,'utf8')+'\nmodule.exports.testRunDocker=runDocker;',filename);
 const m={compatibilityProfile:recovery.id,docker:d};
 assert.equal(JSON.parse(mod.exports.testRunDocker(m,['info','--format','{{json .}}'])).ID,d.daemonId);assert.equal(calls.length,0);
 for(const args of [['help'],['evil'],['info'],['inspect','--help'],['__complete','version','']])assert.throws(()=>mod.exports.testRunDocker(m,args));
 assert.equal(calls.length,0);
 mod.exports.testRunDocker(m,['compose','docker-cli-plugin-metadata']);assert.deepEqual(calls,[[d.composeExecutable,['docker-cli-plugin-metadata']]]);
});
function selector({shadow = false, bytes = Buffer.from('reviewed binary'), config = '{}'} = {}) {
  const d = fixture().host.docker; d.composeSha256 = hash('reviewed binary');
  const io = {lstatSync(file) {
    if (file === d.composeExecutable || shadow && file === compat.CONFIG+'/cli-plugins/docker-compose') return {};
    throw Object.assign(new Error('missing'), {code: 'ENOENT'});
  }};
  return () => compat.resolvePlugin(d, base, {io, read: file => file.endsWith('/config.json') ? Buffer.from(config) : bytes});
}

// Keep the real gate, readCommand subprocess adapter and preflight checks.
// Native executable attestation is fixed approved evidence; only process/Engine
// boundaries are modeled. No test-side stdout normalization is permitted.
const gateVersionVectors=[
 ['exact LF','2.40.3+ds1-0ubuntu1\n',true],
 ['leading space',' 2.40.3+ds1-0ubuntu1\n'],['trailing space','2.40.3+ds1-0ubuntu1 \n'],
 ['leading tab','\t2.40.3+ds1-0ubuntu1\n'],['trailing tab','2.40.3+ds1-0ubuntu1\t\n'],
 ['BOM','\uFEFF2.40.3+ds1-0ubuntu1\n'],['extra LF','2.40.3+ds1-0ubuntu1\n\n'],
 ['missing LF','2.40.3+ds1-0ubuntu1'],['CRLF','2.40.3+ds1-0ubuntu1\r\n'],
 ['desktop suffix','2.40.3+ds1-0ubuntu1-desktop.9\n'],['Ubuntu suffix','2.40.3+ds1-0ubuntu2\n'],['numeric alias','2.40.3\n'],
 ['embedded NUL','2.40.3+ds1-0ubuntu1\0\n'],['escape control','2.40.3+ds1-0ubuntu1\x1b\n'],['embedded LF','2.40.3+ds1-0u\nbuntu1\n'],
];
function processBoundaryGate(f,stdout){
 const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{readCommand}=require('./read-command.cjs');
 const p=compat.forDocker(f.host.docker),d=f.host.docker,calls=[],filename=path.join(__dirname,'docker-gate.cjs');
 const mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(__dirname);const original=mod.require.bind(mod);
 mod.require=name=>name==='../release-compose-compatibility.cjs'?{...compat,resolvePlugin:()=>({path:p.composePath,sha256:d.composeSha256,version:p.cliVersion})}:original(name);
 mod._compile(fs.readFileSync(filename,'utf8'),filename);
 const execute=(exe,args,options)=>readCommand(exe,args,{...options,executor:(actual,argv,spawnOptions)=>{
  calls.push({exe:actual,args:argv});assert.equal(spawnOptions.encoding,'utf8');assert.equal(spawnOptions.shell,false);
  assert([d.executable,d.composeExecutable].includes(actual));let value;
  if(actual===d.executable){assert(!argv.includes('info'));compat.dockerBuiltinArgs(argv.slice(4));
   value=JSON.stringify({Client:{Version:p.clientVersion},Server:{Version:p.engineVersion}});
  }else if(argv[0]==='docker-cli-plugin-metadata')value=JSON.stringify({SchemaVersion:'0.1.0',Vendor:'Docker Inc.',Version:p.cliVersion,ShortDescription:'Compose'});
  else{assert.deepEqual(argv,['version','--short']);value=stdout;}
  return {status:0,signal:null,stdout:value,stderr:''};
 }});
 const observe=host=>mod.exports.readDockerCLI(host.docker,()=>1000,{execute,get:async(_endpoint,route)=>{
  assert.equal(route,compat.route(p,'/info'));return structuredClone(f.data.daemon);
 }});
 return {observe,calls};
}
for(const [name,stdout,accepted=false]of gateVersionVectors)test(`production gate and preflight recovery framing: ${name}`,async()=>{
 const f=fixture(recovery.id),boundary=processBoundaryGate(f,stdout);f.observer.dockerCLI=boundary.observe;
 if(accepted)assert.equal((await runPreflight(f.request,f.observer)).status,'PASS');
 else await assert.rejects(runPreflight(f.request,f.observer),{code:'READ_FAILED'});
 assert(boundary.calls.some(c=>c.exe===f.host.docker.composeExecutable&&c.args.join(' ')==='version --short'));
 assert.equal(f.calls.mutations,0);
});
test('production gate retains historical baseline stdout trimming',async()=>{
 const f=fixture(),boundary=processBoundaryGate(f,' \t5.6.0 \r\n');f.observer.dockerCLI=boundary.observe;
 assert.equal((await runPreflight(f.request,f.observer)).status,'PASS');assert.equal(f.calls.mutations,0);
});
test('filesystem plugin resolution rejects shadowing, changed bytes and plugin search overrides', () => {
  assert.equal(selector()().path, base.composePath);
  for (const options of [{shadow: true}, {bytes: Buffer.from('changed')},
    {config: '{"cliPluginsExtraDirs":["/unapproved"]}'}]) assert.throws(selector(options));
});
test('native recovery attestation rejects root and non-Linux before reading policy or executing anything', () => {
  const io = {lstatSync() {throw Error('must not read');}};
  assert.throws(() => compat.attestRecovery({}, {io, platform: 'linux', uid: 0}));
  assert.throws(() => compat.attestRecovery({}, {io, platform: 'win32', uid: 1000}));
});
const summary = () => ({Id: hash('network'), Name: 'unrelated', Driver: 'bridge', EnableIPv6: false,
  Labels: {}, IPAM: {Config: [{Subnet: '172.17.0.0/16'}]}});
const endpoint = () => ({Name: 'foreign', EndpointID: hash('endpoint'), IPv4Address: '172.17.0.2/16', IPv6Address: '', MacAddress: '02:42:ac:11:00:02'});
test('bounded network observation inspects full verified IDs and retains foreign endpoint membership', async () => {
  const n = summary(), detail = {...n, Containers: {[hash('foreign')]: endpoint()}}, calls = [];
  const get = async route => {calls.push(route); return route.endsWith('/networks') ? [n] : detail;};
  assert.deepEqual(await inspectNetworks(get, recovery, [n]), [detail]);
  assert.deepEqual(calls, [`/v1.52/networks/${n.Id}`, '/v1.52/networks']);
});
for (const [name, change] of [
  ['missing endpoints', n => {delete n.Containers;}],
  ['wrong inspected ID', n => {n.Id = hash('other');}],
  ['malformed endpoint', n => {n.Containers[hash('foreign')] = {};}],
  ['mismatched network config', n => {n.Driver = 'host';}],
]) test(`network inspection blocks ${name}`, async () => {
  const n = summary(), detail = {...n, Containers: {}}; change(detail);
  await assert.rejects(inspectNetworks(async route => route.endsWith('/networks') ? [n] : detail, recovery, [n]));
});
test('network inspection denies duplicate IDs and excessive inventory before unbounded requests', async () => {
  let reads = 0; const get = async () => {reads++; return {...summary(), Containers: {}};};
  await assert.rejects(inspectNetworks(get, recovery, Array(129).fill(summary()))); assert.equal(reads, 0);
  await assert.rejects(inspectNetworks(get, recovery, [summary(), summary()])); assert(reads <= 1);
});
test('preflight detects foreign endpoint drift even when NetworkList summaries stay identical', async () => {
  const f = fixture(recovery.id), n = summary(); f.data.networks = [n]; let inspected = 0;
  const get = f.observer.get;
  f.observer.get = async (...args) => {
    if (args[1].endsWith('/networks/'+n.Id)) return {...n, Containers: ++inspected === 1 ? {} : {[hash('foreign')]: endpoint()}};
    return get(...args);
  };
  await assert.rejects(runPreflight(f.request, f.observer), {code: 'ISOLATION_CHANGED'}); assert.equal(f.calls.mutations, 0);
});

test('recovery refuses ambient transport and loader overrides before filesystem or Docker access',()=>{
 let reads=0;const io={lstatSync(){reads++;throw Error('not reached');}};
 for(const name of ['DOCKER_API_VERSION','DOCKER_HOST','COMPOSE_FILE','NODE_OPTIONS','LD_PRELOAD'])
  assert.throws(()=>compat.attestRecovery({}, {io,platform:'linux',uid:1000,env:{[name]:'unapproved'}}));
 assert.equal(reads,0);
});

function protectedModel(change = {}) {
  const bytes = Buffer.from('synthetic approved bytes');
  const file = {uid: 0, mode: 0o100755, nlink: 1, dev: 1, ino: 2, size: bytes.length, mtimeMs: 1, ctimeMs: 1,
    isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, ...change};
  const directory = {...file, mode: 0o40755, isDirectory: () => true};
  return {bytes, io: {lstatSync: p => p === '/usr/bin/approved' ? file : directory,
    realpathSync: p => p, openSync: () => 7, closeSync() {}, fstatSync: () => file, readFileSync: () => bytes}};
}
test('protected binary reader binds file descriptor identity to the checked canonical file', () => {
  const f = protectedModel(); assert.deepEqual(compat.rootBinary('/usr/bin/approved', f.io), f.bytes);
});
for (const [name, change] of [['hardlink', {nlink: 2}], ['symlink', {isSymbolicLink: () => true}],
  ['writable binary', {mode: 0o100777}], ['foreign owner', {uid: 1000}], ['oversized binary', {size: 129 * 1024 * 1024}]])
  test(`protected binary reader rejects ${name}`, () => {
    const f = protectedModel(change); assert.throws(() => compat.rootBinary('/usr/bin/approved', f.io));
  });
test('recovery supervisor executes the attested binary directly and rejects changed policy before spawn', async t => {
  const {EventEmitter} = require('node:events'), {supervise} = require('../release-docker-process.cjs');
  const bound = {policyFingerprint: hash('policy'), docker: {composeExecutable: recovery.composePath, configDirectory: compat.CONFIG}};
  t.mock.method(compat, 'attestRecovery', () => bound);
  const spec = {compatibilityProfile: recovery.id, context: 'default', endpoint: 'unix:///var/run/docker.sock',
    daemonId: 'synthetic-daemon', expectedPolicyFingerprint: bound.policyFingerprint,
    expectedProfileFingerprint: compat.ledger()[recovery.id], args: ['compose', 'up', '-d', 'backend'], timeout: 50};
  let starts = 0;
  const dependencies = {signals: new EventEmitter(), groupAlive: () => false,
    setTimeout: () => 1, clearTimeout() {}, spawn(executable, args, options) {
      starts++; assert.equal(executable, recovery.composePath);
      assert.deepEqual(args, ['--config', compat.CONFIG, '--context', 'default', 'up', '-d', 'backend']);
      assert.equal(options.env.HOME, '/nonexistent'); assert.deepEqual(options.stdio, ['ignore', 'ignore', 'ignore', 3, 4]);
      const child = Object.assign(new EventEmitter(), {pid: 123}); queueMicrotask(() => child.emit('close', 0, null)); return child;
    }};
  assert.equal((await supervise(spec, dependencies)).state, 'completed'); assert.equal(starts, 1);
  spec.expectedPolicyFingerprint = hash('stale policy');
  assert.equal((await supervise(spec, dependencies)).state, 'indeterminate'); assert.equal(starts, 1);
});
