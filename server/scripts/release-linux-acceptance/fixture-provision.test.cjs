'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {hash}=require('./safety.cjs');
const {TRACKED,objectId,validateProof}=require('./source-proof.cjs');
const pack=require('./fixture-package.cjs');
const {INPUT_ROOT,inspectPath}=require('./fixtures.cjs');
const probe=require('./fixture-probe.cjs');
const cli=require('./fixture-cli.cjs');
const {runCandidateInspection,runPreflight}=require('./preflight.cjs');
const {fixture:attestation}=require('./attestation-fixture.cjs');
const id=s=>'sha256:'+hash(s);

// These are MOCKED Git-object/source/Engine models. Never Linux or Docker evidence.
function model(){
 const objects={},blobs={};
 const add=(type,bytes)=>{bytes=Buffer.from(bytes);const oid=objectId(type,bytes);objects[oid]={type,base64:bytes.toString('base64')};return oid;};
 const trie={};for(const p of TRACKED){let node=trie;const parts=p.split('/');for(const n of parts.slice(0,-1))node=node[n]||=(Object.create(null));
  const content=Buffer.from('MOCKED reviewed source '+p+'\n');blobs[p]=content;node[parts.at(-1)]=add('blob',content);}
 const tree=node=>add('tree',Buffer.concat(Object.entries(node).sort(([a],[b])=>a.localeCompare(b)).map(([name,value])=>{
  const directory=typeof value==='object',oid=directory?tree(value):value;
  return Buffer.concat([Buffer.from((directory?'40000':'100644')+' '+name+'\0'),Buffer.from(oid,'hex')]);
 })));
 const root=tree(trie),revision=add('commit',`tree ${root}\nauthor Mock <mock@example.invalid> 0 +0000\ncommitter Mock <mock@example.invalid> 0 +0000\n\nMOCKED\n`);
 const sources=Object.fromEntries(pack.GENERATORS.map(n=>[n,Buffer.from('MOCKED generator '+n+'\n').toString('base64')]));
 const images=Object.fromEntries(['baseline','candidate','edge'].map(r=>[r,{id:id(r),configSha256:hash(r==='edge'?'edge config':'same config'),os:'linux',architecture:'amd64'}]));
 const pkg=pack.buildPackage(revision,{sourceRevision:revision,objects},sources,images),raw=pack.pretty(pkg);
 const files=new Map(),dirs=new Set(['/', '/home','/home/tester',INPUT_ROOT]),statOverrides=new Map(),fds=new Map();let next=10,writes=0;
 for(const [p,bytes] of Object.entries(blobs))files.set(path.join(pack.REPO,...p.split('/')),Buffer.from(bytes));
 for(const [p,b64] of Object.entries(sources))files.set(path.join(__dirname,p),Buffer.from(b64,'base64'));
 files.set(path.join(pack.REPO,'docs','release-phase-2b-linux-acceptance.md'),Buffer.from(pkg.designDocument.base64,'base64'));
 const isFile=p=>files.has(p),info=p=>({...{dev:1,ino:hash(p).slice(0,10),size:files.get(p)?.length||0,mtimeMs:1,ctimeMs:1,nlink:1,uid:1000,
  mode:isFile(p)?0o100600:0o40700,isFile:()=>isFile(p),isDirectory:()=>!isFile(p),isSymbolicLink:()=>false},...statOverrides.get(p)});
 const io={existsSync:p=>files.has(p)||dirs.has(p),realpathSync:p=>p,lstatSync:info,
  readdirSync:p=>[...files.keys(),...dirs].filter(n=>n.startsWith(p+'/')&&!n.slice(p.length+1).includes('/')).map(n=>n.slice(p.length+1)),
  mkdirSync(p){if(this.existsSync(p))throw Error('exists');dirs.add(p);writes++;},
  openSync(p,flags,mode){if(flags&fs.constants.O_CREAT){assert(flags&fs.constants.O_EXCL);assert.equal(mode,0o600);if(this.existsSync(p))throw Error('exists');files.set(p,Buffer.alloc(0));writes++;}
   const fd=next++;fds.set(fd,p);return fd;},fstatSync:fd=>info(fds.get(fd)),readFileSync:fd=>Buffer.from(files.get(fds.get(fd))),
  writeFileSync(fd,value){files.set(fds.get(fd),Buffer.from(value));writes++;},fsyncSync:()=>{},closeSync:fd=>fds.delete(fd)};
 return {pkg,raw,revision,blobs,files,dirs,statOverrides,io,options:{io,uid:1000},writes:()=>writes};
}
function install(m){return pack.installPackage(m.raw,hash(m.raw),m.revision,{...m.options,authorizeInstall:hash(m.raw)});}
test('deterministic real fixture programs and complete artifact hashes have a positive controlled installation',()=>{
 const m=model(),a=pack.candidate(m.pkg,m.raw),b=pack.candidate(structuredClone(m.pkg),m.raw);
 assert.deepEqual(a,b);assert(a.artifactFiles.length<=20);assert.equal(a.sourceRevision,m.revision);
 assert(pack.contents(m.pkg,m.raw)['server.cjs'].includes('isolated release fixture'));
 assert.equal(install(m).candidateFingerprint,hash(a));assert(!m.files.has(`${INPUT_ROOT}/images.json`));
 assert.equal(pack.verifyInstalled(a,m.options).packageFingerprint,hash(m.raw));
 assert.equal(JSON.parse(m.files.get(pack.CANDIDATE)).sourceRevision,m.revision);
});
for(const [name,change] of [
 ['missing revision',m=>{delete m.pkg.sourceRevision;}],['wrong revision',m=>{m.pkg.sourceRevision='a'.repeat(40);}],
 ['missing compatibility ledger',m=>{delete m.pkg.compatibilityProfiles;}],
 ['changed compatibility ledger',m=>{m.pkg.compatibilityProfiles[Object.keys(m.pkg.compatibilityProfiles)[0]]=hash('unreviewed');}],
 ['old package schema',m=>{m.pkg.schemaVersion=1;}],
 ['tooling revision mismatch',m=>{m.pkg.releaseToolingRevision='b'.repeat(40);}],
 ['Git blob corruption',m=>{const o=Object.values(m.pkg.gitProof.objects).find(o=>o.type==='blob');o.base64=Buffer.from('tampered').toString('base64');}],
 ['generation ledger corruption',m=>{m.pkg.generatorSources['fixture-content.cjs']=Buffer.from('changed').toString('base64');}],
 ['mutable image name',m=>{m.pkg.images.baseline.id='node:latest';}],
 ['config mismatch',m=>{m.pkg.images.candidate.configSha256=hash('different');}],
 ['same image IDs',m=>{m.pkg.images.candidate.id=m.pkg.images.baseline.id;}],
 ['wrong OS',m=>{m.pkg.images.edge.os='windows';}],['wrong architecture',m=>{m.pkg.images.baseline.architecture='arm64';}],
])test(`source package refuses ${name}`,()=>{const m=model();change(m);assert.throws(()=>pack.validatePackage(m.pkg,m.revision));});
test('wrong source and package fingerprints fail before any provisioning writes',()=>{
 const m=model();assert.throws(()=>pack.installPackage(m.raw,hash('other'),m.revision,{...m.options,authorizeInstall:hash('other')}),{code:'SOURCE_PROVENANCE'});
 assert.throws(()=>pack.installPackage(m.raw,hash(m.raw),'a'.repeat(40),{...m.options,authorizeInstall:hash(m.raw)}),{code:'SOURCE_PROVENANCE'});assert.equal(m.writes(),0);
});
test('installation requires explicit fingerprint-bound authorization',()=>{const m=model();assert.throws(()=>pack.installPackage(m.raw,hash(m.raw),m.revision,m.options),{code:'PREPARATION_APPROVAL'});assert.equal(m.writes(),0);});
test('copied release tooling and generation bytes must match independently of checkout HEAD',()=>{
 for(const [file,code] of [[path.join(pack.REPO,...TRACKED[0].split('/')),'TOOLING_MISMATCH'],[path.join(__dirname,'fixture-content.cjs'),'GENERATOR_MISMATCH']]){
  const m=model();m.files.set(file,Buffer.from('unreviewed copied source'));assert.throws(()=>install(m),{code});assert.equal(m.writes(),0);
 }
});
for(const target of [pack.FIXTURES,pack.CANDIDATE,`${INPUT_ROOT}/images.json`,pack.COMPATIBILITY])test(`pre-existing ${path.posix.basename(target)} is never overwritten/adopted`,()=>{
 const m=model();m.files.set(target,Buffer.from('retained'));assert.throws(()=>install(m),{code:'DESTINATION_EXISTS'});assert.equal(m.files.get(target).toString(),'retained');assert.equal(m.writes(),0);
});
for(const [name,change] of [
 ['symlink', {isSymbolicLink:()=>true}],['hardlink',{nlink:2}],['unsafe permissions',{mode:0o100666}],['foreign owner',{uid:2000}],
])test(`approved artifacts reject ${name}`,()=>{
 const m=model();install(m);m.statOverrides.set(`${pack.FIXTURES}/server.cjs`,change);
 assert.throws(()=>pack.verifyInstalled(pack.candidate(m.pkg,m.raw),m.options),{code:'UNSAFE_PATH'});
});
test('unsafe parent and canonical-path escape refuse filesystem mutation',()=>{
 const m=model();m.statOverrides.set('/home/tester',{mode:0o40777});assert.throws(()=>install(m),{code:'UNSAFE_PATH'});assert.equal(m.writes(),0);
 assert.throws(()=>pack.writeExclusive('/safe/../production/file','x',{...m.options,platform:'linux'}),{code:'UNSAFE_PATH'});
});
for(const name of ['missing artifact','incorrect artifact','unexpected file','wrong hash'])test(`installed bundle rejects ${name}`,()=>{
 const m=model();install(m);const a=pack.candidate(m.pkg,m.raw);
 if(name==='missing artifact')m.files.delete(`${pack.FIXTURES}/server.cjs`);
 if(name==='incorrect artifact')m.files.set(`${pack.FIXTURES}/server.cjs`,Buffer.from('modified'));
 if(name==='unexpected file')m.files.set(`${pack.FIXTURES}/unreviewed`,Buffer.from('x'));
 if(name==='wrong hash')a.artifactFiles[0].sha256=hash('other');
 assert.throws(()=>pack.verifyInstalled(a,m.options));
});
test('protected approval writer uses exclusive creation and refuses replacement',()=>{
 const m=model();pack.writeExclusive(`${INPUT_ROOT}/images.json`,'first',{...m.options,platform:'linux'});
 assert.throws(()=>pack.writeExclusive(`${INPUT_ROOT}/images.json`,'second',{...m.options,platform:'linux'}),{code:'DESTINATION_EXISTS'});
 assert.equal(m.files.get(`${INPUT_ROOT}/images.json`).toString(),'first');
});
function probeModel(){
 const m=model(),plans=Object.fromEntries(['baseline','candidate','edge'].map(r=>[r,probe.spec(r,m.pkg.images,'a'.repeat(32),hash(m.raw),hash(pack.candidate(m.pkg,m.raw)),1000)]));
 const calls=[],created=new Map();
 const actual=(role,id)=>({Id:id,Name:'/'+plans[role].name,Image:plans[role].body.Image,Config:structuredClone(plans[role].body),
  HostConfig:{...structuredClone(plans[role].body.HostConfig),Privileged:false,PortBindings:{}},
  Mounts:[{Type:'bind',Source:pack.FIXTURES,Destination:'/fixture',RW:false}],State:{Status:'exited',ExitCode:0,OOMKilled:false,Error:''}});
 const io=async(_endpoint,method,route,body)=>{
  calls.push({method,route,body});
  if(route.includes('/create?')){const role=body.Labels['io.hoi4.acceptance.role'],newId=hash('new '+role);created.set(role,newId);return Buffer.from(JSON.stringify({Id:newId,Warnings:[]}));}
  const role=[...created].find(([,id])=>route.includes(id))?.[0];if(route.endsWith('/start'))return Buffer.alloc(0);
  assert(role);return Buffer.from(JSON.stringify(actual(role,created.get(role))));
 };
 return {m,plans,calls,actual,io};
}
test('runtime gate mutates only IDs returned by its own fresh create and cannot restart or adopt arbitrary IDs',async()=>{
 const p=probeModel(),old=hash('retained'),g=probe.ownedProbe({endpoint:'unix:///var/run/docker.sock',plans:p.plans,initialIds:[old],io:p.io});
 await assert.rejects(g.start('baseline'),{code:'PROBE_BLOCKED'});await g.create('baseline');await g.start('baseline');
 await assert.rejects(g.start('baseline'),{code:'PROBE_BLOCKED'});await assert.rejects(g.create('foreign'),{code:'PROBE_BLOCKED'});
 assert(p.calls.filter(c=>c.method==='POST').every(c=>!c.route.includes(old)&&!/(prune|remove|kill|stop|networks|volumes|images)/.test(c.route)));
 assert(p.plans.baseline.body.HostConfig.ReadonlyRootfs);assert.equal(p.plans.baseline.body.HostConfig.NetworkMode,'none');
});
test('foreign create identity and dangerous configuration cannot gain start authority',async()=>{
 const p=probeModel(),old=hash('retained');const g=probe.ownedProbe({endpoint:'unix:///var/run/docker.sock',plans:p.plans,initialIds:[old],io:async()=>Buffer.from(JSON.stringify({Id:old}))});
 await assert.rejects(g.create('baseline'),{code:'PROBE_BLOCKED'});
 p.plans.baseline.body.HostConfig.Privileged=true;
 assert.throws(()=>probe.ownedProbe({endpoint:'unix:///var/run/docker.sock',plans:p.plans,initialIds:[],io:p.io}),{code:'PROBE_BLOCKED'});assert.equal(p.calls.length,0);
});
for(const change of [a=>a.Image=id('foreign'),a=>{a.Mounts=[{Type:'volume',Name:'unowned'}];},a=>{a.HostConfig.NetworkMode='host';},a=>{a.Config.Labels={};}])test('foreign or changed container identity is rejected before start',()=>{
 const p=probeModel(),id=hash('owned'),a=p.actual('baseline',id);change(a);assert.throws(()=>probe.verifyContainer(a,p.plans.baseline,id),{code:'PROBE_BLOCKED'});
});
function frame(text,stream=1){const b=Buffer.from(text),head=Buffer.alloc(8);head[0]=stream;head.writeUInt32BE(b.length,4);return Buffer.concat([head,b]);}
const goodNode=JSON.stringify({schemaVersion:1,nodeMajor:22,http:true,health:true,readiness:true});
test('real probe output contract rejects incomplete, failed, secret-bearing or wrong-runtime output',()=>{
 assert.equal(probe.verifyOutput('baseline',frame(goodNode)),hash(frame(goodNode)));
 for(const bytes of [frame(goodNode.replace('22','20')),frame('SECRET invalid'),frame(goodNode,2),Buffer.from([1,0])])assert.throws(()=>probe.verifyOutput('baseline',bytes));
 const caddy={apps:{http:{servers:{srv0:{listen:[':8080'],routes:[{handle:[{handler:'reverse_proxy',upstreams:[{dial:'backend-proxy:3001'}]},{handler:'reverse_proxy',upstreams:[{dial:'frontend:80'}]}]}]}}}}};
 assert.equal(probe.verifyOutput('edge',frame(JSON.stringify(caddy))),hash(frame(JSON.stringify(caddy))));
 assert.throws(()=>probe.verifyOutput('edge',frame('{"apps":{"http":{"servers":{}}},"fake":"backend-proxy:3001 frontend:80"}')),{code:'IMAGE_INCOMPATIBLE'});
});
test('runtime receipt requires live exact image/command/ownership, terminal exit and matching output',async()=>{
 const p=probeModel(),approval=pack.candidate(p.m.pkg,p.m.raw),records=Object.fromEntries(['baseline','candidate','edge'].map(role=>[role,{id:hash('new '+role),outputSha256:''}]));
 const edge={apps:{http:{servers:{one:{listen:[':8080'],routes:[{handle:[{handler:'reverse_proxy',upstreams:[{dial:'backend-proxy:3001'}]},{handler:'reverse_proxy',upstreams:[{dial:'frontend:80'}]}]}]}}}}};
 const outputs=Object.fromEntries(Object.keys(records).map(r=>[r,frame(r==='edge'?JSON.stringify(edge):goodNode)]));
 for(const role of Object.keys(records))records[role].outputSha256=hash(outputs[role]);
 const host=attestation().host,daemonId=host.docker.daemonId;
 const receipt={schemaVersion:2,...probe.binding(host,daemonId),candidateFingerprint:hash(approval),packageFingerprint:hash(p.m.raw),runId:'a'.repeat(32),records};
 let running=false;
 const io=async(_endpoint,_method,route)=>{const role=Object.keys(records).find(r=>route.includes(records[r].id));assert(role);
  if(route.endsWith('/json')){const actual=p.actual(role,records[role].id);if(running)actual.State.Status='running';return Buffer.from(JSON.stringify(actual));}
  return outputs[role];};

 const read=()=>Buffer.from(JSON.stringify(receipt));
 assert.equal((await probe.verifyCompatibility(host,approval,{io,read,daemonId})).compatibilityFingerprint,hash(receipt));
 running=true;await assert.rejects(probe.verifyCompatibility(host,approval,{io,read,daemonId}),{code:'PROBE_BLOCKED'});running=false;
 receipt.packageFingerprint=hash('unreviewed');await assert.rejects(probe.verifyCompatibility(host,approval,{io,read,daemonId}),{code:'PROBE_BLOCKED'});
});
test('public failures suppress invalid source-package text and diagnostic secrets',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p2b-invalid-source-')),file=path.join(dir,'package.json'),raw='SECRET_TOKEN_INVALID_JSON';fs.writeFileSync(file,raw);
 const report=await cli.main(['verify-package','--source-revision','a'.repeat(40),'--package',file,'--expect-package',hash(raw)]);
 assert.equal(report.status,'BLOCKED');assert(!JSON.stringify(report).includes(raw));assert.equal(report.authorization.fixtureExecution,'DISABLED');
});
for(const [name,image,role] of [
 ['anonymous node volume',{Config:{Env:[],Volumes:{'/data':{}}}},'node'],
 ['preload hook',{Config:{Env:['NODE_OPTIONS=--require /bad']}},'node'],
 ['inherited project label',{Config:{Env:[],Labels:{'com.docker.compose.project':'retained'}}},'edge'],
])test(`image compatibility rejects ${name}`,()=>assert.throws(()=>probe.validateRuntimeDefaults(image,role),{code:'IMAGE_INCOMPATIBLE'}));
test('candidate inspection cannot be used as an approved preflight or fixture execution permission',async()=>{
 const f=attestation();const r=await runCandidateInspection({...f.request,imageApproval:pack.CANDIDATE},f.observer);
 assert.equal(r.scope,'FIXTURE_CANDIDATE');await assert.rejects(runPreflight({...f.request,imageApproval:pack.CANDIDATE},f.observer),{code:'UNSAFE_PATH'});
});
test('CLI refuses implicit or unauthorized provisioning and sanitizes path/error details',async()=>{
 const rev=model().revision;
 for(const args of [[],['install'],['probe','--pid','1'],['export','--source-revision',rev,'--output','bad','--authorize-export','wrong']]){
  const r=await cli.main(args);assert.equal(r.status,'BLOCKED');assert.equal(r.executionEnabled,false);assert(!JSON.stringify(r).includes('Error:'));
 }
 const report=await cli.main(['install','--source-revision',rev,'--expect-package',hash('p'),'--expect-host',hash('h'),'--expect-policy',hash('policy'),'--authorize-install',hash('other')]);
 assert.equal(report.code,'PREPARATION_APPROVAL');assert(report.scenarios.every(s=>s.verification==='NOT VERIFIED'));
});
test('generated HTTP/health programs have a real local Node positive and readiness transition (not Docker evidence)',async t=>{
 const m=model(),programs=pack.contents(m.pkg,m.raw),dir=fs.mkdtempSync(path.join(os.tmpdir(),'p2b-program-test-'));
 for(const n of ['server.cjs','healthcheck.cjs'])fs.writeFileSync(path.join(dir,n),programs[n]);
 const control=path.join(dir,'control');fs.mkdirSync(control);const {create}=require(path.join(dir,'server.cjs')),{healthy}=require(path.join(dir,'healthcheck.cjs'));
 const s=create({control});t.after(()=>s.close());await new Promise(r=>s.listen(0,'127.0.0.1',r));
 const port=s.address().port;assert(await healthy(port));assert.equal(await(await fetch(`http://127.0.0.1:${port}/`)).text(),'isolated release fixture');
 fs.writeFileSync(path.join(control,'backend.not-ready'),'');assert.equal(await healthy(port),false);
 // Fresh test files remain in the test TEMP root; no recursive cleanup operation.
});

