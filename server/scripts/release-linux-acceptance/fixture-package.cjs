'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {check,exact,hash,sha,imageId,SafetyError}=require('./safety.cjs');
const {INPUT_ROOT,inspectPath,readProtected,confined}=require('./fixtures.cjs');
const compat=require('../release-compose-compatibility.cjs');
const {programs}=require('./fixture-content.cjs');
const {TRACKED,revision,validateProof,collectProof,toolingLedger}=require('./source-proof.cjs');
const REPO=path.resolve(__dirname,'../../..');
const DESIGN='docs/release-phase-2b-linux-acceptance.md';
const DESIGN_SHA='79599a54b9669b59daf6ffc49936b2df5861229f9a669e0ec5487a83b9542bf9';
const FIXTURES=`${INPUT_ROOT}/fixtures`, CANDIDATE=`${INPUT_ROOT}/images.candidate.json`, COMPATIBILITY=`${INPUT_ROOT}/images.compatibility.json`;
const GENERATORS=Object.freeze(['capabilities.py','capabilities.test.py','compatibility.test.cjs','docker-gate.cjs','fixture-cli.cjs','fixture-content.cjs','fixture-operations.cjs',
  'fixture-package.cjs','fixture-probe.cjs','fixtures.cjs','linux-host.cjs','main.cjs','network.cjs','observe.cjs','ownership.cjs',
  'preflight.cjs','read-command.cjs','report.cjs','safety.cjs','scenarios.cjs','source-proof.cjs',
  'attestation-fixture.cjs','self.test.cjs','attestation.test.cjs','fixture-provision.test.cjs'].sort());
const KNOWN_IMAGES=Object.freeze({baseline:{id:'sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402',configSha256:'2fc8a1337586f82422604820e453fe0d64d0fe0036ee15323eeff143489e2e3a',os:'linux',architecture:'amd64'},
 candidate:{id:'sha256:a21fbf65f44ba8154826c463ca507e419bc2bc9818e23013f25e493ae2af306e',configSha256:'2fc8a1337586f82422604820e453fe0d64d0fe0036ee15323eeff143489e2e3a',os:'linux',architecture:'amd64'},
 edge:{id:'sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d',configSha256:'42c1500e5f4615838632fc5c97c27e4392e3877c163eba9bdd18f30d4c771ade',os:'linux',architecture:'amd64'}});
