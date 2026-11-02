'use strict';
const fs=require('node:fs');
const {check,hash,sha}=require('./safety.cjs');
const {INPUT_ROOT,readProtected}=require('./fixtures.cjs');
const {requireNoOverrides}=require('./docker-gate.cjs');
const {publicHost}=require('./linux-host.cjs');
const {IMAGE_APPROVAL,HOST_APPROVAL,nativeObserver,validateHostApproval,validateSocket,runCandidateInspection,approvedProfile}=require('./preflight.cjs');
const {CANDIDATE,COMPATIBILITY,pretty,validatePackage,verifyLocalSources,verifyCandidateBinding,installPackage,writeExclusive}=require('./fixture-package.cjs');
const compat=require('../release-compose-compatibility.cjs');
const {inspectNetworks}=require('./network.cjs');
const {runProbes,verifyCompatibility}=require('./fixture-probe.cjs');

function readPackage(options){
 const raw=readProtected(`${INPUT_ROOT}/source-package.json`).toString('utf8');check(hash(raw)===options.expectPackage,'SOURCE_PROVENANCE');
 const pkg=JSON.parse(raw);validatePackage(pkg,options.sourceRevision);verifyLocalSources(pkg);return {raw,pkg};
}
function hostCheck(options){
 check(process.platform==='linux','HOST_REQUIRES_LINUX');check(/^v22\./.test(process.version),'MISSING_PREREQUISITE');requireNoOverrides(process.env);
 check(sha(options.expectPackage),'SOURCE_PROVENANCE');const observer=nativeObserver(),host=observer.readApproval(HOST_APPROVAL,'host');
 validateHostApproval(options,host);check(hash(observer.hostFacts())===options.expectHost,'HOST_IDENTITY');publicHost(observer.hostAttestation(host));
 return {observer,host};
}
function readCandidate(options){
 const record=JSON.parse(readProtected(CANDIDATE).toString('utf8'));check(hash(record)===options.expectCandidate,'ARTIFACT_MISMATCH');
 verifyCandidateBinding(record,{packageFingerprint:options.expectPackage,sourceRevision:options.sourceRevision});return record;
}
function request(options){return {hostApproval:HOST_APPROVAL,imageApproval:CANDIDATE,expectHost:options.expectHost,expectPolicy:options.expectPolicy,
 expectFixtures:options.expectCandidate,expectDaemon:options.expectDaemon,expectEndpoint:'unix:///var/run/docker.sock'};}
async function inspect(options){hostCheck(options);readPackage(options);readCandidate(options);return runCandidateInspection(request(options));}
async function install(options){
 check(options.authorizeInstall===options.expectPackage,'PREPARATION_APPROVAL');hostCheck(options);const {raw}=readPackage(options);
 return installPackage(raw,options.expectPackage,options.sourceRevision,{authorizeInstall:options.authorizeInstall});
}
async function probe(options){
 check(options.authorizeProbes===options.expectCandidate&&sha(options.expectCandidate),'PREPARATION_APPROVAL');
 await inspect(options);const {observer,host}=hostCheck(options),approval=readCandidate(options),profile=approvedProfile(host);
 const get=path=>observer.get(host.docker.endpoint,path,profile),route=path=>compat.route(profile,path);
 const assertTarget=async()=>{
  check(hash(observer.readApproval(HOST_APPROVAL,'host'))===options.expectPolicy&&hash(observer.hostFacts())===options.expectHost,'HOST_IDENTITY');
  validateSocket(host.docker.socket,observer.socket(host));const context=observer.context(host);
  check(context.name==='default'&&context.endpoint==='unix:///var/run/docker.sock','CONTEXT_REJECTED');
  const info=await get(route('/info'));check(info.ID===options.expectDaemon&&info.OSType==='linux'&&['amd64','x86_64'].includes(info.Architecture),'DAEMON_IDENTITY');
  const cli=await observer.dockerCLI(host);check(cli.clientVersion===profile.clientVersion&&cli.serverVersion===profile.engineVersion&&cli.composeVersion===profile.cliVersion&&
   cli.plugin?.path===host.docker.composeExecutable&&cli.plugin.sha256===host.docker.composeSha256,'UNSUPPORTED_VERSION');
  check(hash(readProtected(CANDIDATE).toString('utf8'))===hash(pretty(approval)),'ARTIFACT_MISMATCH');readPackage(options);readCandidate(options);
 };
 const snapshot=async()=>({containers:await get(route('/containers/json?all=true')),
  networks:await inspectNetworks(get,profile,await get(route('/networks'))),volumes:await get(route('/volumes'))});
 return runProbes({host,approval,daemonId:options.expectDaemon,packageFingerprint:options.expectPackage,sourceRevision:options.sourceRevision,
  expectPolicy:options.expectPolicy,compatibilityProfile:profile.id,authorizeProbes:options.authorizeProbes,assertTarget,snapshot});
}
async function approve(options){
 check(options.approveImages===options.expectCandidate&&sha(options.expectCandidate)&&sha(options.expectCompatibility),'PREPARATION_APPROVAL');
 check(!fs.existsSync(IMAGE_APPROVAL),'DESTINATION_EXISTS');await inspect(options);
 const {host}=hostCheck(options),approval=readCandidate(options);
 const receipt=JSON.parse(readProtected(COMPATIBILITY).toString('utf8'));check(hash(receipt)===options.expectCompatibility,'PROBE_BLOCKED');
 await verifyCompatibility(host,approval,{daemonId:options.expectDaemon});readPackage(options);readCandidate(options);hostCheck(options);
 writeExclusive(IMAGE_APPROVAL,pretty(approval));return {candidateFingerprint:hash(approval),compatibilityFingerprint:hash(receipt)};
}
module.exports={readPackage,hostCheck,readCandidate,request,inspect,install,probe,approve};
