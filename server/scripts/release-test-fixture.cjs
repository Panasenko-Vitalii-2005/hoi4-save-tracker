/* Synthetic fixture shared by local unit tests and the opt-in Docker rehearsal. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  hash,
  containerRecord,
  networkFingerprint,
  volumeFingerprint,
  createTool,
  ReleaseError,
} = require('./verify-release-plan.cjs');
const id = (s) => hash(s);
const image = (s) => `sha256:${id(s)}`;
const reference = (s) => `fixture/${s}@${image(s)}`;
function fixture(services = ['backend']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoi4-release-test-'));
  fs.chmodSync(root, 0o700);
  const file = (name, content = '{}\n') => {
    const p = path.join(root, name);
    fs.writeFileSync(p, content, { mode: 0o600 });
    return { path: p, sha256: hash(content) };
  };
  const roles = [
    'base',
    'privateAlpha',
    'releaseBase',
    'releaseImages',
    'proxy',
  ];
  const names = [
    'docker-compose.yml',
    'docker-compose.private-alpha.yml',
    'release-base.yml',
    'previous-images.yml',
    'docker-compose.private-alpha.proxy.yml',
  ];
  const baselineFiles = names.map((name, i) => ({
    role: roles[i],
    ...file(name),
  }));
  const candidateFiles = structuredClone(baselineFiles);
  candidateFiles[3] = {
    role: 'releaseImages',
    ...file('candidate-images.yml'),
  };
  const caddyFile = file('Caddyfile');
  const envFile = file(
    'private.env',
    'SYNTHETIC_PASSWORD=must-not-be-logged\n',
  );
  const project = 'hoi4-release-fixture';
  const images = Object.fromEntries(
    ['backend', 'frontend'].map((s) => [
      s,
      {
        reference: reference(services.includes(s) ? `${s}-new` : `${s}-old`),
        imageId: image(services.includes(s) ? `${s}-new` : `${s}-old`),
        previousReference: reference(`${s}-old`),
        previousImageId: image(`${s}-old`),
      },
    ]),
  );
  const networks = Object.fromEntries(
    ['application', 'database', 'proxy_link'].map((s) => [
      s,
      {
        Id: id(s),
        Name: `${project}_${s}`,
        Driver: 'bridge',
        Internal: s !== 'application',
        IPAM: {
          Driver: 'default',
          Config: [
            {
              Subnet:
                s === 'proxy_link'
                  ? '10.253.241.0/28'
                  : s === 'database'
                    ? '172.29.0.0/16'
                    : '172.28.0.0/16',
            },
          ],
        },
        Options: {},
        Labels: {},
        EnableIPv6: false,
      },
    ]),
  );
  const volume = {
    Name: `${project}_history`,
    Driver: 'local',
    Scope: 'local',
    Options: null,
    Labels: {},
    CreatedAt: '2026-01-01T00:00:00Z',
    Mountpoint: '/synthetic/history',
  };
  const membership = {
    backend: ['application', 'database', 'proxy_link'],
    frontend: ['application'],
    edge: ['application', 'proxy_link'],
    postgres: ['database'],
    migrate: ['database'],
  };
  const containers = Object.fromEntries(
    Object.entries(membership).map(([s, ns]) => [
      s,
      {
        Id: id(s),
        Image: images[s]?.previousImageId || image(s),
        RestartCount: 0,
        Config: {
          Image: images[s]?.previousReference || reference(s),
          Env: [
            'SYNTHETIC_PASSWORD=must-not-be-logged',
            ...(s === 'backend'
              ? ['HOI4_TRUSTED_PROXY_CIDRS=10.253.241.2/32']
              : s === 'edge'
                ? ['HOI4_BACKEND_UPSTREAM=backend-proxy:3001']
                : []),
          ],
          Cmd: ['fixture'],
          Labels: {
            'com.docker.compose.service': s,
            'com.docker.compose.project': project,
            'com.docker.compose.oneoff': 'False',
          },
        },
        HostConfig: { NetworkMode: `${project}_${ns[0]}`, PortBindings: {} },
        Mounts: [],
        State: {
          Running: s !== 'migrate',
          Status: s === 'migrate' ? 'exited' : 'running',
          StartedAt: '2026-01-01T00:00:00Z',
          ExitCode: 0,
          ...(s === 'edge' || s === 'migrate'
            ? {}
            : { Health: { Status: 'healthy' } }),
        },
        NetworkSettings: {
          Networks: Object.fromEntries(
            ns.map((n) => [
              `${project}_${n}`,
              {
                NetworkID: networks[n].Id,
                Aliases:
                  s === 'backend' && n === 'proxy_link'
                    ? ['backend-proxy']
                    : [],
                IPAddress:
                  s === 'edge' && n === 'proxy_link'
                    ? '10.253.241.2'
                    : '10.253.241.9',
              },
            ]),
          ),
        },
      },
    ]),
  );
  const before = {
    name: project,
    services: Object.fromEntries(
      Object.entries(membership).map(([s, ns]) => [
        s,
        {
          image: containers[s].Config.Image,
          build:
            s === 'edge' || s === 'postgres' ? undefined : { context: root },
          environment: {
            SYNTHETIC_PASSWORD: 'must-not-be-logged',
            ...(s === 'backend'
              ? { HOI4_TRUSTED_PROXY_CIDRS: '10.253.241.2/32' }
              : {}),
            ...(s === 'edge'
              ? { HOI4_BACKEND_UPSTREAM: 'backend-proxy:3001' }
              : {}),
          },
          networks: Object.fromEntries(
            ns.map((n) => [
              n,
              n === 'proxy_link'
                ? s === 'edge'
                  ? { ipv4_address: '10.253.241.2' }
                  : { aliases: ['backend-proxy'] }
                : {},
            ]),
          ),
          volumes:
            s === 'edge'
              ? [
                  {
                    type: 'bind',
                    source: caddyFile.path,
                    target: '/etc/caddy/Caddyfile',
                    read_only: true,
                  },
                ]
              : [],
        },
      ]),
    ),
    networks: Object.fromEntries(
      Object.entries(networks).map(([s, n]) => [
        s,
        {
          name: n.Name,
          internal: n.Internal,
          ...(s === 'proxy_link'
            ? {
                ipam: {
                  config: [
                    { subnet: '10.253.241.0/28', ip_range: '10.253.241.8/29' },
                  ],
                },
              }
            : {}),
        },
      ]),
    ),
    volumes: { history: { name: volume.Name } },
  };
  const after = structuredClone(before);
  for (const s of ['backend', 'frontend'])
    after.services[s].image = images[s].reference;
  // Creator evidence is captured independently and is NOT refreshed when a
  // test edits the proposed baseline. A real daemon supplies these labels.
  for (const [s, c] of Object.entries(containers))
    Object.assign(c.Config.Labels, {
      'com.docker.compose.config-hash': hash(before.services[s]),
      'com.docker.compose.version': '2.40.2',
      'com.docker.compose.project.working_dir': root,
      'com.docker.compose.image': c.Image,
    });
  const caddy = {
    admin: { disabled: true },
    apps: {
      http: {
        servers: {
          fixture: {
            routes: [
              {
                handle: [
                  {
                    handler: 'reverse_proxy',
                    upstreams: [{ dial: 'backend-proxy:3001' }],
                  },
                  {
                    handler: 'reverse_proxy',
                    upstreams: [{ dial: 'frontend:80' }],
                  },
                ],
              },
            ],
          },
        },
      },
    },
  };
  const stateDirectory = path.join(root, 'receipts');
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  const manifest = {
    schemaVersion: 1,
    releaseId: 'fixture-new',
    sourceRevisions: {
      backend: 'a'.repeat(40),
      frontend: 'b'.repeat(40),
      operations: 'c'.repeat(40),
    },
    docker: {
      context: 'fixture',
      endpoint: 'unix:///fixture/docker.sock',
      daemonId: 'fixture-daemon',
    },
    compose: {
      project,
      projectDirectory: root,
      envFile,
      baselineFiles,
      candidateFiles,
      baselineConfigSha256: hash(before),
      candidateConfigSha256: hash(after),
    },
    images,
    services,
    baselineContainers: Object.fromEntries(
      Object.entries(containers).map(([s, c]) => [s, containerRecord(c)]),
    ),
    infrastructure: {
      networks: Object.fromEntries(
        Object.entries(networks).map(([s, n]) => [
          s,
          { id: n.Id, sha256: networkFingerprint(n) },
        ]),
      ),
      volumes: {
        history: { name: volume.Name, sha256: volumeFingerprint(volume) },
      },
    },
    security: {
      edgeIpv4: '10.253.241.2',
      subnet: '10.253.241.0/28',
      dynamicRange: '10.253.241.8/29',
      basicAuth: false,
      caddyFile,
      adaptedConfigSha256: hash(caddy),
      activeConfigSha256: hash(caddy),
    },
    migration: {
      decision: 'compatible-no-migrations',
      evidence: 'fixture-reviewed-schema',
      rollbackCompatible: true,
    },
    rollback: { releaseId: 'fixture-old' },
    locks: {
      deployment: file('deployment.lock').path,
      historyBackup: file('history.lock').path,
    },
    stateDirectory,
  };
  const calls = [];
  const faults = {
    failedActivations: 0,
    failRollback: false,
    lockBusy: false,
    missingImage: false,
    wrongImage: false,
    exitedFailure: false,
  };
  let generation = 0;
  function docker(m, args, _timeout, input) {
    calls.push(args);
    if (args[0] === 'context')
      return JSON.stringify([
        { Endpoints: { docker: { Host: m.docker.endpoint } } },
      ]);
    if (args[0] === 'info')
      return JSON.stringify({
        ID: m.docker.daemonId,
        OSType: 'linux',
        Architecture: 'amd64',
      });
    if (args[0] === 'compose') {
      if (args[1] === 'version') return '2.40.2';
      if (args.includes('--hash'))
        return Object.entries(JSON.parse(input).services)
          .map(([s, v]) => `${s} ${hash(v)}`)
          .join('\n');
      if (args.includes('config'))
        return JSON.stringify(
          args.includes(candidateFiles[3].path) ? after : before,
        );
      const s = args.at(-1);
      const candidate = args.includes(candidateFiles[3].path);
      const spec = m.images[s];
      const c = containers[s];
      c.Id = id(`${s}-${++generation}`);
      c.Image = candidate ? spec.imageId : spec.previousImageId;
      c.Config.Image = candidate ? spec.reference : spec.previousReference;
      c.Config.Labels['com.docker.compose.config-hash'] = hash(
        (candidate ? after : before).services[s],
      );
      c.Config.Labels['com.docker.compose.image'] = c.Image;
      c.State.StartedAt = `generation-${generation}`;
      Object.assign(c.State, { Running: true, Status: 'running', ExitCode: 0 });
      if (
        (candidate && faults.failedActivations-- > 0) ||
        (!candidate && faults.failRollback)
      ) {
        if (faults.exitedFailure)
          Object.assign(c.State, {
            Running: false,
            Status: 'exited',
            ExitCode: 1,
          });
        throw new Error('Docker diagnostic containing must-not-be-logged');
      }
      return '';
    }
    if (args[0] === 'image') {
      if (faults.missingImage) throw new ReleaseError('DOCKER_COMMAND_FAILED');
      const spec = Object.values(m.images)
        .flatMap((s) => [
          [s.reference, s.imageId],
          [s.previousReference, s.previousImageId],
        ])
        .find(([ref]) => ref === args[2]);
      return JSON.stringify([
        {
          Id: faults.wrongImage ? image('wrong') : spec[1],
          Os: 'linux',
          Architecture: 'amd64',
          Config: { Cmd: ['fixture'] },
        },
      ]);
    }
    if (args[0] === 'ps') {
      const filter = args.find((a) =>
        a.startsWith('label=com.docker.compose.service='),
      );
      return Object.entries(containers)
        .filter(([s]) => !filter || filter.endsWith(`=${s}`))
        .map(([, c]) => c.Id)
        .join('\n');
    }
    if (args[0] === 'inspect')
      return JSON.stringify(
        args
          .slice(1)
          .map((cid) => Object.values(containers).find((c) => c.Id === cid)),
      );
    if (args[0] === 'network') {
      const n = structuredClone(
        Object.values(networks).find((n) => n.Id === args[2]),
      );
      n.Containers =
        n.Id === networks.proxy_link.Id
          ? Object.fromEntries(
              [containers.backend, containers.edge]
                .filter((c) => c.State.Running)
                .map((c) => [c.Id, {}]),
            )
          : {};
      return JSON.stringify([n]);
    }
    if (args[0] === 'volume') return JSON.stringify([volume]);
    if (args[0] === 'exec') return JSON.stringify(caddy);
    throw new Error('Unexpected mock Docker operation');
  }
  const tool = createTool({
    docker,
    locks: (_m, operation) => {
      if (faults.lockBusy) throw new ReleaseError('LOCK_BLOCKED');
      return operation();
    },
  });
  function refresh() {
    manifest.compose.baselineConfigSha256 = hash(before);
    manifest.compose.candidateConfigSha256 = hash(after);
  }
  function cleanup() {
    if (
      !root.startsWith(path.join(os.tmpdir(), 'hoi4-release-test-')) ||
      fs.lstatSync(root).isSymbolicLink()
    )
      throw new Error('Unsafe fixture cleanup');
    fs.rmSync(root, { recursive: true });
  }
  return {
    root,
    manifest,
    before,
    after,
    containers,
    networks,
    volume,
    caddy,
    calls,
    faults,
    tool,
    docker,
    refresh,
    cleanup,
  };
}
module.exports = { fixture, id, image };
