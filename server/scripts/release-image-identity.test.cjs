'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fixture, image } = require('./release-test-fixture.cjs');
const {
  createTool,
  sanitizedEnvironment,
} = require('./verify-release-plan.cjs');
const {
  verifyCreatorImage,
  queryEngine,
  socketPath,
} = require('./release-image-identity.cjs');

// Synthetic Engine responses with the IDs reported by the operator. These are
// regression fixtures, NOT a claim that the inaccessible VM was inspected.
const approved =
  'sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402';
const runnable =
  'sha256:2c752226d477b4a886378baa95b9af252be59301b725fdb0b7e15208131505a8';
const linux = { os: 'linux', architecture: 'amd64' };
function manifest(ID = runnable, p = linux) {
  return {
    ID,
    Kind: 'image',
    Available: true,
    Descriptor: { digest: ID },
    ImageData: { Platform: p },
  };
}
function data() {
  const daemon = {
    ID: 'isolated-daemon',
    OSType: 'linux',
    Architecture: 'amd64',
    Driver: 'overlayfs',
    DriverStatus: [['driver-type', 'io.containerd.snapshotter.v1']],
  };
  const inspected = {
    Id: approved,
    Os: 'linux',
    Architecture: 'amd64',
    Manifests: [manifest()],
  };
  return {
    input: {
      version: '5.6.0',
      container: {
        Image: approved,
        Config: { Labels: { 'com.docker.compose.image': runnable } },
      },
      image: { ...inspected },
      service: {},
      daemon,
    },
    evidence: {
      apiVersion: '1.56',
      daemon: { ...daemon },
      image: structuredClone(inspected),
    },
  };
}
function verify(d) {
  return verifyCreatorImage(d.input, () => d.evidence);
}
test('Compose 5.6.0 reconstructs platform-specific manifest identity, not .Image or registry index', () => {
  const d = data();
  d.evidence.image.RepoDigests = [
    `example.invalid/image@${image('registry-index')}`,
  ];
  d.evidence.image.Manifests.push({
    ID: image('attestation'),
    Kind: 'attestation',
    Available: true,
  });
  d.evidence.image.Manifests.push(
    manifest(image('arm64'), { os: 'linux', architecture: 'arm64' }),
  );
  verify(d);
});
test('legacy Compose creator uses independently approved image ID without manifest lookup', () => {
  const d = data();
  d.input.version = '2.40.2';
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  verifyCreatorImage(d.input, () =>
    assert.fail('legacy must not request manifests'),
  );
  d.input.container.Config.Labels['com.docker.compose.image'] = runnable;
  assert.throws(() => verify(d), /COMPOSE_CREATOR_IMAGE_EVIDENCE/);
});

// Operator-supplied production identities in synthetic Engine responses only.
for (const [name, imageId, manifestId] of [
  ['backend', 'sha256:208edce139700efad7f29710cf0cee9786f72e878845bb2200494f522d5c9086', 'sha256:764857911313c47b58f46b95e904c2b496a8f456d0a9eee2e02e9870c452c3d1'],
  ['frontend', 'sha256:7115722c96c3343fceb12a6e2271f99bba85a9611d1b6314432df380b1a7b645', 'sha256:05ed9acc0b9abe445e9b29f4703f427199e3b32b1064e1937587941cbbdb2307'],
]) test(`Compose 5.5.1 reconstructs supplied ${name} runnable identity and excludes attestation`, () => {
  const d = data();
  d.input.version = '5.5.1';
  d.input.container.Image = imageId;
  d.input.container.Config.Labels['com.docker.compose.image'] = manifestId;
  d.input.container.Config.Labels['com.docker.compose.version'] = '5.5.1';
  d.input.image.Id = d.evidence.image.Id = imageId;
  d.evidence.image.Manifests = [manifest(manifestId), { ID: image('attestation'), Kind: 'attestation', Available: true }];
  verify(d);
});
for (const [name, mutate] of [
  ['index substituted for runnable', (d) => { d.input.container.Config.Labels['com.docker.compose.image'] = approved; }],
  ['incorrect runnable', (d) => { d.input.container.Config.Labels['com.docker.compose.image'] = image('wrong'); }],
  ['missing manifest data', (d) => { delete d.evidence.image.Manifests; }],
  ['ambiguous matching manifests', (d) => { d.evidence.image.Manifests.push(manifest(image('second'))); }],
  ['wrong native platform', (d) => { d.evidence.image.Manifests = [manifest(runnable, { os: 'linux', architecture: 'arm64' })]; }],
  ['unavailable runnable', (d) => { d.evidence.image.Manifests[0].Available = false; }],
  ['attestation is not runnable', (d) => { d.evidence.image.Manifests[0].Kind = 'attestation'; }],
  ['different inspected image', (d) => { d.evidence.image.Id = image('other'); }],
  ['different daemon', (d) => { d.evidence.daemon.ID = 'other-daemon'; }],
]) test(`Compose 5.5.1 rejects ${name}`, () => {
  const d = data(); d.input.version = '5.5.1'; mutate(d);
  assert.throws(() => verify(d), { message: 'COMPOSE_CREATOR_IMAGE_EVIDENCE' });
});
test('Compose 5.5.1 retains verified classic-store fallback only without manifest data', () => {
  const d = data();d.input.version = '5.5.1';
  d.evidence.daemon.Driver = 'overlay2';d.evidence.daemon.DriverStatus = [];
  delete d.evidence.image.Manifests;
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  verify(d);
});

