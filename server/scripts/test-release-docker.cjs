/* Opt-in LOCAL Docker rehearsal with synthetic data and preloaded images. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const {
  createTool,
  acquireLocks,
  mutationProcess,
  ReleaseError,
  hash,
  containerRecord,
  feedGuardRecord,
  networkFingerprint,
  volumeFingerprint,
  sanitizedEnvironment,
  fencePath,
  runtimeFingerprintDifferences,
} = require('./verify-release-plan.cjs');
const { range } = require('./verify-trusted-proxy-compose.cjs');
const {createExecutor} = require('./controlled-backend-rollback.cjs');
const repo = path.resolve(__dirname, '../..');
const project = `hoi4-release-test-${randomUUID().slice(0, 8)}`;
const withFeedGuard = process.argv[5] === '--with-feedguard';
const recoveryMode = process.argv[6];
const backendRollback = ['--rollback-backend', '--rollback-backend-refusal'].includes(recoveryMode);
const mixedRecovery = backendRollback || ['--recover-frontend', '--recover-frontend-failure'].includes(recoveryMode);
const feedGuardName = 'feedguard-static';
const feedGuardBody = '<fixture>isolated FeedGuard</fixture>';
let phase = 'preflight';
let created = false;
let feedGuardId;
let root;
let m;
const context =
  process.env.DOCKER_CONTEXT ||
  execFileSync('docker', ['context', 'show'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
function docker(_m, args, timeout = 120000, input) {
  const output = execFileSync('docker', ['--context', context, ...args], {
    encoding: 'utf8',
    env: sanitizedEnvironment(),
    windowsHide: true,
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
  // Docker Desktop reports equivalent bind sources as Windows paths or its
  // Linux host-mount paths depending on create/recreate. Normalize ONLY this
  // test adapter, not the production Linux deployment boundary.
  if (process.platform === 'win32' && args[0] === 'inspect') {
    const source = (s) =>
      s
        .replace(
          /^([A-Za-z]):[\\/]/,
          (_, drive) => `/run/desktop/mnt/host/${drive.toLowerCase()}/`,
        )
        .replaceAll('\\', '/');
    const values = JSON.parse(output);
    for (const c of values) {
      if (c.HostConfig.Binds)
        c.HostConfig.Binds = c.HostConfig.Binds.map(source);
      for (const mount of c.Mounts)
        if (mount.Type === 'bind') mount.Source = source(mount.Source);
    }
    return JSON.stringify(values);
  }
  return output;
}
const json = (args) => JSON.parse(docker(m, args));
function compose(files, args) {
  return [
    'compose',
    '--project-directory',
    root,
    '--project-name',
    project,
    '--env-file',
    m.compose.envFile.path,
    ...files.flatMap((f) => ['-f', f.path]),
    ...args,
  ];
}
function write(name, value) {
  const content = typeof value === 'string' ? value : JSON.stringify(value);
  const file = path.join(root, name);
  fs.writeFileSync(file, content, { mode: 0o600 });
  return { path: file, sha256: hash(content) };
}
async function main() {
  if (
    !(process.argv.length === 5 || (process.argv.length === 6 && withFeedGuard) ||
      (process.argv.length === 7 && withFeedGuard && mixedRecovery)) ||
    process.argv[2] !== '--run' ||
    process.argv[3] !== '--expect-daemon' ||
    !/^[a-zA-Z0-9:-]+$/.test(process.argv[4])
  ) {
    console.log(
      'NOT EXECUTED: use node server/scripts/test-release-docker.cjs --run --expect-daemon <approved-isolated-daemon-ID> [--with-feedguard [--recover-frontend|--recover-frontend-failure|--rollback-backend|--rollback-backend-refusal]]',
    );
    process.exitCode = 2;
    return;
  }
  const endpoint = json(['context', 'inspect', context])[0].Endpoints.docker
    .Host;
  assert.equal(
    process.platform,
    'linux',
    'Run inside the approved isolated Linux VM',
  );
  assert(/^unix:\/\/\//.test(endpoint), 'Local Unix endpoint required');
  const daemon = json(['info', '--format', '{{json .}}']);
  assert.equal(daemon.OSType, 'linux');
  assert.equal(
    daemon.ID,
    process.argv[4],
    'Approved isolated daemon ID required',
  );
  assert(
    !/docker-desktop/i.test(daemon.Name) &&
      !/microsoft|wsl/i.test(os.release()),
    'Docker Desktop is not an acceptance target',
  );
  // A random name is not evidence that a project is unused. Refuse even a
  // stopped/partially retained fixture collision; never adopt or clean it up.
  for (const args of [
    ['ps', '--all', '--quiet'],
    ['network', 'ls', '--quiet'],
    ['volume', 'ls', '--quiet'],
  ])
    assert.equal(
      docker(m, [
        ...args,
        '--filter',
        `label=com.docker.compose.project=${project}`,
      ]),
      '',
      'Fresh isolated project required',
    );
  if (withFeedGuard)
    assert.equal(
      docker(m, ['ps', '--all', '--quiet', '--filter', `name=^/${feedGuardName}$`]),
      '',
      'FeedGuard fixture name must be unused on the isolated daemon',
    );
  const productionImages = {
    backend: [
      'sha256:208edce139700efad7f29710cf0cee9786f72e878845bb2200494f522d5c9086',
      'sha256:931b2437b81bf45a41bc17c3570c2f42798c1fd87f0269447ba3ca6d1a5e500b',
    ],
    frontend: [
      'sha256:7115722c96c3343fceb12a6e2271f99bba85a9611d1b6314432df380b1a7b645',
      'sha256:fdfeda1efeaed48bf794886e61567fb574063cd589074b7d73d0d8463b9f3dc3',
    ],
  };
  const [old] = json(['image', 'inspect', mixedRecovery ? productionImages.backend[0] : 'node:22-alpine']);
  // Local development test image is used ONLY as a second Node runtime. Its app
  // is not started: entrypoint, environment, mounts and command are synthetic.
  const [next] = json(['image', 'inspect', mixedRecovery ? productionImages.backend[1] : 'save-tracker-backend-test']);
  const [oldFrontend, nextFrontend] = mixedRecovery
    ? productionImages.frontend.map((id) => json(['image', 'inspect', id])[0])
    : [old, old];
  const [edgeImage] = json(['image', 'inspect', 'caddy:2.10-alpine']);
  const [postgresImage] = withFeedGuard
    ? json(['image', 'inspect', 'postgres:17-alpine'])
    : [];
  assert.notEqual(old.Id, next.Id);
  if (mixedRecovery) {
    assert.deepEqual([old.Id, next.Id, oldFrontend.Id, nextFrontend.Id],
      [...productionImages.backend, ...productionImages.frontend]);
    assert.equal(docker(m, ['compose', 'version', '--short']), '5.5.1');
  } else {
    assert.deepEqual(next.Config, old.Config, 'Fixture candidate must change content only, not image defaults');
  }
  const allNetworks = json([
    'network',
    'inspect',
    ...docker(m, ['network', 'ls', '--quiet']).split(/\s+/),
  ]);
  const prefix = Array.from({ length: 24 }, (_, i) => `10.253.${231 + i}`).find(
    (p) => {
      const selected = range(`${p}.0/24`);
      return allNetworks.every((n) =>
        (n.IPAM.Config || []).every((a) => {
          if (!a.Subnet?.includes('.')) return true;
          const other = range(a.Subnet);
          return selected[1] < other[0] || other[1] < selected[0];
        }),
      );
    },
  );
  assert(prefix, 'No free fixture allocation; stop, do not delete networks');
  const unrelated = docker(m, ['ps', '--all', '--quiet', '--no-trunc'])
    .split(/\s+/)
    .filter(Boolean);
  const originalNetworks = new Map(
    allNetworks.map((n) => [n.Id, networkFingerprint(n)]),
  );
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoi4-release-docker-'));
  fs.chmodSync(root, 0o700);
  const feedGuardRoute = withFeedGuard
    ? ` handle_path /feedguard/* {\n reverse_proxy ${feedGuardName}:8080\n }\n`
    : '';
  const caddyFile = write(
    'Caddyfile',
    `{\n admin off\n}\n:8080 {\n handle /api/* {\n reverse_proxy backend-proxy:3001\n }\n${feedGuardRoute} handle {\n reverse_proxy frontend:80\n }\n}\n`,
  );
  const server = write(
    'server.cjs',
    "require('http').createServer((q,s)=>s.end('isolated release fixture')).listen(Number(process.env.PORT),'0.0.0.0'); process.on('SIGTERM',()=>process.exit(0));",
  );
  const environment = mixedRecovery ? {} : Object.fromEntries(
    [...old.Config.Env, ...next.Config.Env].map((v) => {
      const i = v.indexOf('=');
      return [v.slice(0, i), v.slice(i + 1)];
    }),
  );
  const nodeService = (port, networks, volumes = []) => ({
    image: old.Id,
    entrypoint: ['node'],
    command: ['/fixture/server.cjs'],
    working_dir: '/fixture',
    stop_grace_period: '1s',
    environment: { ...environment, PORT: String(port) },
    expose: ['80', '3001'],
    networks,
    volumes: [
      {
        type: 'bind',
        source: server.path,
        target: '/fixture/server.cjs',
        read_only: true,
      },
      { type: 'bind', source: __dirname, target: '/tool', read_only: true },
      ...volumes,
    ],
    healthcheck: {
      test: [
        'CMD',
        'node',
        '-e',
        `fetch('http://127.0.0.1:${port}/').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))`,
      ],
      interval: '1s',
      timeout: '2s',
      retries: 20,
    },
  });
  const postgres = withFeedGuard
    ? {
        image: postgresImage.Id,
        environment: {
          POSTGRES_USER: 'release_rehearsal',
          POSTGRES_DB: 'release_rehearsal',
          POSTGRES_PASSWORD: randomUUID(),
        },
        networks: ['database'],
        volumes: ['db:/var/lib/postgresql/data'],
        healthcheck: {
          test: [
            'CMD', 'pg_isready', '-h', '127.0.0.1',
            '-U', 'release_rehearsal', '-d', 'release_rehearsal',
          ],
          interval: '1s',
          timeout: '2s',
          retries: 30,
        },
      }
    : {
        image: old.Id,
        entrypoint: ['node'],
        command: [
          '-e',
          "setInterval(()=>{},100000);process.on('SIGTERM',()=>process.exit(0))",
        ],
        networks: ['database'],
        volumes: ['db:/fixture-db'],
      };
  const base = {
    services: {
      backend: nodeService(
        3001,
        ['application', 'database'],
        [`${backendRollback ? 'analysis-history' : 'history'}:/app/data`],
      ),
      frontend: mixedRecovery ? {
        image: oldFrontend.Id,
        depends_on: { backend: { condition: 'service_healthy' } },
        networks: ['application'],
        healthcheck: {
          test: recoveryMode === '--recover-frontend-failure'
            ? ['CMD-SHELL', 'test "$$NGINX_VERSION" != 1.30.6 && wget -qO /dev/null http://127.0.0.1/']
            : ['CMD', 'wget', '-qO', '/dev/null', 'http://127.0.0.1/'],
          interval: '1s', timeout: '2s', retries: 8,
        },
      } : nodeService(80, ['application']),
      edge: {
        image: edgeImage.Id,
        command: [
          'caddy',
          'run',
          '--config',
          '/etc/caddy/Caddyfile',
          '--adapter',
          'caddyfile',
        ],
        networks: ['application'],
        volumes: [
          {
            type: 'bind',
            source: caddyFile.path,
            target: '/etc/caddy/Caddyfile',
            read_only: true,
          },
          'caddy-config:/config',
          ...(withFeedGuard ? ['caddy-data:/data'] : []),
        ],
      },
      postgres,
      migrate: {
        image: old.Id,
        entrypoint: ['node'],
        command: ['-e', 'process.exit(0)'],
        networks: ['database'],
        restart: 'no',
      },
    },
    // Explicit disjoint fixture ranges avoid consuming Docker's default pools
    // on each retained rehearsal. The whole /24 was collision-checked above.
    networks: {
      application: { ipam: { config: [{ subnet: `${prefix}.16/28` }] } },
      database: {
        internal: true,
        ipam: { config: [{ subnet: `${prefix}.32/28` }] },
      },
    },
    volumes: {
      [backendRollback ? 'analysis-history' : 'history']: {},
      db: {},
      'caddy-config': {},
      ...(withFeedGuard ? { 'caddy-data': {} } : {}),
    },
  };
  if (mixedRecovery) base.services.backend.depends_on = {
    migrate: { condition: 'service_completed_successfully' },
  };
  if (backendRollback) Object.assign(base.services.backend.environment, {
    HOI4_RECENT_ANALYSES_FILE: '/app/data/recent-analyses.json',
    HOI4_SHARED_ANALYSES_FILE: '/app/data/shared-analyses.json',
    HOI4_ANALYSIS_RESULTS_DIR: '/app/data/analysis-results',
  });
  const files = [
    write('docker-compose.yml', base),
    write('docker-compose.private-alpha.yml', {}),
    write('release-base.json', {}),
    write('previous-images.json', {
      services: { backend: { image: old.Id }, frontend: { image: oldFrontend.Id } },
    }),
    write(
      'docker-compose.private-alpha.proxy.yml',
      fs.readFileSync(
        path.join(repo, 'docker-compose.private-alpha.proxy.yml'),
        'utf8',
      ),
    ),
  ].map((f, i) => ({
    role: ['base', 'privateAlpha', 'releaseBase', 'releaseImages', 'proxy'][i],
    ...f,
  }));
  const candidate = structuredClone(files);
  candidate[3] = {
    role: 'releaseImages',
    ...write('candidate-images.json', {
      services: { backend: { image: next.Id }, frontend: { image: nextFrontend.Id } },
    }),
  };
  const envFile = write(
    'private.env',
    `HOI4_PROXY_LINK_SUBNET=${prefix}.0/28\nHOI4_PROXY_LINK_DYNAMIC_RANGE=${prefix}.8/29\nHOI4_PROXY_EDGE_IPV4=${prefix}.2\n`,
  );
  m = { compose: { envFile, baselineFiles: files } };
  phase = 'isolated fixture startup';
  created = true;
  // This is an inert process.exit(0) fixture, not a database migration. Do not
  // include an exited job in --wait's running-service health contract.
  docker(
    m,
    compose(files, [
      'up',
      '-d',
      '--no-deps',
      '--no-build',
      '--pull',
      'never',
      'migrate',
    ]),
  );
  docker(
    m,
    compose(files, [
      'up',
      '-d',
      '--no-deps',
      '--no-build',
      '--pull',
      'never',
      '--wait',
      '--wait-timeout',
      '45',
      'backend',
      'frontend',
      'edge',
      'postgres',
    ]),
  );
  const before = json(compose(files, ['config', '--format', 'json']));
  const after = json(compose(candidate, ['config', '--format', 'json']));
  const proxyName = before.networks.proxy_link.name;
  if (withFeedGuard) {
    phase = 'isolated FeedGuard fixture startup';
    const feedGuardServer = `require('node:http').createServer((req, res) => {
      if (req.url !== '/fixture.xml') { res.writeHead(404).end(); return; }
      res.writeHead(200, {'content-type': 'application/xml'}).end(${JSON.stringify(feedGuardBody)});
    }).listen(8080, '0.0.0.0');`;
    feedGuardId = docker(m, [
      'run', '-d', '--pull', 'never', '--name', feedGuardName,
      '--label', `hoi4.release.rehearsal=${project}`, '--network', proxyName,
      '--entrypoint', 'node', old.Id, '-e', feedGuardServer,
    ]);
    assert.match(feedGuardId, /^[a-f0-9]{64}$/);
  }
  const ids = docker(m, [
    'ps',
    '--all',
    '--quiet',
    '--no-trunc',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ]).split(/\s+/);
  const containers = Object.fromEntries(
    json(['inspect', ...ids]).map((c) => [
      c.Config.Labels['com.docker.compose.service'],
      c,
    ]),
  );
  write('synthetic-baseline-inspect.json', containers);
  const adapted = json([
    'exec',
    containers.edge.Id,
    'caddy',
    'adapt',
    '--config',
    '/etc/caddy/Caddyfile',
    '--adapter',
    'caddyfile',
  ]);
  const active = json([
    'exec',
    containers.edge.Id,
    'cat',
    '/config/caddy/autosave.json',
  ]);
  const currentFeedGuard = () => feedGuardRecord(
    json(['inspect', '--type', 'container', feedGuardId])[0],
    json(['network', 'inspect', proxyName])[0],
  );
  const baselineFeedGuard = withFeedGuard ? currentFeedGuard() : undefined;
  const assertFeedGuardRoute = () => assert.equal(
    docker(m, [
      'exec', containers.edge.Id, 'wget', '-T', '2', '-qO-',
      'http://localhost:8080/feedguard/fixture.xml',
    ], 5000),
    feedGuardBody,
  );
  const psql = (sql, readOnly = false) =>
    docker(m, [
      'exec',
      ...(readOnly ? ['--env', 'PGOPTIONS=-c default_transaction_read_only=on'] : []),
      containers.postgres.Id,
      'psql', '-XwAt', '-v', 'ON_ERROR_STOP=1',
      '-U', 'release_rehearsal', '-d', 'release_rehearsal', '-c', sql,
    ], 5000);
  const databaseCheckpoint = () => psql(
    'SHOW transaction_read_only; SELECT system_identifier FROM pg_control_system(); ' +
    'SELECT id, marker FROM release_fixture ORDER BY id;',
    true,
  );
  const historyMarker = '/app/data/release-fixture.txt';
  let baselineDatabase;
  const assertProtectedFixtures = () => {
    if (!withFeedGuard) return;
    assert.deepEqual(currentFeedGuard(), baselineFeedGuard);
    assertFeedGuardRoute();
    assert.deepEqual(
      containerRecord(json(['inspect', containers.postgres.Id])[0]),
      containerRecord(containers.postgres),
    );
    assert.equal(databaseCheckpoint(), baselineDatabase);
    for (const volume of Object.values(m.infrastructure.volumes)) {
      assert.equal(
        volumeFingerprint(json(['volume', 'inspect', volume.name])[0]),
        volume.sha256,
      );
    }
    const backendId = docker(m, compose(m.compose.baselineFiles, ['ps', '--quiet', 'backend']));
    assert.equal(
      docker(m, ['exec', backendId, 'cat', historyMarker]),
      project,
    );
  };
  if (withFeedGuard) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        assertFeedGuardRoute();
        break;
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await delay(250);
      }
    }
    phase = 'isolated PostgreSQL and history checkpoints';
    psql(
      'CREATE TABLE release_fixture (id integer PRIMARY KEY, marker text NOT NULL); ' +
      "INSERT INTO release_fixture VALUES (1, 'before-release');",
    );
    if (backendRollback) {
      const key = 'a'.repeat(64);
      psql("CREATE TABLE analysis_ownership (user_id text, analysis_hash text, history_metadata jsonb); " +
        `INSERT INTO analysis_ownership VALUES ('fixture-user', '${key}', NULL);`);
      const seed = `const fs=require('node:fs'), z=require('node:zlib'); const k=process.argv[1];
      fs.mkdirSync('/app/data/analysis-results',{recursive:true});
      fs.writeFileSync('/app/data/analysis-results/'+k+'.json.gz',z.gzipSync(JSON.stringify({
        formatVersion:1,hash:k,savedAt:'2025-01-01T00:00:00Z',result:{fixture:true}
      })));
      fs.writeFileSync('/app/data/recent-analyses.json',JSON.stringify({items:[{
        hash:k,fileName:'fixture',analyzedAt:'2025-01-01T00:00:00Z',hasPersistedResult:true
      }]}));`;
      docker(m, ['exec', containers.backend.Id, 'node', '-e', seed, key]);
    }
    baselineDatabase = databaseCheckpoint();
    assert.match(baselineDatabase, /^on\r?\n\d+\r?\n1\|before-release$/);
    docker(m, [
      'exec', containers.backend.Id, 'node', '-e',
      "require('node:fs').writeFileSync(process.argv[1], process.argv[2], { flag: 'wx' })",
      historyMarker, project,
    ]);
  }
  const stateDirectory = path.join(root, 'receipts');
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  m = {
    schemaVersion: 1,
    releaseId: 'isolated-new',
    sourceRevisions: mixedRecovery ? {
      backend: '1c6d17fdb33a184d8cd4b610f992f95e7d3de517',
      frontend: '1c6d17fdb33a184d8cd4b610f992f95e7d3de517',
      operations: 'f478c8900a0b1c4df4b368743f2615e0ce0d93c6',
    } : {
      backend: 'a'.repeat(40),
      frontend: 'b'.repeat(40),
      operations: 'c'.repeat(40),
    },
    docker: { context, endpoint, daemonId: daemon.ID },
    compose: {
      project,
      projectDirectory: root,
      envFile,
      baselineFiles: files,
      candidateFiles: candidate,
      baselineConfigSha256: hash(before),
      candidateConfigSha256: hash(after),
    },
    images: {
      backend: {
        reference: next.Id,
        imageId: next.Id,
        previousReference: old.Id,
        previousImageId: old.Id,
      },
      frontend: {
        reference: nextFrontend.Id,
        imageId: nextFrontend.Id,
        previousReference: oldFrontend.Id,
        previousImageId: oldFrontend.Id,
      },
    },
    services: mixedRecovery ? ['backend', 'frontend'] : ['backend'],
    baselineContainers: Object.fromEntries(
      Object.entries(containers).map(([s, c]) => [s, containerRecord(c)]),
    ),
    infrastructure: {
      ...(withFeedGuard ? { feedGuard: baselineFeedGuard } : {}),
      networks: Object.fromEntries(
        Object.entries(before.networks).map(([name, spec]) => {
          const [n] = json(['network', 'inspect', spec.name]);
          return [name, { id: n.Id, sha256: networkFingerprint(n) }];
        }),
      ),
      volumes: Object.fromEntries(
        Object.entries(before.volumes).map(([name, spec]) => {
          const [v] = json(['volume', 'inspect', spec.name]);
          return [name, { name: v.Name, sha256: volumeFingerprint(v) }];
        }),
      ),
    },
    security: {
      ...(withFeedGuard ? { allowFeedGuardRoute: true } : {}),
      edgeIpv4: `${prefix}.2`,
      subnet: `${prefix}.0/28`,
      dynamicRange: `${prefix}.8/29`,
      basicAuth: false,
      caddyFile,
      adaptedConfigSha256: hash(adapted),
      activeConfigSha256: hash(active),
    },
    migration: {
      decision: 'compatible-no-migrations',
      evidence: withFeedGuard ? 'synthetic-postgres-17' : 'synthetic-no-database',
      rollbackCompatible: true,
    },
    rollback: { releaseId: 'isolated-old' },
    locks: {
      deployment: write('deployment.lock', '').path,
      historyBackup: write('backup.lock', '').path,
    },
    stateDirectory,
  };
  if (mixedRecovery) {
    const value = (version) => version === null ? {present: false} : {present: true, value: version};
    const changes = {
      backend: {NODE_VERSION: ['22.23.3', '22.23.5']},
      frontend: {
        ACME_VERSION: ['0.3.1', null], NGINX_VERSION: ['1.28.3', '1.30.6'],
        NJS_RELEASE: ['1', null], NJS_VERSION: ['0.9.6', null],
      },
    };
    m.runtimeEnvironmentChanges = Object.fromEntries(m.services.map((name) => [name, {
      previousImageId: m.images[name].previousImageId, imageId: m.images[name].imageId,
      changes: Object.entries(changes[name]).map(([key, [previous, next]]) =>
        ({key, before: value(previous), after: value(next)})),
    }]));
    m.composeNoDeps = {version: '5.5.1', baseline: {backend: {
      containerId: m.baselineContainers.backend.id,
      dependsOnSha256: hash(before.services.backend.depends_on),
      evidence: 'isolated-fixture/observed-scoped-backend-creation',
    }}};
    phase = 'native mixed release and guarded recovery';
    const attempts = [];
    const inspectService = (name) => json(['inspect', docker(m, compose(files, ['ps', '--all', '--quiet', name]))])[0];
    let failBackendObservation = true;
    const controlled = createTool({
      locks: acquireLocks,
      docker(manifest, args, timeout, input) {
        if (args.includes('up')) {
          attempts.push(args.at(-1));
          try {
            mutationProcess(manifest, args, timeout);
          } catch (error) {
            if (recoveryMode === '--recover-frontend-failure' &&
                args.at(-1) === 'frontend' && args.includes(candidate[3].path)) {
              assert.equal(error.code, 'DOCKER_COMMAND_FAILED');
              assert.equal(inspectService('frontend').State.Health.Status, 'unhealthy');
              console.log('CANDIDATE_FRONTEND_HEALTH=unhealthy; native Compose exited with failure');
            }
            throw error;
          }
          return '';
        }
        if (args[0] === 'ps' && args.includes('label=com.docker.compose.service=backend') && failBackendObservation) {
          failBackendObservation = false;
          throw new ReleaseError('DOCKER_COMMAND_FAILED');
        }
        return docker(manifest, args, timeout, input);
      },
    });
    const initial = controlled.plan(m);
    assert.deepEqual(initial.changes, ['backend', 'frontend']);
    assert.throws(() => controlled.activate(m, initial.token), {message: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED'});
    assert.deepEqual(attempts, ['backend']);
    const liveBackend = inspectService('backend');
    const backend = containerRecord(liveBackend);
    const differences = runtimeFingerprintDifferences(m, 'backend', containers.backend, liveBackend);
    console.log('RECREATED_BACKEND_RUNTIME_FIELDS=' + JSON.stringify(differences));
    write('synthetic-mixed-backend-inspect.json', liveBackend);
    assert.equal(backend.imageId, next.Id);
    assert.equal(inspectService('frontend').Id, m.baselineContainers.frontend.id);
    assertProtectedFixtures();
    const receiptFile = path.join(stateDirectory, `${m.releaseId}.json`);
    const beforeReceipt = fs.readFileSync(receiptFile);
    const beforeFence = fs.readFileSync(fencePath(m));
    assert.equal(JSON.parse(beforeReceipt).status, 'rollback-failed');
    assert.equal(JSON.parse(beforeFence).state, 'indeterminate');
    const incident = {
      schemaVersion: 1, manifestSha256: hash(m), receiptSha256: hash(beforeReceipt),
      fenceSha256: hash(beforeFence), backend, settledEvidence: 'isolated/native-supervisor-completed',
    };
    if (backendRollback) {
      const authority = 'isolated/no-public-ingress-and-exclusive-daemon';
      const refuse = recoveryMode === '--rollback-backend-refusal';
      const executor = createExecutor(m, incident, authority, {
        docker(args, input) {
          const observed = docker(m, args, 45000, input);
          if (!refuse || args[0] !== 'inspect') return observed;
          const list = JSON.parse(observed);
          for (const c of list) {
            if (c?.Image === old.Id && c.State?.Status === 'created' &&
                c.Config?.Labels?.['com.docker.compose.service'] === 'backend')
              c.HostConfig.Privileged = true; // Read-side fault, never a host mutation.
          }
          return JSON.stringify(list);
        },
      });
      const approved = executor.plan();
      assert.deepEqual(approved.services, ['backend']);
      const result = executor.execute(approved.approvalToken);
      const journal = JSON.parse(fs.readFileSync(result.journal));
      assertProtectedFixtures();
      assert.deepEqual(fs.readFileSync(receiptFile), beforeReceipt);
      assert.deepEqual(fs.readFileSync(fencePath(m)), beforeFence);
      assert.equal(inspectService('frontend').Id, m.baselineContainers.frontend.id);
      assert.equal(journal.coldAudit.artifactCount, 1);
      if (refuse) {
        assert.equal(result.outcome, 'BACKEND_RESTORED_TO_CANDIDATE');
        assert.equal(result.failedCheck, 'BASELINE_RUNTIME_HOST_CONFIG');
        assert.deepEqual(journal.operations.map((entry) => entry.step),
          ['stop-candidate', 'create-baseline', 'create-candidate', 'start-candidate']);
        assert.equal(inspectService('backend').Image, next.Id);
      } else {
        assert.equal(result.outcome, 'BACKEND_ROLLED_BACK');
        assert.deepEqual(journal.operations.map((entry) => entry.step),
          ['stop-candidate', 'create-baseline', 'start-baseline']);
        assert.equal(inspectService('backend').Image, old.Id);
      }
      console.log(`PASS native ${result.outcome}, stopped verification, cold audit and original incident bytes`);
      return;
    }
    const planning = controlled.planRecovery(m, incident);
    assert.deepEqual(planning.changes, ['frontend']);
    const result = controlled.recover(m, incident, planning.token);
    assertProtectedFixtures();
    assert.deepEqual(fs.readFileSync(receiptFile), beforeReceipt);
    assert.deepEqual(fs.readFileSync(fencePath(m)), beforeFence);
    if (recoveryMode === '--recover-frontend') {
      assert.equal(result.outcome, 'RECOVERED');
      assert.deepEqual(attempts, ['backend', 'frontend']);
      assert.equal(inspectService('backend').Id, backend.id);
      assert.equal(inspectService('frontend').Image, nextFrontend.Id);
    } else {
      assert.equal(result.outcome, 'RECOVERY_ROLLED_BACK');
      assert.deepEqual(attempts, ['backend', 'frontend', 'frontend', 'backend']);
      assert.equal(inspectService('backend').Image, old.Id);
      assert.equal(inspectService('frontend').Image, oldFrontend.Id);
    }
    console.log(`PASS native ${result.outcome} with exact release images, original journals, FeedGuard XML and protected PostgreSQL/history`);
    return;
  }
  phase = 'Linux flock primitive';
  const lockTest = `const fs=require('fs'),a=require('/tool/verify-release-plan.cjs'); const d=fs.mkdtempSync('/tmp/release-lock-'); fs.chmodSync(d,448); for(const n of ['a','b','c'])fs.writeFileSync(d+'/'+n,'',{mode:384}); const m={locks:{deployment:d+'/a',historyBackup:d+'/b'}}; a.acquireLocks(m,()=>{for(const locks of [m.locks,{deployment:d+'/c',historyBackup:d+'/b'}]){let blocked=false;try{a.acquireLocks({locks},()=>{})}catch(e){blocked=e.code==='LOCK_BLOCKED'}if(!blocked)throw Error('lock not held')}}); a.acquireLocks(m,()=>{}); console.log('PASS Linux deployment/backup flock contention and release');`;
  console.log(
    docker(m, ['exec', containers.backend.Id, 'node', '-e', lockTest]),
  );
  // Windows host cannot flock Linux backup files. Orchestration runs on the host
  // against real Docker; only this lock adapter is doubled, separately tested above.
  const tool = createTool({ docker, locks: (_m, op) => op() });
  phase = 'real release planning';
  const plan = tool.plan(m);
  assert.equal(plan.outcome, 'PLAN');
  assert.deepEqual(plan.changes, ['backend']);
  assertProtectedFixtures();
  phase = 'real backend activation';
  assert.equal(tool.activate(m, plan.token).outcome, 'ACTIVATED');
  assertProtectedFixtures();
  assert.equal(tool.activate(m, tool.plan(m).token).outcome, 'NO_OP');
  assert(
    docker(m, [
      'exec',
      containers.edge.Id,
      'wget',
      '-qO-',
      'http://localhost:8080/api/health',
    ]).includes('isolated release fixture'),
  );
  assert(
    docker(m, [
      'exec',
      containers.edge.Id,
      'wget',
      '-qO-',
      'http://localhost:8080/',
    ]).includes('isolated release fixture'),
  );
  phase = 'real scoped rollback';
  assert.equal(tool.rollback(m).outcome, 'ROLLED_BACK');
  assertProtectedFixtures();
  const freshRecords = () =>
    Object.fromEntries(
      json([
        'inspect',
        ...docker(m, [
          'ps',
          '--all',
          '--quiet',
          '--no-trunc',
          '--filter',
          `label=com.docker.compose.project=${project}`,
        ]).split(/\s+/),
      ]).map((c) => [
        c.Config.Labels['com.docker.compose.service'],
        containerRecord(c),
      ]),
    );
  phase = 'real frontend activation and rollback';
  m = structuredClone(m);
  m.releaseId = 'isolated-frontend';
  m.services = ['frontend'];
  m.baselineContainers = freshRecords();
  m.images.backend = {
    reference: old.Id,
    imageId: old.Id,
    previousReference: old.Id,
    previousImageId: old.Id,
  };
  m.images.frontend = {
    reference: next.Id,
    imageId: next.Id,
    previousReference: old.Id,
    previousImageId: old.Id,
  };
  m.compose.candidateFiles[3] = {
    role: 'releaseImages',
    ...write('candidate-frontend.json', {
      services: { backend: { image: old.Id }, frontend: { image: next.Id } },
    }),
  };
  m.compose.candidateConfigSha256 = hash(
    json(compose(m.compose.candidateFiles, ['config', '--format', 'json'])),
  );
  assert.equal(tool.activate(m, tool.plan(m).token).outcome, 'ACTIVATED');
  assertProtectedFixtures();
  assert.equal(tool.rollback(m).outcome, 'ROLLED_BACK');
  assertProtectedFixtures();
  phase = 'real scoped automatic rollback with injected post-up error';
  m.releaseId = 'isolated-failure';
  m.baselineContainers = freshRecords();
  let injected = false;
  const failing = createTool({
    locks: (_m, op) => op(),
    docker: (manifest, args, timeout, input) => {
      const result = docker(manifest, args, timeout, input);
      if (
        !injected &&
        args.includes('up') &&
        args.includes(m.compose.candidateFiles[3].path)
      ) {
        injected = true;
        throw Error('synthetic post-up failure');
      }
      return result;
    },
  });
  const failed = failing.activate(m, failing.plan(m).token);
  assert.equal(failed.outcome, 'ROLLED_BACK');
  assert.equal(failed.activationFailed, true);
  assertProtectedFixtures();
  for (const [nid, fingerprint] of originalNetworks)
    assert.equal(
      networkFingerprint(json(['network', 'inspect', nid])[0]),
      fingerprint,
    );
  for (const cid of unrelated) assert.equal(json(['inspect', cid])[0].Id, cid);
  console.log(
    'PASS real isolated backend/frontend activation, repeated no-op, explicit and injected-failure rollback, Caddy routing and retained infrastructure (host lock adapter doubled)',
  );
  if (withFeedGuard) {
    console.log('PASS FeedGuard container, proxy endpoint and XML response retained');
    console.log('PASS PostgreSQL container, cluster and fixture row, protected volume identities and history marker retained');
  }
}
main()
  .catch((error) => {
    console.error(
      `FAIL release Docker rehearsal (${phase}; ${/^[A-Z_]+$/.test(error.code || '') ? error.code : 'CHECK_FAILED'}); raw diagnostics suppressed`,
    );
    process.exitCode = 1;
  })
  .finally(() => {
    if (/^[a-f0-9]{64}$/.test(feedGuardId || '')) {
      try {
        docker(m, ['stop', feedGuardId]);
        if (mixedRecovery) {
          const [retained] = json(['inspect', '--type', 'container', feedGuardId]);
          assert.equal(retained.Config.Labels['hoi4.release.rehearsal'], project);
          docker(m, ['rename', feedGuardId, `${project}-retained-feedguard`]);
        }
      } catch {
        console.error('FeedGuard fixture stop failed; inspect the retained container manually');
        process.exitCode = 1;
      }
    }
    if (created && m?.compose?.baselineFiles) {
      try {
        docker(
          m,
          compose(m.compose.baselineFiles, [
            'stop',
            'backend',
            'frontend',
            'edge',
            'postgres',
          ]),
        );
      } catch {
        console.error('Fixture stop failed; inspect retained project manually');
        process.exitCode = 1;
      }
    } else if (created)
      console.error(
        'Fixture startup incomplete; inspect retained project manually',
      );
    if (root)
      console.log(
        `Retained LOCAL project ${project} and fixture files ${root}; no cleanup/pruning performed (only scoped Compose application replacements)`,
      );
  });
