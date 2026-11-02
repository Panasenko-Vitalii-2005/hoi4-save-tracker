#!/usr/bin/env node
'use strict';
const {check,hash,sha}=require('./safety.cjs');
const {readProtected}=require('./fixtures.cjs');
const {revision}=require('./source-proof.cjs');
const pack=require('./fixture-package.cjs');
const operations=require('./fixture-operations.cjs');
const {result,failure,humanSummary}=require('./report.cjs');
const COMMON=['source-revision','expect-package','expect-host','expect-policy'];
const COMMANDS=Object.freeze({export:['source-revision','output','authorize-export'],
 'export-images':['source-revision','output','authorize-export','image-selection','expect-selection'],
 'verify-package':['source-revision','package','expect-package'],'verify-source-tree':['source-revision','package','expect-package'],install:[...COMMON,'authorize-install'],
 inspect:[...COMMON,'expect-candidate','expect-daemon'],probe:[...COMMON,'expect-candidate','expect-daemon','authorize-probes'],
 approve:[...COMMON,'expect-candidate','expect-daemon','expect-compatibility','approve-images']});
function parse(argv){
 check(Array.isArray(argv)&&argv.length>0&&argv.every(s=>typeof s==='string'&&!/[\0\r\n]/.test(s)),'USAGE');
 const [command,...args]=argv,names=COMMANDS[command];check(names&&args.length===names.length*2,'USAGE');const options={};
 for(let i=0;i<args.length;i+=2){const key=args[i].slice(2);check(args[i]==='--'+key&&names.includes(key)&&!Object.hasOwn(options,key)&&args[i+1]&&!args[i+1].startsWith('--'),'USAGE');options[key]=args[i+1];}
 check(names.every(k=>Object.hasOwn(options,k))&&revision(options['source-revision']),'SOURCE_PROVENANCE');
 for(const key of names.filter(n=>n.startsWith('expect-')&&n!=='expect-daemon'))check(sha(options[key]),'INVALID_APPROVAL');
 return {command,options:Object.fromEntries(Object.entries(options).map(([k,v])=>[k.replace(/-([a-z])/g,(_,c)=>c.toUpperCase()),v]))};
}
function metadata(value){const safe={};
 for(const key of ['packageFingerprint','candidateFingerprint','compatibilityFingerprint'])if(value[key]!==undefined){check(sha(value[key]),'INVALID_APPROVAL');safe[key]=value[key];}
 if(value.sourceRevision!==undefined){check(revision(value.sourceRevision),'SOURCE_PROVENANCE');safe.sourceRevision=value.sourceRevision;}
 if(value.artifactGenerationRevision!==undefined){check(/^uncommitted-sha256:[a-f0-9]{64}$/.test(value.artifactGenerationRevision),'SOURCE_PROVENANCE');safe.artifactGenerationRevision=value.artifactGenerationRevision;}
 return safe;
}
async function main(argv){
 try{
  const {command,options}=parse(argv);let value,code,evidenceKind;
  if(command==='export'||command==='export-images') {
   let images=pack.KNOWN_IMAGES;
   if(command==='export-images') {const raw=readProtected(options.imageSelection,{privatePath:false});check(hash(raw)===options.expectSelection,'FIXTURE_IDENTITY');images=JSON.parse(raw.toString('utf8'));pack.validateImages(images);}
   value=pack.exportPackage(options.sourceRevision,options.output,options.authorizeExport,images);code='SOURCE_EXPORTED';evidenceKind='LOCAL_ARTIFACT_GENERATION';
  }
  else if(command==='verify-package'||command==='verify-source-tree'){
   const raw=readProtected(options.package,{privatePath:false}).toString('utf8');check(hash(raw)===options.expectPackage,'SOURCE_PROVENANCE');
   const pkg=JSON.parse(raw);pack.validatePackage(pkg,options.sourceRevision);
   if(command==='verify-source-tree')pack.verifyLocalSources(pkg);
   value={packageFingerprint:hash(raw),candidateFingerprint:hash(pack.candidate(pkg,raw)),sourceRevision:pkg.sourceRevision,artifactGenerationRevision:pkg.artifactGenerationRevision};
   code='SOURCE_EXPORTED';evidenceKind='LOCAL_ARTIFACT_GENERATION';
  }else if(command==='inspect'){return {...result(await operations.inspect(options)),imageApproval:'NOT APPROVED',
    preparation:metadata({packageFingerprint:options.expectPackage,candidateFingerprint:options.expectCandidate,sourceRevision:options.sourceRevision})};}
  else {value=await operations[command](options);code={install:'FILES_PREPARED',probe:'PROBE_COMPLETED',approve:'IMAGES_APPROVED'}[command];
   evidenceKind=command==='probe'?'REAL_DOCKER':'REAL_LINUX_FILE_PREPARATION';}
  return {...result({scope:'FIXTURE_PREPARATION',status:'PASS',code,evidenceKind}),preparation:metadata(value),
   imageApproval:command==='approve'?'OPERATOR_APPROVED':'NOT APPROVED'};
 }catch(e){return failure(e,'FIXTURE_PREPARATION');}
}
if(require.main===module)main(process.argv.slice(2)).then(report=>{
 process.stdout.write(JSON.stringify(report)+'\n');process.stderr.write(humanSummary(report));process.exitCode=report.status==='PASS'?0:2;
}).catch(()=>{const r=failure(null,'FIXTURE_PREPARATION');process.stdout.write(JSON.stringify(r)+'\n');process.exitCode=2;});
module.exports={COMMANDS,parse,metadata,main};