function ubuntuData() {
  const compat = require('./release-compose-compatibility.cjs'), p = compat.profile(compat.RECOVERY), d = data();
  Object.assign(d.input, {version: p.cliVersion, compatibilityProfile: p.id,
    composeBinary: {path: p.composePath, sha256: p.composeSha256, version: p.cliVersion}});
  d.evidence.apiVersion = p.directApi;
  d.input.container.Config.Labels['com.docker.compose.version'] = p.creatorVersion;
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  return d;
}
// Exercise the real runDocker adapter and planner. Only native attestation,
// process completion and Engine evidence are modeled; stdout is never parsed
// by the test before the production adapter receives it.
function subprocessPlanner(f, docker, binding, imageEvidence) {
  const Module=require('node:module'),compat=require('./release-compose-compatibility.cjs'),calls=[];
  const executable=binding?.docker.executable;
  const complete=(exe,args,options)=>{
    calls.push({exe,args});assert(!args.includes('up'));
    if(exe===process.execPath){
      assert.deepEqual(args,[path.join(__dirname,'release-image-identity.cjs'),'--read-local-daemon']);
      const request=JSON.parse(options.input);assert.equal(request.endpoint,'unix:///var/run/docker.sock');
      return JSON.stringify({daemon:JSON.parse(docker(f.manifest,['info','--format','{{json .}}']))});
    }
    const compose=exe===binding?.docker.composeExecutable;
    assert(compose||exe===(executable||'docker'));
    if(compose&&args[0]==='docker-cli-plugin-metadata')return docker(f.manifest,['compose',...args]);
    const prefix=binding?['--config',compat.CONFIG,'--context','default']:['--context',f.manifest.docker.context];
    assert.deepEqual(args.slice(0,prefix.length),prefix);
    const command=[...(compose?['compose']:[]),...args.slice(prefix.length)];
    assert(!binding||command[0]!=='info');
    return docker(f.manifest,command,options.timeout,options.input);
  };
  const load=(name,identity)=>{
    const filename=path.join(__dirname,name),mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(__dirname);
    const original=mod.require.bind(mod);
    mod.require=request=>request==='node:child_process'?{...original(request),execFileSync:complete}:
      request==='./release-compose-compatibility.cjs'?{...compat,attestRecovery:target=>{
        assert(binding);assert.equal(target.context,'default');assert.equal(target.endpoint,'unix:///var/run/docker.sock');return binding;
      }}:request==='./release-image-identity.cjs'&&identity?identity:original(request);
    mod._compile(fs.readFileSync(filename,'utf8'),filename);return mod.exports;
  };
  const identity=load('release-image-identity.cjs');
  const runtime=load('verify-release-plan.cjs',identity);
  return {tool:runtime.createTool({imageEvidence,composeAttestation:()=>binding}),processCalls:calls};
}
const framedRecoveryVersion='2.40.3+ds1-0ubuntu1\n';
const recoveryStdoutVectors=[
  ['exact LF',framedRecoveryVersion,true],
  ['leading space',' 2.40.3+ds1-0ubuntu1\n'],['trailing space','2.40.3+ds1-0ubuntu1 \n'],
  ['leading tab','\t2.40.3+ds1-0ubuntu1\n'],['trailing tab','2.40.3+ds1-0ubuntu1\t\n'],
  ['BOM','\uFEFF2.40.3+ds1-0ubuntu1\n'],['extra LF','2.40.3+ds1-0ubuntu1\n\n'],
  ['missing LF','2.40.3+ds1-0ubuntu1'],['CRLF','2.40.3+ds1-0ubuntu1\r\n'],
  ['desktop suffix','2.40.3+ds1-0ubuntu1-desktop.9\n'],['Ubuntu suffix','2.40.3+ds1-0ubuntu2\n'],['numeric alias','2.40.3\n'],
  ['embedded NUL','2.40.3+ds1-0ubuntu1\0\n'],['escape control','2.40.3+ds1-0ubuntu1\x1b\n'],['embedded LF','2.40.3+ds1-0u\nbuntu1\n'],
];
function recoveryPlanner(t, rawVersion, processBoundary=false) {
  const compat=require('./release-compose-compatibility.cjs'),p=compat.profile(compat.RECOVERY),f=fixture();t.after(f.cleanup);
  f.manifest.compatibilityProfile=p.id;
  for(const c of Object.values(f.containers))c.Config.Labels['com.docker.compose.version']=p.creatorVersion;
  const binding={profileId:p.id,policyFingerprint:'a'.repeat(64),docker:{composeExecutable:p.composePath,composeSha256:p.composeSha256},
    plugin:{path:p.composePath,sha256:p.composeSha256,version:p.cliVersion}};
  const docker=(m,args,timeout,input)=>{
    if(args[0]==='compose'&&args[1]==='docker-cli-plugin-metadata')return JSON.stringify({SchemaVersion:'0.1.0',Vendor:'Docker Inc.',Version:p.cliVersion,ShortDescription:'Compose'});
    if(args[0]==='version')return JSON.stringify({Client:{Version:p.clientVersion},Server:{Version:p.engineVersion,ApiVersion:p.maxApi,MinAPIVersion:p.minApi}});
    if(args[0]==='info')return JSON.stringify({ID:m.docker.daemonId,OSType:'linux',Architecture:'amd64',ClientInfo:{Plugins:[{Name:'compose',Path:p.composePath,Version:p.cliVersion}]}});
    if(args[0]==='compose'&&args[1]==='version')return rawVersion;
    return f.docker(m,args,timeout,input);
  };
  const imageEvidence=(m,id)=>({apiVersion:p.directApi,daemon:{ID:m.docker.daemonId,OSType:'linux',Architecture:'amd64',Driver:'overlayfs',
    DriverStatus:[['driver-type','io.containerd.snapshotter.v1']]},image:{Id:id,Os:'linux',Architecture:'amd64',Manifests:[manifest(image('native '+id))]}});
  if(processBoundary){
    Object.assign(f.manifest.docker,{context:'default',endpoint:'unix:///var/run/docker.sock'});
    Object.assign(binding.docker,{executable:'/usr/bin/docker',configDirectory:compat.CONFIG});
    return {f,...subprocessPlanner(f,docker,binding,imageEvidence)};
  }
  return {f,tool:createTool({docker,imageEvidence,locks:(_m,op)=>op(),composeAttestation:()=>binding})};
}
for(const [name,stdout,accepted=false]of recoveryStdoutVectors)test(`production adapter and planner recovery framing: ${name}`,t=>{
  const {f,tool,processCalls}=recoveryPlanner(t,stdout,true);
  if(accepted)assert.equal(tool.plan(f.manifest).outcome,'PLAN');
  else assert.throws(()=>tool.plan(f.manifest),{code:'DOCKER_COMMAND_FAILED'});
  assert.equal(processCalls.filter(c=>c.exe.endsWith('/docker-compose')&&c.args.slice(-2).join(' ')==='version --short').length,1);
  assert(!f.calls.some(a=>a.includes('up')));
});
test('production adapter and planner retain historical baseline stdout normalization',t=>{
  const f=fixture();t.after(f.cleanup);
  const docker=(m,args,...rest)=>args[0]==='compose'&&args[1]==='version'?' \tv2.40.2-desktop.9 \r\n':f.docker(m,args,...rest);
  const {tool,processCalls}=subprocessPlanner(f,docker);
  assert.equal(tool.plan(f.manifest).outcome,'PLAN');assert(processCalls.some(c=>c.exe==='docker'&&c.args.includes('version')));
});
for(const failure of [null,'wrong daemon','wrong API','HTTP failure','malformed JSON','oversized response','daemon drift'])
test(`recovery direct daemon observation ${failure||'uses only fixed GETs without CLI discovery'}`,async t=>{
  const {EventEmitter}=require('node:events'),compat=require('./release-compose-compatibility.cjs'),p=compat.profile(compat.RECOVERY);
  const {queryDaemon}=require('./release-image-identity.cjs'),calls=[];
  t.mock.method(http,'get',(options,callback)=>{
    calls.push([options.method||'GET',options.path]);assert.equal(options.socketPath,'/var/run/docker.sock');
    const request=new EventEmitter();request.destroy=error=>{if(error)request.emit('error',error);request.emit('close');};
    queueMicrotask(()=>{
      const response=Object.assign(new EventEmitter(),{statusCode:failure==='HTTP failure'?403:200});callback(response);
      const value=options.path==='/version'?{Version:p.engineVersion,ApiVersion:failure==='wrong API'?'1.56':p.maxApi,MinAPIVersion:p.minApi}:
        {ID:failure==='wrong daemon'||failure==='daemon drift'&&calls.length===3?'other':'approved-daemon',OSType:'linux',Architecture:'amd64'};
      response.emit('data',Buffer.from(failure==='malformed JSON'?'invalid':failure==='oversized response'?'x'.repeat(8*1024*1024+1):JSON.stringify(value)));
      response.emit('end');request.emit('close');
    });return request;
  });
  const request={endpoint:'unix:///var/run/docker.sock',daemonId:'approved-daemon',compatibilityProfile:p.id};
  if(failure)await assert.rejects(queryDaemon(request));
  else {assert.equal((await queryDaemon(request)).daemon.ID,request.daemonId);
    assert.deepEqual(calls,[['GET','/version'],['GET','/v1.52/info'],['GET','/v1.52/info']]);}
  assert(calls.every(([method,route])=>method==='GET'&&['/version','/v1.52/info'].includes(route)));
});
test('daemon-only reader rejects remote endpoints and missing or mixed profiles before HTTP',async t=>{
  const {queryDaemon}=require('./release-image-identity.cjs'),compat=require('./release-compose-compatibility.cjs');let calls=0;
  t.mock.method(http,'get',()=>{calls++;assert.fail('HTTP must not be reached');});
  for(const request of [{endpoint:'tcp://127.0.0.1:2375',compatibilityProfile:compat.RECOVERY},
    {endpoint:'unix:///var/run/docker.sock'}, {endpoint:'unix:///var/run/docker.sock',compatibilityProfile:compat.BASELINE}])
    await assert.rejects(queryDaemon({...request,daemonId:'approved-daemon'}));
  assert.equal(calls,0);
});
test('recovery planner accepts the exact approved raw version',t=>{
  const {f,tool}=recoveryPlanner(t,'2.40.3+ds1-0ubuntu1');assert.equal(tool.plan(f.manifest).outcome,'PLAN');
});
for(const version of ['2.40.3+ds1-0ubuntu1-desktop.9','2.40.3+ds1-0ubuntu2','2.40.3'])test(`recovery planner rejects raw ${version}`,t=>{
  const {f,tool}=recoveryPlanner(t,version);assert.throws(()=>tool.plan(f.manifest),{code:'COMPOSE_CREATOR_EVIDENCE'});
  assert(!f.calls.some(a=>a.includes('up')));
});
test('historical baseline normalization is preserved',t=>{
  const f=fixture();t.after(f.cleanup);
  const docker=(m,args,...rest)=>args[0]==='compose'&&args[1]==='version'?'2.40.2-desktop.9':f.docker(m,args,...rest);
  assert.equal(createTool({docker,locks:(_m,op)=>op()}).plan(f.manifest).outcome,'PLAN');
});
test('reviewed Ubuntu producer keeps raw CLI, numeric creator version and approved image ID distinct', () => {
  const d = ubuntuData();
  verifyCreatorImage(d.input, () => d.evidence);
});
for (const [name, change] of [
  ['older unreviewed version', d => {delete d.input.compatibilityProfile; d.input.version = '2.39.0';}],
  ['numeric raw version', d => {d.input.version = '2.40.3';}],
  ['other Ubuntu suffix', d => {d.input.version = '2.40.3+ds1-0ubuntu2';}],
  ['full suffix in creator label', d => {d.input.container.Config.Labels['com.docker.compose.version'] = d.input.version;}],
  ['runnable manifest substituted for image ID', d => {d.input.container.Config.Labels['com.docker.compose.image'] = runnable;}],
  ['wrong executable', d => {d.input.composeBinary.path = '/unapproved';}],
  ['wrong binary hash', d => {d.input.composeBinary.sha256 = '0'.repeat(64);}],
  ['wrong platform', d => {d.input.image.Architecture = 'arm64';}],
  ['ambiguous native manifests', d => {d.evidence.image.Manifests.push(manifest(image('second native')));}],
  ['missing containerd manifests', d => {delete d.evidence.image.Manifests;}],
  ['mixed evidence API', d => {d.evidence.apiVersion = '1.56';}],
  ['unapproved profile', d => {d.input.compatibilityProfile = 'unreviewed';}],
]) test(`Ubuntu producer rejects ${name}`, () => {
  const d = ubuntuData(); change(d); assert.throws(() => verify(d), /COMPOSE_CREATOR_IMAGE_EVIDENCE/);
});

