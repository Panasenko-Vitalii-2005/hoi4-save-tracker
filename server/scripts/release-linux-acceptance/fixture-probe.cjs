'use strict';
const fs=require('node:fs'),http=require('node:http'),crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {check,exact,hash,sha,imageId,SafetyError}=require('./safety.cjs');
const {readProtected,inspectPath}=require('./fixtures.cjs');
const {approvedEndpoint}=require('./docker-gate.cjs');
const compat=require('../release-compose-compatibility.cjs');
const baseline=compat.profile(compat.BASELINE);
const {detailedNetwork}=require('./network.cjs');
const {FIXTURES,COMPATIBILITY,pretty,writeExclusive,verifyCandidateBinding}=require('./fixture-package.cjs');

// The official image binary carries cap_net_bind_service=ep. Executing that
// inode with an empty capability bounding set can fail before Caddy starts.
// Copy bytes (not xattrs) into a private nosuid tmpfs; never change the image,
// grant capabilities, run as root, or write the approved fixture bind mount.
const EDGE_COMMAND='umask 077; /bin/busybox cat /usr/bin/caddy > /probe-bin/caddy; /bin/busybox chmod 0500 /probe-bin/caddy; exec /probe-bin/caddy adapt --config /fixture/Caddyfile --adapter caddyfile';
const PHASES=['CREATE','START','WAIT','OUTPUT','ISOLATION'];
const ERROR_CLASSES=['NONE','UNAVAILABLE','PERMISSION_DENIED','NOT_FOUND','RESOURCE_LIMIT','OTHER'];
function errorClass(text){
 if(!text)return 'NONE';
 if(/permission denied|operation not permitted|EACCES|EPERM/i.test(text))return 'PERMISSION_DENIED';
 if(/not found|no such file|ENOENT/i.test(text))return 'NOT_FOUND';
 if(/out of memory|cannot allocate|resource temporarily unavailable|pids limit/i.test(text))return 'RESOURCE_LIMIT';
 return 'OTHER';
}
function engineFailure(method,route,status,bytes){
 const error=new SafetyError('PROBE_ENGINE_ERROR');
 error.probeTransport={operation:route.includes('/create?')?'CREATE':route.endsWith('/start')?'START':route.endsWith('/json')?'INSPECT':'LOGS',
  httpStatus:Number.isInteger(status)&&status>=100&&status<=599?status:0,errorClass:errorClass(bytes.toString('utf8')),bodySha256:hash(bytes)};
 error.privateEngineBody=bytes.subarray(0,65536);return error;
}
// Reproject every public field. Raw daemon errors, paths, Env and logs stay in
// exclusive private evidence files, never in stdout/stderr or error.message.
function publicDiagnostic(value){
 exact(value,['role','phase','status','exitCode','oomKilled','stateErrorClass','logsAvailable','logBytes','logSha256','stdoutBytes','stderrBytes','evidenceRecorded','transport'],'PROBE_BLOCKED');
 check(['baseline','candidate','edge'].includes(value.role)&&PHASES.includes(value.phase)&&
  ['created','running','paused','restarting','removing','exited','dead','UNAVAILABLE'].includes(value.status)&&
  (value.exitCode===null||Number.isInteger(value.exitCode)&&value.exitCode>=-2147483648&&value.exitCode<=2147483647)&&
  (value.oomKilled===null||typeof value.oomKilled==='boolean')&&ERROR_CLASSES.includes(value.stateErrorClass)&&
  typeof value.logsAvailable==='boolean'&&typeof value.evidenceRecorded==='boolean'&&
  (value.logSha256===null||sha(value.logSha256))&&
  ['logBytes','stdoutBytes','stderrBytes'].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=1024*1024),'PROBE_BLOCKED');
 let transport=null;
 if(value.transport){const t=value.transport;exact(t,['operation','httpStatus','errorClass','bodySha256'],'PROBE_BLOCKED');
  check(['CREATE','START','INSPECT','LOGS'].includes(t.operation)&&Number.isInteger(t.httpStatus)&&t.httpStatus>=0&&t.httpStatus<=599&&ERROR_CLASSES.includes(t.errorClass)&&sha(t.bodySha256),'PROBE_BLOCKED');transport={...t};}
 return {...value,transport};
}
function diagnostic(role,phase,actual,bytes,transport=null){
 const state=actual?.State;let decoded;
 if(Buffer.isBuffer(bytes))try{decoded=logs(bytes);}catch{ /* keep malformed frames privately */ }
 return publicDiagnostic({role,phase,status:['created','running','paused','restarting','removing','exited','dead'].includes(state?.Status)?state.Status:'UNAVAILABLE',
  exitCode:Number.isInteger(state?.ExitCode)?state.ExitCode:null,oomKilled:typeof state?.OOMKilled==='boolean'?state.OOMKilled:null,
  stateErrorClass:typeof state?.Error==='string'?errorClass(state.Error):'UNAVAILABLE',logsAvailable:!!decoded,
  logBytes:bytes?.length||0,logSha256:Buffer.isBuffer(bytes)?hash(bytes):null,
  stdoutBytes:decoded?Buffer.byteLength(decoded.stdout):0,stderrBytes:decoded?Buffer.byteLength(decoded.stderr):0,evidenceRecorded:false,transport});
}
function terminalSuccess(actual){
 return actual?.State?.Status==='exited'&&actual.State.ExitCode===0&&actual.State.OOMKilled===false&&actual.State.Error==='';
}
function validateRuntimeDefaults(image,role){
 const c=image?.Config;check(c&&Array.isArray(c.Env),'IMAGE_INCOMPATIBLE');
 check(c.Env.every(v=>typeof v==='string'&&v.includes('=')&&!/^(NODE_OPTIONS|NODE_PATH|LD_PRELOAD|LD_LIBRARY_PATH|DOCKER_|COMPOSE_)/.test(v))&&
  (!c.OnBuild||Array.isArray(c.OnBuild)&&c.OnBuild.length===0),'IMAGE_INCOMPATIBLE');
 const volumes=Object.keys(c.Volumes||{});
 check(volumes.every(v=>role==='edge'&&['/data','/config'].includes(v))&&
  Object.keys(c.Labels||{}).every(k=>!k.startsWith('com.docker.compose.')&&!k.startsWith('io.hoi4.acceptance.')),'IMAGE_INCOMPATIBLE');
}
function request(endpoint,method,route,body,profile=baseline){
  compat.validated(profile);const prefix=`/v${profile.directApi}`;
  check(typeof route==='string'&&route.startsWith(prefix+'/'),'PROBE_BLOCKED');
  const relative=route.slice(prefix.length);
 const socketPath=approvedEndpoint(endpoint),raw=body===undefined?undefined:JSON.stringify(body);
 check(typeof route==='string'&&!/[\0\r\n]/.test(route)&&
  (method==='GET'&&/^\/containers\/[a-f0-9]{64}\/(json|logs\?stdout=1&stderr=1&timestamps=0)$/.test(relative)||
   method==='POST'&&(/^\/containers\/create\?name=hoi4-p2b-probe-[a-f0-9]{32}-(baseline|candidate|edge)$/.test(relative)||
    /^\/containers\/[a-f0-9]{64}\/start$/.test(relative)))&&
  (!raw||Buffer.byteLength(raw)<=65536),'PROBE_BLOCKED');
 return new Promise((resolve,reject)=>{
  const fail=()=>reject(new SafetyError('PROBE_BLOCKED'));
  const r=http.request({socketPath,path:route,method,agent:false,headers:raw?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(raw)}:{}},res=>{
   let size=0;const chunks=[];res.on('data',b=>{size+=b.length;if(size>1024*1024){r.destroy();fail();}else chunks.push(b);});
   res.on('error',fail);res.on('aborted',fail);res.on('end',()=>{
    const bytes=Buffer.concat(chunks);
    if(![200,201,204].includes(res.statusCode)){reject(engineFailure(method,route,res.statusCode,bytes));return;}resolve(bytes);
   });
  });
  const timer=setTimeout(()=>{r.destroy();fail();},10000);r.on('close',()=>clearTimeout(timer));r.on('error',fail);r.end(raw);
 });
}
function json(bytes){try{return JSON.parse(bytes.toString('utf8'));}catch{throw new SafetyError('PROBE_BLOCKED');}}
function spec(role,images,runId,pkgHash,candidateHash,uid,profile=baseline){
 compat.validated(profile);
 check(['baseline','candidate','edge'].includes(role)&&imageId(images[role]?.id)&&typeof runId==='string'&&runId.length===32&&/^[a-f0-9]{32}$/.test(runId)&&sha(pkgHash)&&sha(candidateHash)&&Number.isSafeInteger(uid)&&uid>0,'PROBE_BLOCKED');
 const name=`hoi4-p2b-probe-${runId}-${role}`,tmp=`rw,noexec,nosuid,nodev,size=4m,uid=${uid},gid=${uid}`;
 return {name,body:{Image:images[role].id,User:`${uid}:${uid}`,WorkingDir:'/fixture',Entrypoint:[role==='edge'?'/bin/sh':'node'],
  Cmd:role==='edge'?['-eu','-c',EDGE_COMMAND]:['/fixture/compatibility.cjs'],
  Healthcheck:{Test:['NONE']},Tty:false,OpenStdin:false,AttachStdout:true,AttachStderr:true,
  Labels:{'io.hoi4.acceptance.profile':profile.id,'io.hoi4.acceptance.probe':runId,'io.hoi4.acceptance.role':role,'io.hoi4.acceptance.package':pkgHash,'io.hoi4.acceptance.candidate':candidateHash},
  HostConfig:{NetworkMode:'none',ReadonlyRootfs:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges=true'],
   Binds:[`${FIXTURES}:/fixture:ro`],Tmpfs:{'/tmp':tmp,...(role==='edge'?{'/data':tmp,'/config':tmp,
    '/probe-bin':`rw,exec,nosuid,nodev,size=64m,mode=0700,uid=${uid},gid=${uid}`}:{})},
   Memory:256*1024*1024,MemorySwap:256*1024*1024,NanoCpus:500000000,PidsLimit:32,
   RestartPolicy:{Name:'no'},LogConfig:{Type:'json-file',Config:{'max-size':'64k','max-file':'1'}}}}};
}
function verifyContainer(actual,plan,id){
 check(actual?.Id===id&&actual.Image===plan.body.Image&&actual.Name==='/'+plan.name&&
  actual.Config?.Image===plan.body.Image&&actual.Config.User===plan.body.User&&
  hash(actual.Config.Entrypoint)===hash(plan.body.Entrypoint)&&hash(actual.Config.Cmd)===hash(plan.body.Cmd)&&
  Object.entries(plan.body.Labels).every(([k,v])=>actual.Config.Labels?.[k]===v),'PROBE_BLOCKED');
 const a=actual.HostConfig,b=plan.body.HostConfig;
 check(a&&['NetworkMode','ReadonlyRootfs','Memory','MemorySwap','NanoCpus','PidsLimit'].every(k=>a[k]===b[k])&&
  hash(a.CapDrop)===hash(b.CapDrop)&&hash(a.SecurityOpt)===hash(b.SecurityOpt)&&hash(a.Binds)===hash(b.Binds)&&
  hash(a.Tmpfs)===hash(b.Tmpfs)&&a.RestartPolicy?.Name==='no'&&a.LogConfig?.Type==='json-file'&&
  hash(a.LogConfig.Config)===hash(b.LogConfig.Config)&&!a.Privileged&&(!a.CapAdd||Array.isArray(a.CapAdd)&&a.CapAdd.length===0)&&(!a.PortBindings||Object.keys(a.PortBindings).length===0)&&
  Array.isArray(actual.Mounts)&&actual.Mounts.every(m=>m.Type==='tmpfs'||m.Type==='bind'&&m.Source===FIXTURES&&m.Destination==='/fixture'&&m.RW===false),'PROBE_BLOCKED');
}
function logs(bytes){
 let at=0,stdout='',stderr='';
 while(at<bytes.length){check(at+8<=bytes.length&&[1,2].includes(bytes[at])&&bytes[at+1]===0&&bytes[at+2]===0&&bytes[at+3]===0,'PROBE_BLOCKED');
  const size=bytes.readUInt32BE(at+4);check(at+8+size<=bytes.length,'PROBE_BLOCKED');
  const value=bytes.subarray(at+8,at+8+size).toString('utf8');if(bytes[at]===1)stdout+=value;else stderr+=value;at+=8+size;
 }return {stdout,stderr};
}
function verifyOutput(role,bytes){
 const output=logs(bytes);check(output.stderr==='','IMAGE_INCOMPATIBLE');const value=json(Buffer.from(output.stdout));
 if(role==='edge'){
  const servers=Object.values(value.apps?.http?.servers||{});check(servers.length===1&&servers[0].listen?.includes(':8080')&&Array.isArray(servers[0].routes),'IMAGE_INCOMPATIBLE');
  const todo=[...servers[0].routes],dials=[];let count=0;
  while(todo.length){const v=todo.pop();check(++count<=2048,'IMAGE_INCOMPATIBLE');if(!v||typeof v!=='object')continue;
   if(v.handler==='reverse_proxy'){check(Array.isArray(v.upstreams),'IMAGE_INCOMPATIBLE');dials.push(...v.upstreams.map(u=>u.dial));}
   todo.push(...Object.values(v).filter(x=>x&&typeof x==='object'));
  }check(hash(dials.sort())===hash(['backend-proxy:3001','frontend:80']),'IMAGE_INCOMPATIBLE');
 }else{exact(value,['schemaVersion','nodeMajor','http','health','readiness'],'IMAGE_INCOMPATIBLE');
  check(value.schemaVersion===1&&value.nodeMajor===22&&value.http===true&&value.health===true&&value.readiness===true,'IMAGE_INCOMPATIBLE');}
 return hash(bytes);
}
// Mutation authority is a closure over names and newly returned IDs. No generic
// Docker mutation/cleanup API or caller-supplied container-ID admission exists.
function ownedProbe({endpoint,plans,initialIds,io=request,profile=baseline}){
 compat.validated(profile);const send=(method,path,body)=>io(endpoint,method,compat.route(profile,path),body,profile);
 exact(plans,['baseline','candidate','edge'],'PROBE_BLOCKED');
 for(const [role,plan] of Object.entries(plans)){
  const label=plan.body?.Labels,uid=Number(plan.body?.User?.split(':')[0]);
  const images=Object.fromEntries(Object.entries(plans).map(([r,p])=>[r,{id:p.body?.Image}]));
  check(label&&hash(plan)===hash(spec(role,images,label['io.hoi4.acceptance.probe'],label['io.hoi4.acceptance.package'],label['io.hoi4.acceptance.candidate'],uid,profile)),'PROBE_BLOCKED');
 }
 check(Array.isArray(initialIds)&&initialIds.every(sha),'PROBE_BLOCKED');
 const ids=new Map(),started=new Set(),before=new Set(initialIds);
 return Object.freeze({
  async create(role){check(Object.hasOwn(plans,role)&&!ids.has(role),'PROBE_BLOCKED');
   const plan=plans[role],created=json(await send('POST',`/containers/create?name=${plan.name}`,plan.body));
   check(sha(created.Id)&&!before.has(created.Id)&&![...ids.values()].includes(created.Id)&&
    (created.Warnings==null||Array.isArray(created.Warnings)&&created.Warnings.length===0),'PROBE_BLOCKED');ids.set(role,created.Id);return created.Id;},
  async inspect(role){check(ids.has(role),'PROBE_BLOCKED');const id=ids.get(role),actual=json(await send('GET',`/containers/${id}/json`));verifyContainer(actual,plans[role],id);return actual;},
  async start(role){check(ids.has(role)&&!started.has(role),'PROBE_BLOCKED');await this.inspect(role);started.add(role);await send('POST',`/containers/${ids.get(role)}/start`);},
  async output(role){check(ids.has(role),'PROBE_BLOCKED');return send('GET',`/containers/${ids.get(role)}/logs?stdout=1&stderr=1&timestamps=0`);},
 });
}
function binding(host,daemonId){
 const p=compat.forDocker(host.docker);check(typeof daemonId==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9:-]{5,127}$/.test(daemonId),'PROBE_BLOCKED');
 check(host.docker.daemonId===undefined||host.docker.daemonId===daemonId,'PROBE_BLOCKED');
 return {compatibilityProfile:p.id,profileFingerprint:compat.ledger()[p.id],hostPolicyFingerprint:hash(host),daemonId,socketFingerprint:hash(host.docker.socket)};
}
async function verifyCompatibility(host,approval,{io=request,read=readProtected,daemonId}={}){
 const profile=compat.forDocker(host.docker),bound=binding(host,daemonId);
 const receipt=json(read(COMPATIBILITY));
 exact(receipt,['schemaVersion','candidateFingerprint','packageFingerprint','runId','records',...Object.keys(bound)],'PROBE_BLOCKED');
 check(receipt.schemaVersion===2&&Object.entries(bound).every(([k,v])=>receipt[k]===v)&&receipt.candidateFingerprint===hash(approval)&&sha(receipt.packageFingerprint)&&
  receipt.packageFingerprint===approval.artifactFiles.find(f=>f.path===`${FIXTURES}/provenance.json`)?.sha256&&
  typeof receipt.runId==='string'&&/^[a-f0-9]{32}$/.test(receipt.runId)&&receipt.runId.length===32,'PROBE_BLOCKED');
 exact(receipt.records,['baseline','candidate','edge'],'PROBE_BLOCKED');
 const used=new Set();
 for(const role of ['baseline','candidate','edge']){const record=receipt.records[role];exact(record,['id','outputSha256'],'PROBE_BLOCKED');check(sha(record.id)&&sha(record.outputSha256)&&!used.has(record.id),'PROBE_BLOCKED');used.add(record.id);
  const plan=spec(role,approval.images,receipt.runId,receipt.packageFingerprint,receipt.candidateFingerprint,host.identity.uid,profile);
  const actual=json(await io(host.docker.endpoint,'GET',compat.route(profile,`/containers/${record.id}/json`),undefined,profile));verifyContainer(actual,plan,record.id);
  check(terminalSuccess(actual),'PROBE_BLOCKED');
  const bytes=await io(host.docker.endpoint,'GET',compat.route(profile,`/containers/${record.id}/logs?stdout=1&stderr=1&timestamps=0`),undefined,profile);
  check(verifyOutput(role,bytes)===record.outputSha256,'PROBE_BLOCKED');
 }return {compatibilityFingerprint:hash(receipt)};
}
async function runProbes({host,approval,packageFingerprint,sourceRevision,expectPolicy,compatibilityProfile,authorizeProbes,assertTarget,snapshot,daemonId,io=request,scratch=host.linux.scratchRoot,storage={}}){
 const profile=compat.forDocker(host.docker),bound=binding(host,daemonId);
 const {io:files=fs,...protection}=storage,options={io:files,...protection};
 const write=(file,value)=>writeExclusive(file,pretty(value),options);
 check(authorizeProbes===hash(approval),'PREPARATION_APPROVAL');check(sha(packageFingerprint),'SOURCE_PROVENANCE');
 check(sha(expectPolicy)&&expectPolicy===bound.hostPolicyFingerprint&&compatibilityProfile===profile.id,'SOURCE_PROVENANCE');
 verifyCandidateBinding(approval,{packageFingerprint,sourceRevision},options);
 inspectPath(scratch,{...options,kind:'directory'});check(!files.existsSync(COMPATIBILITY),'DESTINATION_EXISTS');
 const reservation=`${scratch}/.p2b-image-probe.reservation.json`;check(!files.existsSync(reservation),'PROBE_BLOCKED');
 const entries=files.readdirSync(scratch);check(entries.length<=4096,'PROBE_BLOCKED');
 check(entries.every(n=>!n.startsWith('p2b-images-')),'PROBE_BLOCKED'); // no retry over retained uncertain probes
 const runId=crypto.randomBytes(16).toString('hex'),dir=`${scratch}/p2b-images-${runId}`;
 const plans=Object.fromEntries(['baseline','candidate','edge'].map(role=>[role,spec(role,approval.images,runId,packageFingerprint,hash(approval),host.identity.uid,profile)]));
 await assertTarget();
 // Atomic single-run allocation, preserved forever rather than optimistically
 // released after a timeout/crash. A second concurrent invocation cannot create.
 write(reservation,{...bound,runId,packageFingerprint,candidateFingerprint:hash(approval)});
 const before=await snapshot();
 const validSnapshot=s=>Array.isArray(s.containers)&&Array.isArray(s.networks)&&s.networks.every(n=>!!detailedNetwork(n))&&Array.isArray(s.volumes?.Volumes)&&
  (!s.volumes.Warnings||Array.isArray(s.volumes.Warnings)&&s.volumes.Warnings.length===0);
 check(validSnapshot(before),'INVENTORY_INVALID');
 check(before.containers.every(c=>!Object.values(plans).some(p=>c.Names.some(n=>n.replace(/^\//,'').startsWith(p.name)))),'PROJECT_COLLISION');
 files.mkdirSync(dir,{mode:0o700});write(`${dir}/intent.json`,{...bound,runId,packageFingerprint,candidateFingerprint:hash(approval),plans});
 const gate=ownedProbe({endpoint:host.docker.endpoint,plans,initialIds:before.containers.map(c=>c.Id),io,profile}),records={};
 for(const role of ['baseline','candidate','edge']){
  let phase='CREATE',actual,bytes;
  try{
   await assertTarget();const id=await gate.create(role);write(`${dir}/${role}.created.json`,{id});
   phase='START';await assertTarget();write(`${dir}/${role}.start-intent.json`,{id});await gate.start(role);
   phase='WAIT';const end=performance.now()+15000;
   do{actual=await gate.inspect(role);if(['exited','dead'].includes(actual.State?.Status))break;check(performance.now()<end,'PROBE_BLOCKED');await new Promise(r=>setTimeout(r,50));}while(true);
   phase='OUTPUT';bytes=await gate.output(role); // capture even exit 255 / OOM / empty logs
   const observed=diagnostic(role,phase,actual,bytes);write(`${dir}/${role}.observation.json`,{...observed,evidenceRecorded:true,
    stateError:typeof actual.State?.Error==='string'?actual.State.Error.slice(0,8192):'',logFramesBase64:bytes.toString('base64')});
   check(terminalSuccess(actual),'IMAGE_INCOMPATIBLE');
   records[role]={id,outputSha256:verifyOutput(role,bytes)};write(`${dir}/${role}.verified.json`,records[role]);
  }catch(error){
   // GET only, through the gate's freshly created IDs. Failure to inspect/log
   // never authorizes retry, cleanup, or a compatibility receipt.
   try{actual=await gate.inspect(role);}catch{actual=undefined;}
   if(!bytes)try{bytes=await gate.output(role);}catch{ /* observation incomplete */ }
   const observed=diagnostic(role,phase,actual,bytes,error?.probeTransport||null);
   try{write(`${dir}/${role}.failure.json`,{schemaVersion:1,diagnostic:{...observed,evidenceRecorded:true},
     stateError:typeof actual?.State?.Error==='string'?actual.State.Error.slice(0,8192):'',
     engineBodyBase64:Buffer.isBuffer(error?.privateEngineBody)?error.privateEngineBody.toString('base64'):null,
     logFramesBase64:Buffer.isBuffer(bytes)?bytes.toString('base64'):null});observed.evidenceRecorded=true;}catch{ /* keep reservation; no pass on a write failure */ }
   const safe=error instanceof SafetyError?error:new SafetyError('PROBE_BLOCKED');safe.probeDiagnostic=publicDiagnostic(observed);throw safe;
  }
 }
 await assertTarget();const after=await snapshot(),owned=new Set(Object.values(records).map(r=>r.id));
 check(validSnapshot(after),'INVENTORY_INVALID');
 const stable=s=>({containers:s.containers.filter(c=>!owned.has(c.Id)).map(c=>{
   const copy=structuredClone(c);delete copy.Status;return copy; // human elapsed-time display is not lifecycle identity
  }).sort((a,b)=>a.Id.localeCompare(b.Id)),
  networks:s.networks.map(n=>{const copy=structuredClone(n);
   for(const [id,e] of Object.entries(copy.Containers))if(owned.has(id)){
    const role=Object.keys(records).find(role=>records[role].id===id);
    check(n.Name==='none'&&n.Driver==='null'&&e.Name===plans[role].name&&
      e.IPv4Address===''&&e.IPv6Address===''&&e.MacAddress==='','ISOLATION_CHANGED');
    delete copy.Containers[id]; // Only exact owned no-network endpoints; foreign entries remain.
   }return copy;}).sort((a,b)=>a.Id.localeCompare(b.Id)),
  volumes:s.volumes.Volumes.slice().sort((a,b)=>a.Name.localeCompare(b.Name))});
 check(hash(stable(before))===hash(stable(after)),'ISOLATION_CHANGED');
 const receipt={schemaVersion:2,...bound,candidateFingerprint:hash(approval),packageFingerprint,runId,records};
 write(`${dir}/complete.json`,receipt);write(COMPATIBILITY,receipt);
 return {compatibilityFingerprint:hash(receipt)};
}
module.exports={validateRuntimeDefaults,spec,verifyContainer,logs,verifyOutput,ownedProbe,verifyCompatibility,runProbes,engineFailure,publicDiagnostic,binding};
