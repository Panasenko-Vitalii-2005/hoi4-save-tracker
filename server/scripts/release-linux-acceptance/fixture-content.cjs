'use strict';
// Real programs, not Docker-response models. Their bytes are pinned by the
// separately reviewed generator ledger and the source-package fingerprint.
function programs(images) {
  const json = value => JSON.stringify(value, null, 2) + '\n';
  const server = `'use strict';
const http=require('node:http'),fs=require('node:fs');
function create({role='backend',control='/control'}={}) {
  if(!['backend','frontend'].includes(role)) throw Error('invalid role');
  return http.createServer((req,res)=>{
    const ready=!fs.existsSync(control+'/'+role+'.not-ready');
    res.statusCode=req.url==='/health'&&!ready?503:200;
    res.end(req.url==='/health'?(ready?'ready':'not ready'):'isolated release fixture');
  });
}
module.exports={create};
if(require.main===module){const port=Number(process.env.PORT);if(![80,3001].includes(port))throw Error('invalid port');const s=create({role:process.env.ROLE});s.listen(port,'0.0.0.0');process.on('SIGTERM',()=>s.close(()=>process.exit(0)));}
`;
  const health = `'use strict';
async function healthy(port){try{const r=await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1500)});return r.status===200;}catch{return false;}}
module.exports={healthy};
if(require.main===module)healthy(Number(process.env.PORT)).then(ok=>{process.exitCode=ok?0:1;});
`;
  const compatibility = `'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {create}=require('./server.cjs'),{healthy}=require('./healthcheck.cjs');
const timeout=setTimeout(()=>process.exit(2),5000);
(async()=>{
 assert.equal(process.versions.node.split('.')[0],'22');
 fs.mkdirSync('/tmp/controls',{mode:0o700});
 const s=create({control:'/tmp/controls'});await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;
 assert(await healthy(p));assert.equal(await(await fetch('http://127.0.0.1:'+p+'/')).text(),'isolated release fixture');
 fs.writeFileSync('/tmp/controls/backend.not-ready','',{flag:'wx',mode:0o600});assert.equal(await healthy(p),false);
 await new Promise(r=>s.close(r));clearTimeout(timeout);
 console.log(JSON.stringify({schemaVersion:1,nodeMajor:22,http:true,health:true,readiness:true}));
})().catch(()=>process.exit(1));
`;
  const caddy = '{\n\tadmin off\n\tauto_https off\n}\n\n:8080 {\n\thandle /api/* {\n\t\treverse_proxy backend-proxy:3001\n\t}\n\thandle {\n\t\treverse_proxy frontend:80\n\t}\n}\n';
  const node = (port,role,networks) => ({image:images.baseline.id,entrypoint:['node'],command:['/fixture/server.cjs'],
    working_dir:'/fixture',environment:{PORT:String(port),ROLE:role},expose:['80','3001'],networks,
    volumes:[{type:'bind',source:'${P2B_FIXTURE_ROOT}/programs',target:'/fixture',read_only:true},
      {type:'bind',source:'${P2B_FIXTURE_ROOT}/control',target:'/control',read_only:true}],
    healthcheck:{test:['CMD','node','/fixture/healthcheck.cjs'],interval:'1s',timeout:'2s',retries:2}});
  const base = {services:{backend:{...node(3001,'backend',['application','database']),
    environment:{PORT:'3001',ROLE:'backend',HOI4_TRUSTED_PROXY_CIDRS:'${P2B_PROXY_EDGE_IPV4}/32'},
    volumes:[...node(3001,'backend',[]).volumes,'history:/app/data']},frontend:node(80,'frontend',['application']),
    edge:{image:images.edge.id,entrypoint:['caddy'],command:['run','--config','/etc/caddy/Caddyfile','--adapter','caddyfile'],
      networks:['application'],expose:['8080'],volumes:[{type:'bind',source:'${P2B_FIXTURE_ROOT}/programs/Caddyfile',target:'/etc/caddy/Caddyfile',read_only:true},
        'caddy-config:/config','caddy-config:/data']},
    postgres:{image:images.baseline.id,entrypoint:['node'],command:['-e',"setInterval(()=>{},100000);process.on('SIGTERM',()=>process.exit(0))"],networks:['database'],volumes:['db:/fixture-db']},
    migrate:{image:images.baseline.id,entrypoint:['node'],command:['-e','process.exit(0)'],networks:['database'],restart:'no'}},
    networks:{application:{ipam:{config:[{subnet:'${P2B_APPLICATION_SUBNET}'}]}},database:{internal:true,ipam:{config:[{subnet:'${P2B_DATABASE_SUBNET}'}]}}},
    volumes:{history:{},db:{},'caddy-config':{}}};
  return {'server.cjs':server,'healthcheck.cjs':health,'compatibility.cjs':compatibility,'Caddyfile':caddy,
    'Dockerfile.node-fixture':'ARG BASE_IMAGE\nFROM ${BASE_IMAGE}\nCOPY p2b-image-marker /p2b-image-marker\n',
    'baseline.marker':'hoi4-p2b-owned-fixture-v1 baseline\n','candidate.marker':'hoi4-p2b-owned-fixture-v1 candidate\n',
    'docker-compose.yml':json(base),'docker-compose.private-alpha.yml':'{}\n','release-base.json':'{}\n',
    'previous-images.json':json({services:{backend:{image:images.baseline.id},frontend:{image:images.baseline.id}}}),
    'candidate-images.json':json({services:{backend:{image:images.candidate.id},frontend:{image:images.baseline.id}}}),
    'docker-compose.private-alpha.proxy.yml':json({services:{backend:{networks:{proxy_link:{aliases:['backend-proxy']}}},
      edge:{networks:{proxy_link:{ipv4_address:'${P2B_PROXY_EDGE_IPV4}'}}}},networks:{proxy_link:{internal:true,ipam:{config:[{subnet:'${P2B_PROXY_SUBNET}'}]}}}}),
    'fixture-contract.json':json({schemaVersion:1,kind:'TEMPLATES_NOT_A_RELEASE_MANIFEST',sourceLineage:'server/scripts/test-release-docker.cjs',
      orderedRoles:['base','privateAlpha','releaseBase','releaseImages','proxy'],requiredPerRun:['fresh canonical R','programs copied by approved hash','control directory',
        'synthetic private env','approved disjoint networks and edge address','original private locks','live creator/health/canary evidence','real generated release manifest'],
      scenarioExecutionEnabled:false})};
}
module.exports={programs};