// Exercise the complete probe controller with protected in-memory files and a
// controlled Engine model. No VM, daemon, subprocess, or real Docker mutation.
function controller({profileId=require('../release-compose-compatibility.cjs').BASELINE,exitCode=0,oom=false,stateError='',missingError=false,startError=false,badOutput=false,drift=false}={}){
 const m=model(),scratch='/home/tester/hoi4-release-scratch';m.dirs.add(scratch);
 install(m);
 const host=attestation(profileId).host;host.linux.scratchRoot=scratch;
 const approval=pack.candidate(m.pkg,m.raw),calls=[],plans={},created={},started=new Set();
 const retained={Id:hash('unrelated retained container'),Names:['/unrelated'],Labels:{},State:'running',Status:'Up 1 minute'};
 const oldBytes=Buffer.from('retained forensic evidence');m.files.set(scratch+'/unrelated-evidence.json',oldBytes);
 const edge={apps:{http:{servers:{one:{listen:[':8080'],routes:[{handle:[{handler:'reverse_proxy',upstreams:[{dial:'backend-proxy:3001'}]},{handler:'reverse_proxy',upstreams:[{dial:'frontend:80'}]}]}]}}}}};
 const actual=role=>({Id:created[role],Name:'/'+plans[role].name,Image:plans[role].body.Image,Config:structuredClone(plans[role].body),
  HostConfig:structuredClone(plans[role].body.HostConfig),Mounts:[{Type:'bind',Source:pack.FIXTURES,Destination:'/fixture',RW:false}],
  State:{Status:started.has(role)?'exited':'created',ExitCode:role==='edge'?exitCode:0,OOMKilled:role==='edge'&&oom,Error:role==='edge'?stateError:''}});
 const io=async(_endpoint,method,route,body)=>{
  calls.push({method,route,body});
  if(route.includes('/create?')){const role=body.Labels['io.hoi4.acceptance.role'];plans[role]={name:route.split('name=')[1],body:structuredClone(body)};
   created[role]=hash('new controller '+role);return Buffer.from(JSON.stringify({Id:created[role],Warnings:[]}));}
  const role=Object.keys(created).find(r=>route.includes(created[r]));assert(role);
  if(route.endsWith('/start')){started.add(role);if(role==='edge'&&startError)throw probe.engineFailure(method,route,500,Buffer.from('SECRET daemon: exec /usr/bin/caddy: operation not permitted'));return Buffer.alloc(0);}
  if(route.endsWith('/json')){const value=actual(role);if(role==='edge'&&missingError)delete value.State.Error;return Buffer.from(JSON.stringify(value));}
  return role==='edge'&&(exitCode!==0||oom||startError)?Buffer.alloc(0):frame(role==='edge'?(badOutput?'SECRET invalid output':JSON.stringify(edge)):goodNode);
 };
 let observations=0;
 const snapshot=async()=>({containers:[{...retained,Status:++observations>1?'Up 2 minutes':'Up 1 minute',...(drift&&observations>1?{Image:'unexpected'}:{})}],networks:[],volumes:{Volumes:[]}});
 const request={host,approval,daemonId:host.docker.daemonId,packageFingerprint:hash(m.raw),sourceRevision:m.revision,
  expectPolicy:hash(host),compatibilityProfile:profileId,authorizeProbes:hash(approval),assertTarget:async()=>{},snapshot,io,
  storage:{...m.options,platform:'linux'}};
 const evidence=()=>[...m.files].filter(([p])=>p.startsWith(scratch+'/p2b-images-'));
 return {m,scratch,calls,retained,oldBytes,request,evidence,created,plans};
}
test('edge executes a byte-only copy on a bounded private nosuid tmpfs without adding privileges',()=>{
 const p=probeModel(),plan=p.plans.edge;
 assert.deepEqual(plan.body.Entrypoint,['/bin/sh']);assert.deepEqual(plan.body.Cmd.slice(0,2),['-eu','-c']);
 assert(plan.body.Cmd[2].includes('cat /usr/bin/caddy > /probe-bin/caddy'));
 assert(plan.body.Cmd[2].includes('exec /probe-bin/caddy adapt --config /fixture/Caddyfile --adapter caddyfile'));
 assert.equal(plan.body.User,'1000:1000');assert.equal(plan.body.HostConfig.NetworkMode,'none');
 assert.deepEqual(plan.body.HostConfig.CapDrop,['ALL']);assert(!plan.body.HostConfig.CapAdd);
 assert.deepEqual(plan.body.HostConfig.SecurityOpt,['no-new-privileges=true']);assert.equal(plan.body.HostConfig.ReadonlyRootfs,true);
 assert.equal(plan.body.HostConfig.Tmpfs['/probe-bin'],'rw,exec,nosuid,nodev,size=64m,mode=0700,uid=1000,gid=1000');
 assert(plan.body.HostConfig.Tmpfs['/tmp'].includes('noexec'));assert.deepEqual(plan.body.HostConfig.Binds,[pack.FIXTURES+':/fixture:ro']);
 const changed=p.actual('edge',hash('owned'));changed.HostConfig.CapAdd=['NET_BIND_SERVICE'];
 assert.throws(()=>probe.verifyContainer(changed,plan,changed.Id),{code:'PROBE_BLOCKED'});
});

