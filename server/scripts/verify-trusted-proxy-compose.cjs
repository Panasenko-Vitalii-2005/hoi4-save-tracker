/* Config-only. Synthetic env, no daemon, no production env/config output. */
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const root = resolve(__dirname, '../..');
const fixture = 'deploy/private-alpha/tests/trusted-proxy';

function ipv4(value) {
  assert.match(value, /^(\d{1,3}\.){3}\d{1,3}$/, 'Expected IPv4');
  const bytes = value.split('.').map(Number);
  assert(
    bytes.every((n) => n <= 255),
    'Invalid IPv4 octet',
  );
  return bytes.reduce((n, byte) => n * 256 + byte, 0);
}
function range(value) {
  const [address, bits, extra] = value.split('/');
  assert(extra === undefined && /^\d+$/.test(bits), 'Expected IPv4 CIDR');
  const prefix = Number(bits);
  assert(prefix >= 1 && prefix <= 32, 'Invalid prefix');
  const first = ipv4(address);
  const size = 2 ** (32 - prefix);
  assert.equal(first % size, 0, 'CIDR must be a network address');
  return [first, first + size - 1];
}
function validateProxy(config) {
  const { services, networks } = config;
  const link = networks.proxy_link;
  assert.equal(link.internal, true);
  assert.equal(link.ipam.config.length, 1);
  const allocation = link.ipam.config[0];
  const subnet = range(allocation.subnet);
  const dynamic = range(allocation.ip_range);
  assert(
    ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].some((cidr) => {
      const privateRange = range(cidr);
      return subnet[0] >= privateRange[0] && subnet[1] <= privateRange[1];
    }),
    'Proxy link must use private IPv4 space',
  );
  assert(dynamic[0] >= subnet[0] && dynamic[1] <= subnet[1]);
  assert(
    Math.min(dynamic[1], subnet[1] - 1) >= Math.max(dynamic[0], subnet[0] + 2),
    'Dynamic range must contain usable backend addresses',
  );
  const edgeAddress = services.edge.networks.proxy_link.ipv4_address;
  const edge = ipv4(edgeAddress);
  assert(edge > subnet[0] && edge < subnet[1], 'Proxy address must be usable');
  assert(
    edge !== (allocation.gateway ? ipv4(allocation.gateway) : subnet[0] + 1),
    'Proxy must not use the gateway',
  );
  assert(
    edge < dynamic[0] || edge > dynamic[1],
    'Proxy address must be reserved outside dynamic allocation',
  );
  assert.deepEqual(
    Object.keys(services)
      .filter((name) => services[name].networks?.proxy_link)
      .sort(),
    ['backend', 'edge'],
  );
  assert.equal(services.backend.networks.proxy_link.ipv4_address, undefined);
  assert(
    services.backend.networks.proxy_link.aliases.includes('backend-proxy'),
  );
  for (const [name, service] of Object.entries(services))
    for (const [network, settings] of Object.entries(service.networks || {}))
      if (settings?.aliases?.includes('backend-proxy'))
        assert(
          name === 'backend' && network === 'proxy_link',
          'Backend proxy alias must be exclusive to the dedicated link',
        );
  assert.equal(
    services.backend.environment.HOI4_TRUSTED_PROXY_CIDRS,
    `${edgeAddress}/32`,
  );
  assert.equal(
    services.edge.environment.HOI4_BACKEND_UPSTREAM,
    'backend-proxy:3001',
  );
  assert.deepEqual(Object.keys(services.backend.networks).sort(), [
    'application',
    'database',
    'proxy_link',
  ]);
  assert.deepEqual(Object.keys(services.edge.networks).sort(), [
    'application',
    'proxy_link',
  ]);
  for (const [name, other] of Object.entries(networks))
    if (name !== 'proxy_link')
      for (const allocation of other?.ipam?.config || [])
        if (allocation.subnet?.includes('.')) {
          const candidate = range(allocation.subnet);
          assert(
            subnet[1] < candidate[0] || candidate[1] < subnet[0],
            'Proxy link overlaps another declared network',
          );
        }
}
function validatePreserved(before, after) {
  for (const name of ['application', 'database'])
    assert.deepEqual(
      after.networks[name],
      before.networks[name],
      `${name} changed`,
    );
  assert.deepEqual(after.volumes, before.volumes, 'Volume definitions changed');
  for (const [name, service] of Object.entries(before.services)) {
    assert.equal(
      after.services[name].image,
      service.image,
      `${name} image changed`,
    );
    assert.deepEqual(
      after.services[name].build,
      service.build,
      `${name} build changed`,
    );
    assert.deepEqual(
      after.services[name].volumes,
      service.volumes,
      `${name} mounts changed`,
    );
    assert.deepEqual(
      after.services[name].ports,
      service.ports,
      `${name} ports changed`,
    );
    for (const [network, settings] of Object.entries(service.networks || {}))
      assert.deepEqual(
        after.services[name].networks[network] ?? {},
        settings ?? {},
        `${name}/${network} changed`,
      );
    const allowed =
      name === 'backend'
        ? ['HOI4_TRUSTED_PROXY_CIDRS']
        : name === 'edge'
          ? ['HOI4_BACKEND_UPSTREAM']
          : [];
    const environment = (value) =>
      Object.fromEntries(
        Object.entries(value || {}).filter(([key]) => !allowed.includes(key)),
      );
    assert.deepEqual(
      environment(after.services[name].environment),
      environment(service.environment),
      `${name} unrelated environment changed`,
    );
  }
}
function fixtureEnvironment(extra = {}) {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(HOI4_|POSTGRES_|PRIVATE_ALPHA_|ACME_EMAIL$|COMPOSE_|DATABASE_URL$)/i.test(
            key,
          ),
      ),
    ),
    ...Object.fromEntries(
      readFileSync(resolve(root, fixture, 'proxy.env'), 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.startsWith('HOI4_PROXY_'))
        .map((line) => line.trim().split('=')),
    ),
    ...extra,
  };
}
function merged(files, extra = {}) {
  return JSON.parse(
    execFileSync(
      'docker',
      [
        'compose',
        '--project-directory',
        root,
        '--project-name',
        'hoi4-proxy-config-test',
        '--env-file',
        resolve(root, 'server/src/analyze/fixtures/capacity-compose.env'),
        ...files.flatMap((file) => ['-f', resolve(root, file)]),
        'config',
        '--format',
        'json',
      ],
      {
        env: fixtureEnvironment(extra),
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ),
  );
}
function verify() {
  for (const release of [false, true]) {
    const files = [
      'docker-compose.yml',
      'docker-compose.private-alpha.yml',
      ...(release ? [`${fixture}/release.yml`] : []),
    ];
    const before = merged(files);
    const after = merged([...files, 'docker-compose.private-alpha.proxy.yml']);
    validateProxy(after);
    validatePreserved(before, after);
    const custom = merged(
      [...files, 'docker-compose.private-alpha.proxy.yml'],
      {
        HOI4_PROXY_LINK_SUBNET: '192.168.249.0/28',
        HOI4_PROXY_LINK_DYNAMIC_RANGE: '192.168.249.8/29',
        HOI4_PROXY_EDGE_IPV4: '192.168.249.2',
      },
    );
    validateProxy(custom);
    validatePreserved(before, custom);
    if (release) {
      assert.equal(
        after.services.backend.image,
        'hoi4-release-backend:39b8f13',
      );
      assert.equal(
        after.services.frontend.image,
        'hoi4-release-frontend:d6579d3',
      );
      assert.equal(
        after.services.migrate.image,
        'hoi4-release-backend:d6579d3',
      );
    }
    for (const mutate of [
      (c) => {
        c.services.backend.image = 'unexpected:replacement';
      },
      (c) => {
        c.networks.application.internal = true;
      },
      (c) => {
        c.volumes = {};
      },
      (c) => {
        c.services.edge.environment.HOI4_BACKEND_UPSTREAM = 'backend:3001';
      },
      (c) => {
        c.services.frontend.networks.application = {
          aliases: ['backend-proxy'],
        };
      },
      (c) => {
        c.services.edge.networks.proxy_link.ipv4_address = '10.253.248.2';
      },
      (c) => {
        c.services.backend.environment.HOI4_TRUSTED_PROXY_CIDRS =
          '10.253.247.0/29';
      },
      (c) => {
        c.services.edge.networks.proxy_link.ipv4_address = '10.253.247.5';
      },
      (c) => {
        c.services.postgres.networks.proxy_link = {};
      },
      (c) => {
        delete c.services.backend.networks.database;
      },
    ]) {
      const invalid = structuredClone(after);
      mutate(invalid);
      assert.throws(() => {
        validateProxy(invalid);
        validatePreserved(before, invalid);
      });
    }
    console.log(
      `PASS proxy overlay: ${release ? 'release pins' : 'development images'}, default/custom allocation, preservation and negative cases`,
    );
  }
  const files = [
    'docker-compose.yml',
    'docker-compose.private-alpha.yml',
    'docker-compose.private-alpha.proxy.yml',
  ];
  for (const key of [
    'HOI4_PROXY_EDGE_IPV4',
    'HOI4_PROXY_LINK_SUBNET',
    'HOI4_PROXY_LINK_DYNAMIC_RANGE',
  ])
    assert.throws(() => merged(files, { [key]: '' }));
  const integration = merged([...files, `${fixture}/compose.yml`]);
  validateProxy(integration);
  for (const service of Object.values(integration.services))
    assert(!service.ports?.length, 'Test must not publish ports');
  const stdinArgs = [__filename, '--stdin'];
  const accepted = execFileSync(process.execPath, stdinArgs, {
    input: JSON.stringify(integration),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  assert(accepted.startsWith('PASS supplied proxy boundary'));
  assert.throws(() =>
    execFileSync(process.execPath, stdinArgs, {
      input: '{}',
      stdio: ['pipe', 'pipe', 'pipe'],
    }),
  );
  console.log(
    'PASS required settings and isolated harness configuration (no published ports)',
  );
}
module.exports = {
  validateProxy,
  validatePreserved,
  fixtureEnvironment,
  root,
  fixture,
  verify,
  range,
};
if (require.main === module) {
  try {
    if (process.argv.length === 3 && process.argv[2] === '--stdin') {
      validateProxy(JSON.parse(readFileSync(0, 'utf8')));
      console.log(
        'PASS supplied proxy boundary; config/credentials suppressed (not a baseline/image comparison or host collision check)',
      );
    } else {
      assert.equal(process.argv.length, 2, 'Use no arguments or --stdin');
      verify();
    }
  } catch (error) {
    console.error(
      `FAIL proxy Compose validation (${error.code || error.name}); configuration output suppressed`,
    );
    process.exitCode = 1;
  }
}