test('mocked Ubuntu release planning binds binary profile and numeric creator labels', t => {
  const compat = require('./release-compose-compatibility.cjs'), p = compat.profile(compat.RECOVERY), f = fixture();
  t.after(f.cleanup); f.manifest.compatibilityProfile = p.id;
  for (const c of Object.values(f.containers)) c.Config.Labels['com.docker.compose.version'] = p.creatorVersion;
  const binding = {profileId: p.id, policyFingerprint: 'a'.repeat(64),
    docker: {composeExecutable: p.composePath, composeSha256: p.composeSha256},
    plugin: {path: p.composePath, sha256: p.composeSha256, version: p.cliVersion}};
  const docker = (m, args, timeout, input) => {
    if(args[0]==='compose'&&args[1]==='docker-cli-plugin-metadata')return JSON.stringify({SchemaVersion:'0.1.0',Vendor:'Docker Inc.',Version:p.cliVersion,ShortDescription:'Compose'});
    if (args[0] === 'version') return JSON.stringify({Client: {Version: p.clientVersion},
      Server: {Version: p.engineVersion, ApiVersion: p.maxApi, MinAPIVersion: p.minApi}});
    if (args[0] === 'info') return JSON.stringify({ID: m.docker.daemonId, OSType: 'linux', Architecture: 'amd64',
      ClientInfo: {Plugins: [{Name: 'compose', Path: p.composePath, Version: p.cliVersion}]}});
    if (args[0] === 'compose' && args[1] === 'version') return p.cliVersion;
    return f.docker(m, args, timeout, input);
  };
  const imageEvidence = (m, id) => {const inspected = {Id:id,Os:'linux',Architecture:'amd64',Manifests:[manifest(image('native '+id))]};
    return {apiVersion:p.directApi,daemon:{ID:m.docker.daemonId,OSType:'linux',Architecture:'amd64',Driver:'overlayfs',
      DriverStatus:[['driver-type','io.containerd.snapshotter.v1']]},image:inspected};};
  const tool = createTool({docker, imageEvidence, locks: (_m, op) => op(), composeAttestation: () => binding});
  const plan = tool.plan(f.manifest); assert.equal(f.calls.filter(a => a.includes('up')).length, 0);
  binding.policyFingerprint = 'b'.repeat(64);
  assert.notEqual(tool.plan(f.manifest).token, plan.token);
  assert.throws(() => tool.activate(f.manifest, plan.token), {code: 'PLAN_APPROVAL_MISMATCH'});
  binding.policyFingerprint = 'a'.repeat(64);
  tool.activate(f.manifest, plan.token);
  const receipt = JSON.parse(fs.readFileSync(path.join(f.manifest.stateDirectory, f.manifest.releaseId+'.json')));
  assert.equal(receipt.compatibilityBinding.policyFingerprint, binding.policyFingerprint);
  binding.policyFingerprint = 'b'.repeat(64);
  assert.throws(() => tool.plan(f.manifest), {code: 'RECEIPT_MANIFEST_MISMATCH'});
  binding.policyFingerprint = 'a'.repeat(64);
  binding.plugin.path = '/unapproved'; assert.throws(() => tool.plan(f.manifest), {code: 'COMPOSE_CREATOR_EVIDENCE'});
});
test('native arm64/v8 manifest and daemon architecture aliases are independently checked', () => {
  const d = data();
  d.input.daemon.Architecture = d.evidence.daemon.Architecture = 'aarch64';
  d.input.image.Architecture = d.evidence.image.Architecture = 'arm64';
  d.evidence.image.Variant = 'v8';
  d.evidence.image.Manifests[0].ImageData.Platform = {
    os: 'linux',
    architecture: 'arm64',
    variant: 'v8',
  };
  verify(d);
});
test('Compose 5.6.0 on independently verified classic store supports image-ID identity', () => {
  const d = data();
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  d.evidence.daemon.Driver = 'overlay2';
  d.evidence.daemon.DriverStatus = [['Backing Filesystem', 'extfs']];
  delete d.evidence.image.Manifests;
  verify(d);
});
test('Compose 5.6.0 supports pre-1.48 API fallback only with independently inspected approved ID', () => {
  const d = data();
  d.evidence.apiVersion = '1.47';
  delete d.evidence.image.Manifests;
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  verify(d);
});
test('single available locally-built image without ImageData uses verified flat native platform', () => {
  const d = data();
  delete d.evidence.image.Manifests[0].ImageData;
  verify(d);
});
test('optional container manifest descriptor must agree with independently inspected runnable manifest', () => {
  const d = data();
  d.input.container.ImageManifestDescriptor = {
    digest: runnable,
    platform: linux,
  };
  verify(d);
});
for (const [name, change] of [
  [
    'actual container image mismatch',
    (d) => {
      d.input.container.Image = image('wrong-container-image');
    },
  ],
  [
    'forged valid sha256 label',
    (d) => {
      d.input.container.Config.Labels['com.docker.compose.image'] =
        image('forged');
    },
  ],
  [
    'forged plain-image-ID downgrade on manifest store',
    (d) => {
      d.input.container.Config.Labels['com.docker.compose.image'] = approved;
    },
  ],
  [
    'incorrect manifest digest',
    (d) => {
      d.evidence.image.Manifests[0] = manifest(image('other-manifest'));
    },
  ],
  [
    'inconsistent manifest descriptor',
    (d) => {
      d.evidence.image.Manifests[0].Descriptor.digest = image('other');
    },
  ],
  [
    'inconsistent manifest platform descriptor',
    (d) => {
      d.evidence.image.Manifests[0].Descriptor.platform = {
        os: 'linux',
        architecture: 'arm64',
      };
    },
  ],
  [
    'wrong platform',
    (d) => {
      d.evidence.image.Manifests[0].ImageData.Platform.architecture = 'arm64';
    },
  ],
  [
    'unsupported platform variant',
    (d) => {
      d.evidence.image.Manifests[0].ImageData.Platform.variant = 'v3';
    },
  ],
  [
    'unavailable runnable manifest',
    (d) => {
      d.evidence.image.Manifests[0].Available = false;
    },
  ],
  [
    'attestation is not runnable identity',
    (d) => {
      d.evidence.image.Manifests[0].Kind = 'attestation';
    },
  ],
  [
    'ambiguous native manifests',
    (d) => {
      d.evidence.image.Manifests.push(manifest(image('second-native')));
    },
  ],
  [
    'missing manifest evidence on containerd store',
    (d) => {
      delete d.evidence.image.Manifests;
    },
  ],
  [
    'empty manifest evidence on containerd store',
    (d) => {
      d.evidence.image.Manifests = [];
    },
  ],
  [
    'malformed manifest evidence',
    (d) => {
      d.evidence.image.Manifests = {};
    },
  ],
  [
    'unknown store is not legacy fallback',
    (d) => {
      delete d.evidence.image.Manifests;
      d.evidence.daemon.Driver = 'unknown';
    },
  ],
  [
    'missing creator label',
    (d) => {
      delete d.input.container.Config.Labels['com.docker.compose.image'];
    },
  ],
  [
    'invalid creator label',
    (d) => {
      d.input.container.Config.Labels['com.docker.compose.image'] =
        'sha256:123';
    },
  ],
  [
    'API returns another image ID',
    (d) => {
      d.evidence.image.Id = image('other-image');
    },
  ],
  [
    'API returns another daemon',
    (d) => {
      d.evidence.daemon.ID = 'other-daemon';
    },
  ],
  [
    'API flat platform disagrees',
    (d) => {
      d.evidence.image.Architecture = 'arm64';
    },
  ],
  [
    'container manifest descriptor disagrees',
    (d) => {
      d.input.container.ImageManifestDescriptor = { digest: image('wrong') };
    },
  ],
  [
    'container platform descriptor disagrees',
    (d) => {
      d.input.container.ImageManifestDescriptor = {
        digest: runnable,
        platform: { os: 'linux', architecture: 'arm64' },
      };
    },
  ],
  [
    'unreviewed creator algorithm',
    (d) => {
      d.input.version = '5.7.0';
    },
  ],
  [
    'unvalidated API representation',
    (d) => {
      d.evidence.apiVersion = '1.57';
    },
  ],
  [
    'unapproved explicit platform',
    (d) => {
      d.input.service.platform = 'linux/arm64';
    },
  ],
])
  test(`creator evidence rejects ${name}`, () => {
    const d = data();
    change(d);
    assert.throws(() => verify(d), /COMPOSE_CREATOR_IMAGE_EVIDENCE/);
  });
