/* Explicit opt-in, local Docker only. Never removes containers/networks/volumes. */
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const {
  fixtureEnvironment,
  root,
  fixture,
  validateProxy,
  range,
} = require('./verify-trusted-proxy-compose.cjs');
const project = `hoi4-proxy-test-${randomUUID().slice(0, 8)}`;
const services = ['backend', 'frontend', 'edge', 'client_a', 'client_b'];
const environment = fixtureEnvironment();
const testAllocation = {
  HOI4_PROXY_LINK_SUBNET: process.env.HOI4_PROXY_TEST_LINK_SUBNET,
  HOI4_PROXY_LINK_DYNAMIC_RANGE: process.env.HOI4_PROXY_TEST_LINK_DYNAMIC_RANGE,
  HOI4_PROXY_EDGE_IPV4: process.env.HOI4_PROXY_TEST_EDGE_IPV4,
};
let phase = 'preflight';
function docker(args, timeout = 30000) {
  return execFileSync('docker', args, {
    env: environment,
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function compose(proxy, args) {
  return docker(
    [
      'compose',
      '--project-directory',
      root,
      '--project-name',
      project,
      '--env-file',
      resolve(root, 'server/src/analyze/fixtures/capacity-compose.env'),
      '-f',
      resolve(root, 'docker-compose.yml'),
      '-f',
      resolve(root, 'docker-compose.private-alpha.yml'),
      ...(proxy
        ? ['-f', resolve(root, 'docker-compose.private-alpha.proxy.yml')]
        : []),
      '-f',
      resolve(root, fixture, 'compose.yml'),
      ...args,
    ],
    120000,
  );
}
function assertLocalDaemon() {
  const endpoint =
    process.env.DOCKER_HOST ||
    JSON.parse(
      docker([
        'context',
        'inspect',
        '--format',
        '{{json .Endpoints.docker.Host}}',
      ]),
    );
  assert(
    /^(unix:\/\/|npipe:\/\/)/.test(endpoint),
    'Refusing non-local Docker endpoint',
  );
  docker(['version', '--format', '{{.Server.Version}}']);
}
function ownedContainers() {
  const ids = docker([
    'ps',
    '--all',
    '--quiet',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ])
    .split(/\s+/)
    .filter(Boolean);
  for (const id of ids) {
    const label = docker([
      'inspect',
      '--format',
      '{{index .Config.Labels "com.docker.compose.project"}}',
      id,
    ]);
    assert.equal(label, project);
  }
  return ids;
}
function network(name) {
  const ids = docker([
    'network',
    'ls',
    '--quiet',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--filter',
    `label=com.docker.compose.network=${name}`,
  ])
    .split(/\s+/)
    .filter(Boolean);
  assert.equal(ids.length, 1);
  const [value] = JSON.parse(docker(['network', 'inspect', ids[0]]));
  return {
    Id: value.Id,
    IPAM: value.IPAM,
    Internal: value.Internal,
    Driver: value.Driver,
    Options: value.Options,
  };
}
function edgeAddress() {
  const id = compose(true, ['ps', '--quiet', 'edge']);
  const [value] = JSON.parse(docker(['inspect', id]));
  assert.equal(value.Config.Labels['com.docker.compose.project'], project);
  return value.NetworkSettings.Networks[`${project}_proxy_link`].IPAddress;
}
function client(name, scenario) {
  ownedContainers();
  const certificate = compose(true, [
    'exec',
    '-T',
    'edge',
    'cat',
    '/data/caddy/pki/authorities/local/root.crt',
  ]);
  assert(certificate.startsWith('-----BEGIN CERTIFICATE-----'));
  console.log(
    compose(true, [
      'exec',
      '-T',
      '--env',
      `HOI4_PROXY_TEST_CA=${Buffer.from(certificate).toString('base64')}`,
      name,
      'node',
      '/fixture/client.cjs',
      scenario,
    ]),
  );
}
async function ready() {
  const deadline = Date.now() + 45000;
  while (true) {
    try {
      client('client_a', 'identity');
      return;
    } catch {
      if (Date.now() >= deadline)
        throw new Error('Isolated proxy readiness timed out');
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--run') {
    console.log(
      'NOT EXECUTED: opt in with node server/scripts/test-trusted-proxy-docker.cjs --run',
    );
    process.exitCode = 2;
    return;
  }
  try {
    assertLocalDaemon();
  } catch {
    console.log(
      'NOT EXECUTED: local Docker daemon unavailable or endpoint is not local',
    );
    process.exitCode = 2;
    return;
  }
  if (Object.values(testAllocation).some((value) => value !== undefined)) {
    assert(
      Object.values(testAllocation).every((value) => value?.trim()),
      'Supply all three test-only allocation settings',
    );
    Object.assign(environment, testAllocation);
  }
  assert(
    existsSync(resolve(root, 'server/dist/src/http-security.js')),
    'Build backend first',
  );
  for (const image of [
    'node:22-alpine',
    'nginx:1.28-alpine',
    'caddy:2.10-alpine',
  ])
    docker(['image', 'inspect', image]); // No automatic pulls or builds.
  const existing = docker(['network', 'ls', '--quiet'])
    .split(/\s+/)
    .filter(Boolean);
  const selected = range(environment.HOI4_PROXY_LINK_SUBNET);
  if (existing.length)
    for (const value of JSON.parse(docker(['network', 'inspect', ...existing])))
      for (const allocation of value.IPAM.Config || [])
        if (allocation.Subnet?.includes('.')) {
          const candidate = range(allocation.Subnet);
          assert(
            selected[1] < candidate[0] || candidate[1] < selected[0],
            'Fixture subnet overlaps an existing Docker network; stop, do not remove it',
          );
        }
  assert.equal(ownedContainers().length, 0, 'Fresh isolated project required');
  const config = JSON.parse(compose(true, ['config', '--format', 'json']));
  validateProxy(config);
  for (const value of Object.values(config.services))
    assert(!value.ports?.length);
  let created = false;
  try {
    created = true;
    phase = 'fixture startup';
    // A stopped, project-labelled test hasher is retained rather than deleted.
    environment.HOI4_PROXY_TEST_PASSWORD_HASH = compose(false, [
      'run',
      '--no-deps',
      '--pull',
      'never',
      'hasher',
    ]);
    assert(
      /^\$2[aby]\$/.test(environment.HOI4_PROXY_TEST_PASSWORD_HASH),
      'Invalid fixture bcrypt output',
    );
    compose(false, [
      'up',
      '-d',
      '--no-deps',
      '--no-build',
      '--pull',
      'never',
      ...services,
    ]);
    const original = {
      application: network('application'),
      database: network('database'),
    };
    ownedContainers();
    compose(true, [
      'up',
      '-d',
      '--no-deps',
      '--no-build',
      '--pull',
      'never',
      'backend',
      'edge',
    ]);
    await ready();
    assert.equal(edgeAddress(), environment.HOI4_PROXY_EDGE_IPV4);
    const link = network('proxy_link');
    phase = 'client A IP bucket';
    client('client_a', 'first-bucket');
    phase = 'client B/direct shared IP bucket';
    client('client_b', 'second-bucket');
    phase = 'authentication and CSRF';
    client('client_b', 'auth');
    for (const service of ['edge', 'backend']) {
      phase = `${service} recreation`;
      ownedContainers();
      const previousContainer = compose(true, ['ps', '--quiet', service]);
      compose(true, [
        'up',
        '-d',
        '--no-deps',
        '--no-build',
        '--pull',
        'never',
        '--force-recreate',
        service,
      ]);
      await ready();
      assert.notEqual(
        compose(true, ['ps', '--quiet', service]),
        previousContainer,
      );
      assert.equal(edgeAddress(), environment.HOI4_PROXY_EDGE_IPV4);
      assert.deepEqual(network('proxy_link'), link);
      for (const name of ['application', 'database'])
        assert.deepEqual(network(name), original[name]);
      client('client_b', 'identity');
      console.log(
        `PASS isolated ${service} recreation; original networks unchanged`,
      );
    }
    console.log(
      'PASS isolated proxy integration (test auth double; no PostgreSQL)',
    );
  } finally {
    if (created) {
      ownedContainers();
      compose(true, ['stop', ...services]);
      console.log(
        `Stopped isolated project ${project}; resources retained for inspection, no deletion/pruning performed`,
      );
    }
  }
}
main().catch(() => {
  console.error(
    `FAIL isolated proxy integration (${phase}); raw Docker output suppressed`,
  );
  process.exitCode = 1;
});