const pretty=value=>JSON.stringify(value,null,2)+'\n';
function validateImages(images){
 exact(images,['baseline','candidate','edge'],'FIXTURE_IDENTITY');
 for(const v of Object.values(images)){exact(v,['id','configSha256','os','architecture'],'FIXTURE_IDENTITY');
  check(imageId(v.id)&&sha(v.configSha256)&&v.os==='linux'&&v.architecture==='amd64','FIXTURE_IDENTITY');}
 check(images.baseline.id!==images.candidate.id&&images.baseline.configSha256===images.candidate.configSha256,'FIXTURE_IDENTITY');
}
function generationLedger(files){return Object.fromEntries(GENERATORS.map(n=>[n,hash(Buffer.from(files[n],'base64'))]));}
function validatePackage(pkg,expectedRevision){
 exact(pkg,['schemaVersion','compatibilityProfiles','sourceRevision','releaseToolingRevision','artifactGenerationRevision','gitProof','generatorSources','designDocument','images'],'SOURCE_PROVENANCE');
  exact(pkg.compatibilityProfiles,Object.keys(compat.ledger()),'SOURCE_PROVENANCE');
 check(pkg.schemaVersion===2&&hash(pkg.compatibilityProfiles)===hash(compat.ledger())&&revision(expectedRevision)&&pkg.sourceRevision===expectedRevision&&pkg.releaseToolingRevision===expectedRevision,'SOURCE_PROVENANCE');
 validateImages(pkg.images);const tracked=validateProof(pkg.gitProof,expectedRevision);
 exact(pkg.designDocument,['sha256','base64'],'SOURCE_PROVENANCE');check(pkg.designDocument.sha256===DESIGN_SHA&&
  typeof pkg.designDocument.base64==='string'&&pkg.designDocument.base64.length<=350000&&
  hash(Buffer.from(pkg.designDocument.base64,'base64'))===DESIGN_SHA,'SOURCE_PROVENANCE');
 exact(pkg.generatorSources,GENERATORS,'SOURCE_PROVENANCE');
 for(const b64 of Object.values(pkg.generatorSources))check(typeof b64==='string'&&b64.length<=350000&&Buffer.from(b64,'base64').toString('base64')===b64,'SOURCE_PROVENANCE');
 check(pkg.artifactGenerationRevision==='uncommitted-sha256:'+hash(generationLedger(pkg.generatorSources)),'SOURCE_PROVENANCE');
 return {tracked,tooling:toolingLedger(tracked),generator:generationLedger(pkg.generatorSources)};
}
function buildPackage(sourceRevision,proof,generatorSources,images=KNOWN_IMAGES){
 const pkg={schemaVersion:2,compatibilityProfiles:compat.ledger(),sourceRevision,releaseToolingRevision:sourceRevision,
  artifactGenerationRevision:'uncommitted-sha256:'+hash(generationLedger(generatorSources)),gitProof:proof,generatorSources,
  designDocument:{sha256:DESIGN_SHA,base64:fs.readFileSync(path.join(REPO,...DESIGN.split('/'))).toString('base64')},images:structuredClone(images)};
 validatePackage(pkg,sourceRevision);return pkg;
}
function contents(pkg,raw){
 validatePackage(pkg,pkg.sourceRevision);check(raw===pretty(pkg),'SOURCE_PROVENANCE');
 return {...programs(pkg.images),'provenance.json':raw};
}
function candidate(pkg,raw){
 const files=contents(pkg,raw);
 return {schemaVersion:1,sourceRevision:pkg.sourceRevision,
  artifactFiles:Object.keys(files).sort().map(name=>({path:`${FIXTURES}/${name}`,sha256:hash(files[name])})),images:structuredClone(pkg.images)};
}
function verifyLocalSources(pkg,options={}){
 const verified=validatePackage(pkg,pkg.sourceRevision);
 for(const [name,expected] of Object.entries(verified.tooling))check(hash(readProtected(path.join(REPO,...name.split('/')),{...options,privatePath:false}))===expected,'TOOLING_MISMATCH');
 for(const [name,expected] of Object.entries(verified.generator))check(hash(readProtected(path.join(__dirname,name),{...options,privatePath:false}))===expected,'GENERATOR_MISMATCH');
 check(hash(readProtected(path.join(REPO,...DESIGN.split('/')),{...options,privatePath:false}))===DESIGN_SHA,'SOURCE_PROVENANCE');
 return verified;
}
function verifyInstalled(approval,{io=fs,...options}={}){
 const destination={io,...options,platform:'linux'};
 const raw=readProtected(`${FIXTURES}/provenance.json`,destination).toString('utf8');
 let pkg;try{pkg=JSON.parse(raw);}catch{throw new SafetyError('SOURCE_PROVENANCE');}
 check(pkg.sourceRevision===approval.sourceRevision,'SOURCE_PROVENANCE');
 // Installed fixture paths are POSIX; the copied source lives beside this
 // module (also exercised by the Windows in-memory filesystem model).
 verifyLocalSources(pkg,{io,...options,platform:process.platform});
 const expected=candidate(pkg,raw);check(hash(expected)===hash(approval),'ARTIFACT_MISMATCH');
 const files=contents(pkg,raw);inspectPath(FIXTURES,{...destination,kind:'directory'});
 check(JSON.stringify(io.readdirSync(FIXTURES).sort())===JSON.stringify(Object.keys(files).sort()),'DESTINATION_EXISTS');
 for(const [name,text] of Object.entries(files))check(readProtected(`${FIXTURES}/${name}`,destination).equals(Buffer.from(text)),'ARTIFACT_MISMATCH');
 return {packageFingerprint:hash(raw),generationFingerprint:hash(generationLedger(pkg.generatorSources)),sourceRevision:pkg.sourceRevision};
}
function verifyCandidateBinding(approval,expected,options={}){
 check(sha(expected.packageFingerprint)&&revision(expected.sourceRevision)&&approval.sourceRevision===expected.sourceRevision,'SOURCE_PROVENANCE');
 check(approval.artifactFiles.find(f=>f.path===`${FIXTURES}/provenance.json`)?.sha256===expected.packageFingerprint,'SOURCE_PROVENANCE');
 const installed=verifyInstalled(approval,options);
 check(installed.packageFingerprint===expected.packageFingerprint&&installed.sourceRevision===expected.sourceRevision,'SOURCE_PROVENANCE');
 return installed;
}
function writeExclusive(file,text,{io=fs,...options}={}){
 inspectPath(path.dirname(file),{io,...options,kind:'directory'});
 check(!io.existsSync(file),'DESTINATION_EXISTS');
 const fd=io.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{io.writeFileSync(fd,text);io.fsyncSync(fd);}finally{io.closeSync(fd);}
 if((options.platform||process.platform)==='linux'){
  const directory=io.openSync(path.dirname(file),fs.constants.O_RDONLY);try{io.fsyncSync(directory);}finally{io.closeSync(directory);}
 }
}
function installPackage(raw,expectedPackage,expectedSource,{authorizeInstall,io=fs,...options}={}){
 check(authorizeInstall===expectedPackage&&sha(expectedPackage),'PREPARATION_APPROVAL');
 check(sha(expectedPackage)&&hash(raw)===expectedPackage,'SOURCE_PROVENANCE');
 let pkg;try{pkg=JSON.parse(raw);}catch{throw new SafetyError('SOURCE_PROVENANCE');}
 validatePackage(pkg,expectedSource);verifyLocalSources(pkg,{io,...options});
 const destination={io,...options,platform:'linux'};inspectPath(INPUT_ROOT,{...destination,kind:'directory'});
 for(const file of [FIXTURES,CANDIDATE,`${INPUT_ROOT}/images.json`,COMPATIBILITY])check(!io.existsSync(file),'DESTINATION_EXISTS');
 const data=contents(pkg,raw),record=candidate(pkg,raw);
 io.mkdirSync(FIXTURES,{mode:0o700}); // exclusive: existing directories are never adopted
 for(const [name,text] of Object.entries(data))writeExclusive(`${FIXTURES}/${name}`,text,destination);
 writeExclusive(CANDIDATE,pretty(record),destination);
 return {packageFingerprint:hash(raw),candidateFingerprint:hash(record),sourceRevision:pkg.sourceRevision};
}
function gitRead(args){
 const env={PATH:process.env.PATH||process.env.Path,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'};
 const r=spawnSync('git',['--no-optional-locks',...args],{cwd:REPO,env,shell:false,windowsHide:true,maxBuffer:2*1024*1024,timeout:10000});
 check(!r.error&&!r.signal&&r.status===0,'SOURCE_PROVENANCE');return r.stdout;
}
function exportPackage(sourceRevision,output,authorizeExport,images=KNOWN_IMAGES){
 check(revision(sourceRevision)&&authorizeExport===sourceRevision,'PREPARATION_APPROVAL');
 check(gitRead(['rev-parse','HEAD']).toString().trim()===sourceRevision&&gitRead(['rev-parse','--show-object-format']).toString().trim()==='sha1','SOURCE_PROVENANCE');
 gitRead(['diff','--quiet',sourceRevision,'--',...TRACKED]);
 const sources=Object.fromEntries(GENERATORS.map(n=>[n,readProtected(path.join(__dirname,n),{privatePath:false}).toString('base64')]));
 const pkg=buildPackage(sourceRevision,collectProof(sourceRevision,gitRead),sources,images),raw=pretty(pkg),approval=candidate(pkg,raw);
 check(Buffer.byteLength(raw)<=1024*1024,'SOURCE_PROVENANCE');confined(output,REPO);
 inspectPath(path.dirname(output),{kind:'directory',privatePath:false});check(!fs.existsSync(output),'DESTINATION_EXISTS');fs.mkdirSync(output,{mode:0o700});
 writeExclusive(path.join(output,'source-package.json'),raw);writeExclusive(path.join(output,'images.candidate.json'),pretty(approval));
 // Explicit reviewed source snapshot. Never copied into the live repository by
 // this command; the operator compares it independently before any code update.
 const snapshot=path.join(output,'source');fs.mkdirSync(snapshot,{mode:0o700});
 const records={...validateProof(pkg.gitProof,sourceRevision),[DESIGN]:Buffer.from(pkg.designDocument.base64,'base64'),
  ...Object.fromEntries(GENERATORS.map(n=>[`server/scripts/release-linux-acceptance/${n}`,Buffer.from(sources[n],'base64')]))};
 for(const [name,bytes] of Object.entries(records)){
  const target=path.join(snapshot,...name.split('/'));confined(target,snapshot);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
  writeExclusive(target,bytes);
 }
 return {packageFingerprint:hash(raw),candidateFingerprint:hash(approval),sourceRevision,artifactGenerationRevision:pkg.artifactGenerationRevision};
}
module.exports={FIXTURES,CANDIDATE,COMPATIBILITY,GENERATORS,KNOWN_IMAGES,REPO,pretty,validateImages,generationLedger,
 validatePackage,buildPackage,contents,candidate,verifyLocalSources,verifyInstalled,verifyCandidateBinding,writeExclusive,installPackage,exportPackage};
