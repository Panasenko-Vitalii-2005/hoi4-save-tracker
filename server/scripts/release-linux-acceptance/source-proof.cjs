'use strict';
const crypto=require('node:crypto');
const {check,exact,hash}=require('./safety.cjs');
const TRACKED=Object.freeze(['deploy/private-alpha/deploy-release.sh','server/scripts/verify-release-plan.cjs',
  'server/scripts/release-compose-compatibility.cjs','server/scripts/release-runtime.cjs','server/scripts/release-docker-process.cjs','server/scripts/release-image-identity.cjs',
  'server/scripts/verify-trusted-proxy-compose.cjs','server/scripts/test-release-docker.cjs','server/scripts/release-test-fixture.cjs']);
const revision=v=>typeof v==='string'&&v.length===40&&/^[a-f0-9]{40}$/.test(v);
function objectId(type,bytes){return crypto.createHash('sha1').update(Buffer.from(`${type} ${bytes.length}\0`)).update(bytes).digest('hex');}
function entries(bytes){
  const result=new Map();let at=0;
  while(at<bytes.length){const space=bytes.indexOf(32,at),nul=bytes.indexOf(0,space+1);
    check(space>at&&nul>space&&nul+21<=bytes.length,'SOURCE_PROVENANCE');
    const mode=bytes.subarray(at,space).toString(),name=bytes.subarray(space+1,nul).toString('utf8');
    check(name.length>0&&!name.includes('/')&&!['.','..'].includes(name)&&!result.has(name),'SOURCE_PROVENANCE');
    result.set(name,{mode,id:bytes.subarray(nul+1,nul+21).toString('hex')});at=nul+21;
  }return result;
}
function validateProof(proof,expected){
  exact(proof,['sourceRevision','objects']);check(revision(expected)&&proof.sourceRevision===expected,'SOURCE_PROVENANCE');
  check(proof.objects&&typeof proof.objects==='object'&&Object.keys(proof.objects).length<=64,'SOURCE_PROVENANCE');
  const used=new Set();check(Object.keys(proof.objects).every(revision),'SOURCE_PROVENANCE');
  const read=(id,type)=>{used.add(id);const o=proof.objects[id];exact(o,['type','base64'],'SOURCE_PROVENANCE');
    check(o.type===type&&typeof o.base64==='string'&&o.base64.length<=1024*1024,'SOURCE_PROVENANCE');
    const bytes=Buffer.from(o.base64,'base64');check(bytes.toString('base64')===o.base64&&objectId(type,bytes)===id,'SOURCE_PROVENANCE');return bytes;};
  const commit=read(expected,'commit').toString('utf8'),match=/^tree ([a-f0-9]{40})\n/.exec(commit);
  check(match,'SOURCE_PROVENANCE');const files={};
  for(const file of TRACKED){let id=match[1];const parts=file.split('/');
    for(const [i,name] of parts.entries()){const item=entries(read(id,'tree')).get(name);check(item,'SOURCE_PROVENANCE');
      check(i===parts.length-1?['100644','100755'].includes(item.mode):item.mode==='40000','SOURCE_PROVENANCE');id=item.id;}
    files[file]=read(id,'blob');
  }check(used.size===Object.keys(proof.objects).length,'SOURCE_PROVENANCE');return files;
}
function collectProof(rev,git){
  check(revision(rev),'SOURCE_PROVENANCE');const objects={};
  const read=(id,type)=>{if(!objects[id])objects[id]={type,base64:git(['cat-file',type,id]).toString('base64')};return Buffer.from(objects[id].base64,'base64');};
  const commit=read(rev,'commit'),m=/^tree ([a-f0-9]{40})\n/.exec(commit.toString());check(m,'SOURCE_PROVENANCE');
  for(const file of TRACKED){let id=m[1];const parts=file.split('/');for(const [i,name] of parts.entries()){
    const item=entries(read(id,'tree')).get(name);check(item,'SOURCE_PROVENANCE');id=item.id;if(i===parts.length-1)read(id,'blob');}}
  const proof={sourceRevision:rev,objects};validateProof(proof,rev);return proof;
}
function toolingLedger(files){return Object.fromEntries(TRACKED.map(p=>[p,hash(files[p])]));}
module.exports={TRACKED,revision,objectId,entries,validateProof,collectProof,toolingLedger};