test('manifest lookup failure is not silently converted to legacy fallback', () => {
  const d = data();
  assert.throws(
    () =>
      verifyCreatorImage(d.input, () => {
        throw new Error('socket unavailable');
      }),
    /socket unavailable/,
  );
});
test('full release planning accepts genuine 5.6.0 evidence and queries approved immutable ID only', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  f.containers.backend.Config.Labels['com.docker.compose.version'] = '5.6.0';
  f.containers.backend.Config.Labels['com.docker.compose.image'] = runnable;
  const reads = [];
  const tool = createTool({
    docker: (m, args, timeout, input) =>
      args[0] === 'compose' && args[1] === 'version'
        ? '5.6.0'
        : f.docker(m, args, timeout, input),
    imageEvidence: (m, id) => {
      reads.push(id);
      return {
        apiVersion: '1.56',
        daemon: {
          ID: m.docker.daemonId,
          OSType: 'linux',
          Architecture: 'amd64',
        },
        image: {
          Id: id,
          Os: 'linux',
          Architecture: 'amd64',
          Manifests: [manifest()],
        },
      };
    },
  });
  assert.equal(tool.plan(f.manifest).outcome, 'PLAN');
  assert.deepEqual(reads, [f.manifest.images.backend.previousImageId]);
  assert.equal(
    f.calls.some((args) => args.includes('up')),
    false,
  );
  // A fresh approved runtime fingerprint must not bless a forged creator label.
  f.containers.backend.Config.Labels['com.docker.compose.image'] =
    image('forged');
  assert.throws(() => tool.plan(f.manifest), {
    code: 'COMPOSE_CREATOR_EVIDENCE',
  });
});
test('identity-affecting ambient Docker API/platform variables are stripped', () => {
  for (const key of ['DOCKER_API_VERSION', 'DOCKER_DEFAULT_PLATFORM']) {
    const old = process.env[key];
    process.env[key] = 'unapproved';
    try {
      assert.equal(sanitizedEnvironment()[key], undefined);
    } finally {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  }
});
test('Compose 5.6.0 preserves activation, no-op and fenced rollback checks', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const digest = (id) => image(`runnable:${id}`);
  const setCreator = () => {
    const c = f.containers.backend;
    c.Config.Labels['com.docker.compose.version'] = '5.6.0';
    c.Config.Labels['com.docker.compose.image'] = digest(c.Image);
  };
  setCreator();
  const tool = createTool({
    locks: (_m, op) => op(),
    docker: (m, args, timeout, input) => {
      if (args[0] === 'compose' && args[1] === 'version') return '5.6.0';
      const result = f.docker(m, args, timeout, input);
      if (args.includes('up')) setCreator();
      return result;
    },
    imageEvidence: (m, id) => ({
      apiVersion: '1.56',
      daemon: { ID: m.docker.daemonId, OSType: 'linux', Architecture: 'amd64' },
      image: {
        Id: id,
        Os: 'linux',
        Architecture: 'amd64',
        Manifests: [manifest(digest(id))],
      },
    }),
  });
  assert.equal(
    tool.activate(f.manifest, tool.plan(f.manifest).token).outcome,
    'ACTIVATED',
  );
  assert.equal(
    tool.activate(f.manifest, tool.plan(f.manifest).token).outcome,
    'NO_OP',
  );
  assert.equal(tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
  assert.equal(
    f.containers.backend.Image,
    f.manifest.images.backend.previousImageId,
  );
});
test('Engine reader rejects remote endpoints and traversal before opening a connection', async () => {
  for (const endpoint of [
    'tcp://127.0.0.1:2375',
    'http://example.invalid',
    'unix:///tmp/../docker.sock',
    'npipe:////remote/pipe/docker_engine',
  ]) {
    assert.throws(() => socketPath(endpoint));
    await assert.rejects(
      queryEngine({ endpoint, daemonId: 'fixture', imageId: approved }),
    );
  }
});
async function engineServer(t, respond) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoi4-engine-evidence-'));
  const socket =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\hoi4-engine-evidence-${process.pid}`
      : path.join(root, 'engine.sock');
  const requests = [];
  const server = http.createServer((q, s) => {
    requests.push([q.method, q.url]);
    s.setHeader('Content-Type', 'application/json');
    respond(q, s, requests);
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmdirSync(root);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  const endpoint =
    process.platform === 'win32'
      ? `npipe:////./pipe/hoi4-engine-evidence-${process.pid}`
      : `unix://${socket}`;
  return {
    requests,
    target: {
      endpoint,
      daemonId: 'isolated-daemon',
      imageId: approved,
    },
  };
}
function normalResponse(
  q,
  s,
  version = { ApiVersion: '1.56', MinAPIVersion: '1.44' },
) {
  s.end(
    JSON.stringify(
      q.url === '/version'
        ? version
        : q.url.endsWith('/info')
          ? data().evidence.daemon
          : data().evidence.image,
    ),
  );
}
test('Engine reader uses bounded read-only local API and requests manifests of approved ID', async (t) => {
  const { target, requests } = await engineServer(t, (q, s) =>
    normalResponse(q, s),
  );
  const result = await queryEngine(target);
  assert.equal(result.image.Id, approved);
  assert.deepEqual(requests, [
    ['GET', '/version'],
    ['GET', '/v1.56/info'],
    ['GET', `/v1.56/images/${approved}/json?manifests=true`],
    ['GET', '/v1.56/info'],
  ]);
});
test('Engine reader honors older negotiated APIs without inventing manifest data', async (t) => {
  const { target, requests } = await engineServer(t, (q, s) =>
    normalResponse(q, s, { ApiVersion: '1.47', MinAPIVersion: '1.24' }),
  );
  const result = await queryEngine(target);
  assert.equal(result.apiVersion, '1.47');
  assert(requests.some(([, url]) => url === `/v1.47/images/${approved}/json`));
});
for (const mode of [
  'HTTP failure',
  'malformed JSON',
  'wrong daemon',
  'daemon changes during inspection',
  'unsupported minimum API',
  'oversized response',
])
  test(`Engine reader fails closed on ${mode}`, async (t) => {
    const { target } = await engineServer(t, (q, s, requests) => {
      if (mode === 'HTTP failure') {
        s.statusCode = 403;
        s.end('{}');
      } else if (mode === 'malformed JSON') s.end('not JSON');
      else if (mode === 'oversized response')
        s.end('x'.repeat(8 * 1024 * 1024 + 1));
      else if (mode === 'unsupported minimum API')
        normalResponse(q, s, { ApiVersion: '1.57', MinAPIVersion: '1.57' });
      else if (
        q.url.endsWith('/info') &&
        (mode === 'wrong daemon' || requests.length === 4)
      )
        s.end(
          JSON.stringify({ ...data().evidence.daemon, ID: 'other-daemon' }),
        );
      else normalResponse(q, s);
    });
    await assert.rejects(queryEngine(target));
  });
test('Engine evidence worker uses synthetic local Engine and sanitizes failures', async (t) => {
  const { target } = await engineServer(t, (q, s) => normalResponse(q, s));
  async function worker(input) {
    const child = spawn(
      process.execPath,
      [
        path.join(__dirname, 'release-image-identity.cjs'),
        '--read-local-engine',
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: sanitizedEnvironment(),
        windowsHide: true,
      },
    );
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdin.end(JSON.stringify(input));
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    return { code, stdout, stderr };
  }
  const success = await worker(target);
  assert.equal(success.code, 0);
  assert.equal(JSON.parse(success.stdout).image.Id, approved);
  const failure = await worker({ ...target, daemonId: 'wrong-daemon' });
  assert.equal(failure.code, 1);
  assert.equal(failure.stdout, '');
  assert.equal(failure.stderr, 'COMPOSE_CREATOR_IMAGE_EVIDENCE\n');
});