test('two independently valid packages cannot cross-bind a candidate before any probe write or mutation',async()=>{
 const c=controller(),other=structuredClone(c.m.pkg);
 other.images.candidate.id=id('independently reviewed second candidate');
 const raw=pack.pretty(other);pack.validatePackage(other,c.m.revision);
 const candidate=pack.candidate(other,raw);assert.notEqual(hash(candidate),hash(c.request.approval));
 c.request.packageFingerprint=hash(raw);
 const writes=c.m.writes(),before=hash([...c.m.files]);
 await assert.rejects(probe.runProbes(c.request),{code:'SOURCE_PROVENANCE'});
 assert.equal(c.m.writes(),writes);assert.equal(hash([...c.m.files]),before);assert.equal(c.calls.length,0);
 assert(!c.m.files.has(c.scratch+'/.p2b-image-probe.reservation.json'));
 assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
});
for(const key of ['sourceRevision','expectPolicy','compatibilityProfile'])test(`probe rejects mismatched ${key} before any write or Docker call`,async()=>{
 const c=controller(),writes=c.m.writes(),before=hash([...c.m.files]);c.request[key]=key==='sourceRevision'?'a'.repeat(40):hash('wrong binding');
 await assert.rejects(probe.runProbes(c.request));assert.equal(c.m.writes(),writes);assert.equal(hash([...c.m.files]),before);assert.equal(c.calls.length,0);
});
test('full controller records exit 255 with empty logs before blocking, preserving all retained state',async()=>{
 const c=controller({exitCode:255,stateError:'SECRET runtime exec /usr/bin/caddy: operation not permitted'});
 let failure;try{await probe.runProbes(c.request);}catch(e){failure=e;}
 assert.equal(failure.code,'IMAGE_INCOMPATIBLE');
 assert.deepEqual(failure.probeDiagnostic,{role:'edge',phase:'OUTPUT',status:'exited',exitCode:255,oomKilled:false,stateErrorClass:'PERMISSION_DENIED',
  logsAvailable:true,logBytes:0,logSha256:hash(Buffer.alloc(0)),stdoutBytes:0,stderrBytes:0,evidenceRecorded:true,transport:null});
 const saved=JSON.parse(c.evidence().find(([p])=>p.endsWith('/edge.failure.json'))[1]);
 assert(saved.stateError.includes('SECRET'));assert.equal(saved.logFramesBase64,'');
 assert(c.evidence().some(([p])=>p.endsWith('/baseline.verified.json')));assert(c.evidence().some(([p])=>p.endsWith('/candidate.verified.json')));
 assert(!c.evidence().some(([p])=>p.endsWith('/edge.verified.json')));assert(!c.m.files.has(pack.COMPATIBILITY));
 assert(c.calls.some(r=>r.route.includes(c.created.edge)&&r.route.includes('/logs?')));
 assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
 assert(c.m.files.has(c.scratch+'/.p2b-image-probe.reservation.json'));
 const {failure:reportFailure,humanSummary}=require('./report.cjs'),report=reportFailure(failure,'FIXTURE_PREPARATION');
 assert(!JSON.stringify(report).includes('SECRET'));assert(!humanSummary(report).includes('/usr/bin/caddy'));
 assert(humanSummary(report).includes('exit=255'));assert(humanSummary(report).includes('logs=0 bytes'));
 const count=c.calls.length;await assert.rejects(probe.runProbes(c.request),{code:'PROBE_BLOCKED'});assert.equal(c.calls.length,count);
});
test('Docker start errors preserve private daemon response plus sanitized HTTP/state diagnostics',async()=>{
 const c=controller({exitCode:255,startError:true,stateError:'SECRET operation not permitted'});
 let failure;try{await probe.runProbes(c.request);}catch(e){failure=e;}
 assert.equal(failure.code,'PROBE_ENGINE_ERROR');assert.equal(failure.probeDiagnostic.phase,'START');
 assert.equal(failure.probeDiagnostic.transport.operation,'START');assert.equal(failure.probeDiagnostic.transport.httpStatus,500);
 assert.equal(failure.probeDiagnostic.transport.errorClass,'PERMISSION_DENIED');
 const saved=JSON.parse(c.evidence().find(([p])=>p.endsWith('/edge.failure.json'))[1]);
 assert(Buffer.from(saved.engineBodyBase64,'base64').toString().includes('SECRET daemon'));
 const {failure:reportFailure,humanSummary}=require('./report.cjs'),report=reportFailure(failure,'FIXTURE_PREPARATION');
 assert(!JSON.stringify(report).includes('SECRET'));assert(!humanSummary(report).includes('SECRET'));
 assert(humanSummary(report).includes('HTTP=500'));assert(!c.m.files.has(pack.COMPATIBILITY));
});
for(const [name,change] of [['OOM',{oom:true}],['nonempty State.Error',{stateError:'unexpected runtime failure'}],['missing State.Error',{missingError:true}],['malformed adapt JSON',{badOutput:true}],['inventory drift',{drift:true}]])test(`complete controller remains fail-closed on ${name}`,async()=>{
 const c=controller(change);await assert.rejects(probe.runProbes(c.request));assert(!c.m.files.has(pack.COMPATIBILITY));
 assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
 assert(c.calls.filter(r=>r.method==='POST').every(r=>!r.route.includes(c.retained.Id)&&!/(stop|kill|remove|prune|exec|networks|volumes|images)/.test(r.route)));
});
test('fresh complete controller run produces a receipt only after all three verified terminal outcomes',async()=>{
 const c=controller();const result=await probe.runProbes(c.request);
 const receipt=JSON.parse(c.m.files.get(pack.COMPATIBILITY));assert.equal(result.compatibilityFingerprint,hash(receipt));
 assert.deepEqual(Object.keys(receipt.records),['baseline','candidate','edge']);
 assert.equal(c.calls.filter(r=>r.method==='POST').length,6);assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
});
test('missing operator authorization and preexisting forensic attempts cause zero Docker operations',async()=>{
 for(const retained of ['reservation','directory','compatibility','unauthorized']){
  const c=controller();
  if(retained==='reservation')c.m.files.set(c.scratch+'/.p2b-image-probe.reservation.json',Buffer.from('retained'));
  if(retained==='directory')c.m.dirs.add(c.scratch+'/p2b-images-'+'b'.repeat(32));
  if(retained==='compatibility')c.m.files.set(pack.COMPATIBILITY,Buffer.from('retained'));
  if(retained==='unauthorized')c.request.authorizeProbes=hash('not approved');
  const before=hash([...c.m.files]);await assert.rejects(probe.runProbes(c.request));
  assert.equal(c.calls.length,0);assert.equal(hash([...c.m.files]),before);
 }
});
test('public diagnostic projection rejects injected text, arbitrary fields, and malformed numeric values',()=>{
 const {failure:reportFailure,humanSummary}=require('./report.cjs'),{SafetyError}=require('./safety.cjs');
 const valid={role:'edge',phase:'START',status:'exited',exitCode:255,oomKilled:false,stateErrorClass:'NONE',logsAvailable:true,
  logBytes:0,logSha256:hash(''),stdoutBytes:0,stderrBytes:0,evidenceRecorded:true,transport:null};
 for(const injected of [{...valid,role:'SECRET'},{...valid,message:'SECRET'},{...valid,exitCode:'SECRET'},
  {...valid,logBytes:Infinity},{...valid,transport:{operation:'START',httpStatus:'SECRET',errorClass:'NONE',bodySha256:hash('')}}]){
  const error=new SafetyError('PROBE_BLOCKED');error.probeDiagnostic=injected;
  const report=reportFailure(error);assert(!report.probeDiagnostic);assert(!humanSummary(report).includes('SECRET'));
 }
});
test('failed private diagnostic write stays blocked with unavailable evidence and retained reservation',async()=>{
 const c=controller({exitCode:255}),write=c.m.io.writeFileSync;
 c.m.io.writeFileSync=(fd,value)=>{if(Buffer.from(value).toString().includes('"diagnostic"'))throw Error('SECRET disk failure');return write(fd,value);};
 let failure;try{await probe.runProbes(c.request);}catch(e){failure=e;}
 assert.equal(failure.code,'IMAGE_INCOMPATIBLE');assert.equal(failure.probeDiagnostic.evidenceRecorded,false);
 assert(c.m.files.has(c.scratch+'/.p2b-image-probe.reservation.json'));assert(!c.m.files.has(pack.COMPATIBILITY));
});
test('concurrent probe invocations cannot allocate a second attempt or create six containers',async()=>{
 const c=controller();const results=await Promise.allSettled([probe.runProbes(c.request),probe.runProbes(c.request)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
 assert.equal(c.calls.filter(r=>r.route.includes('/create?')).length,3);
});

// New profile receipts never authorize reusing or rewriting old attempts.
test('recovery controller uses only API 1.52 and binds receipts to profile policy daemon and package',async()=>{
 const compat=require('../release-compose-compatibility.cjs'),c=controller({profileId:compat.RECOVERY});
 await probe.runProbes(c.request);
 assert(c.calls.every(x=>x.route.startsWith('/v1.52/')));
 assert.equal(c.calls.filter(x=>x.method==='POST').length,6);
 const receipt=JSON.parse(c.m.files.get(pack.COMPATIBILITY));
 assert.equal(receipt.compatibilityProfile,compat.RECOVERY);assert.equal(receipt.hostPolicyFingerprint,hash(c.request.host));
 const args={daemonId:c.request.daemonId,io:c.request.io,read:()=>Buffer.from(JSON.stringify(receipt))};
 await probe.verifyCompatibility(c.request.host,c.request.approval,args);
 for(const key of ['compatibilityProfile','profileFingerprint','hostPolicyFingerprint','daemonId','socketFingerprint']){
  const old=receipt[key];receipt[key]='stale';const calls=c.calls.length;
  await assert.rejects(probe.verifyCompatibility(c.request.host,c.request.approval,args));
  assert.equal(c.calls.length,calls);receipt[key]=old;
 }
 receipt.schemaVersion=1;await assert.rejects(probe.verifyCompatibility(c.request.host,c.request.approval,args));
 assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
});
test('interrupted recovery probe retains private intent reservation and foreign evidence without cleanup',async()=>{
 const compat=require('../release-compose-compatibility.cjs'),c=controller({profileId:compat.RECOVERY}),original=c.request.io;
 c.request.io=async(...args)=>{if(args[2].endsWith('/start'))throw Error('interrupted SECRET');return original(...args);};
 await assert.rejects(probe.runProbes(c.request));assert(!c.m.files.has(pack.COMPATIBILITY));
 assert(c.m.files.has(c.scratch+'/.p2b-image-probe.reservation.json'));
 assert(c.evidence().some(([p])=>p.endsWith('/baseline.failure.json')));
 assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
 assert(!c.calls.some(x=>/(stop|remove|prune|kill)/.test(x.route)));
});

test('probe comparison permits only exact owned addressless endpoints on the none/null network',async()=>{
 const c=controller(),foreign=hash('foreign endpoint'),entry={Name:'foreign',EndpointID:hash('foreign endpoint id'),IPv4Address:'',IPv6Address:'',MacAddress:''};
 let reads=0;c.request.snapshot=async()=>({containers:[c.retained],volumes:{Volumes:[]},networks:[{Id:hash('none network'),Name:'none',Driver:'null',
  Containers:{[foreign]:entry,...(++reads===1?{}:Object.fromEntries(Object.entries(c.created).map(([role,id])=>[id,{Name:c.plans[role].name,EndpointID:hash('endpoint '+role),IPv4Address:'',IPv6Address:'',MacAddress:''}])))} }]});
 await probe.runProbes(c.request);assert(c.m.files.has(pack.COMPATIBILITY));assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
});
for(const kind of ['foreign drift','owned bridge attachment','owned wrong name on none'])test(`probe network observation blocks ${kind}`,async()=>{
 const c=controller();let reads=0;c.request.snapshot=async()=>({containers:[c.retained],volumes:{Volumes:[]},networks:[{Id:hash('network'),Name:kind.endsWith('none')?'none':'bridge',Driver:kind.endsWith('none')?'null':'bridge',
  Containers:++reads===1?{}:{[kind==='foreign drift'?hash('foreign'):Object.values(c.created)[0]]:{Name:'unexpected',EndpointID:hash('endpoint'),IPv4Address:kind.endsWith('none')?'':'172.17.0.2/16',IPv6Address:'',MacAddress:kind.endsWith('none')?'':'02:42:ac:11:00:02'}}}]});
 await assert.rejects(probe.runProbes(c.request),{code:'ISOLATION_CHANGED'});assert(!c.m.files.has(pack.COMPATIBILITY));
 assert(c.m.files.get(c.scratch+'/unrelated-evidence.json').equals(c.oldBytes));
});
