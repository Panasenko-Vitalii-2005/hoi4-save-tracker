'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, image } = require('./release-test-fixture.cjs');
const { createTool, containerRecord, validateManifest, ReleaseError } = require('./verify-release-plan.cjs');
const present = (value) => ({ present: true, value });
const absent = () => ({ present: false });
const ups = (f) => f.calls.filter((a) => a.includes('up'));
const runnable = (id) => image(`runnable:${id}`);

// Synthetic responses, not native Compose execution or production inspection.
function runtimeFixture(t, services = ['backend', 'frontend']) {
  const f = fixture(services);
  t.after(f.cleanup);
  const configs = {};
  const oldEnv = {
    backend: ['PATH=/synthetic', 'NODE_VERSION=22.23.3'],
    frontend: ['PATH=/synthetic', 'NGINX_VERSION=1.28.3', 'ACME_VERSION=0.3.1', 'NJS_VERSION=0.9.6', 'NJS_RELEASE=1'],
  };
  const newEnv = {
    backend: ['PATH=/synthetic', 'NODE_VERSION=22.23.5'],
    frontend: ['PATH=/synthetic', 'NGINX_VERSION=1.30.6'],
  };
  const controls = { version: '5.5.1', afterUp: () => {} };
  const changes = {
    backend: [{ key: 'NODE_VERSION', before: present('22.23.3'), after: present('22.23.5') }],
    frontend: [
      { key: 'NGINX_VERSION', before: present('1.28.3'), after: present('1.30.6') },
      ...['ACME_VERSION', 'NJS_VERSION', 'NJS_RELEASE'].map((key, i) => ({
        key, before: present(['0.3.1', '0.9.6', '1'][i]), after: absent(),
      })),
    ],
  };
  f.manifest.runtimeEnvironmentChanges = {};
  function creator(c) {
    c.Config.Labels['com.docker.compose.version'] = controls.version;
    c.Config.Labels['com.docker.compose.image'] = runnable(c.Image);
    c.ImageManifestDescriptor = { digest: runnable(c.Image), platform: { os: 'linux', architecture: 'amd64' } };
  }
  for (const role of ['backend', 'frontend']) {
    const spec = f.manifest.images[role], c = f.containers[role];
    configs[spec.previousImageId] = { Cmd: ['fixture'], Env: [...oldEnv[role]] };
    configs[spec.imageId] = { Cmd: ['fixture'], Env: [...(services.includes(role) ? newEnv[role] : oldEnv[role])] };
    c.Config.Env.push(...oldEnv[role]);
    creator(c);
    f.manifest.baselineContainers[role] = containerRecord(c);
    if (services.includes(role)) f.manifest.runtimeEnvironmentChanges[role] = {
      previousImageId: spec.previousImageId, imageId: spec.imageId, changes: structuredClone(changes[role]),
    };
  }
  const tool = createTool({
    locks: (_m, work) => {
      if (f.faults.lockBusy) throw new ReleaseError('LOCK_BLOCKED');
      return work();
    },
    docker: (m, args, ...rest) => {
      if (args[0] === 'compose' && args[1] === 'version') {
        f.calls.push(args);
        return controls.version;
      }
      if (args[0] === 'image') {
        const result = JSON.parse(f.docker(m, args, ...rest));
        result[0].Config = structuredClone(configs[result[0].Id]);
        return JSON.stringify(result);
      }
      try { return f.docker(m, args, ...rest); }
      finally {
        if (args.includes('up')) {
          const role = args.at(-1), c = f.containers[role];
          const env = Object.fromEntries(configs[c.Image].Env.map((v) => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]));
          Object.assign(env, f.before.services[role].environment);
          c.Config.Env = Object.entries(env).map(([k, v]) => `${k}=${v}`);
          creator(c);
          controls.afterUp(role, c);
        }
      }
    },
    imageEvidence: (m, id) => ({
      apiVersion: '1.56', daemon: { ID: m.docker.daemonId, OSType: 'linux', Architecture: 'amd64' },
      image: { Id: id, Os: 'linux', Architecture: 'amd64', Manifests: [
        { ID: runnable(id), Kind: 'image', Available: true, Descriptor: { digest: runnable(id) }, ImageData: { Platform: { os: 'linux', architecture: 'amd64' } } },
        { ID: image('attestation'), Kind: 'attestation', Available: true },
      ] },
    }),
  });
  return { ...f, tool, configs, controls };
}
function rejectPlan(t, change, code) {
  const f = runtimeFixture(t);
  change(f);
  assert.throws(() => f.tool.plan(f.manifest), { code });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
}

test('exact metadata approvals preserve raw receipts through plan/activate/no-op/rollback', (t) => {
  const f = runtimeFixture(t), before = structuredClone(f.manifest.baselineContainers);
  const plan = f.tool.plan(f.manifest);
  assert.deepEqual(plan.changes, ['backend', 'frontend']);
  assert.equal(ups(f).length, 0);
  assert.equal(f.tool.activate(f.manifest, plan.token).outcome, 'ACTIVATED');
  const receipt = JSON.parse(fs.readFileSync(path.join(f.manifest.stateDirectory, `${f.manifest.releaseId}.json`)));
  for (const role of ['backend', 'frontend']) {
    assert.deepEqual(receipt.currentRecords[role], containerRecord(f.containers[role]));
    assert.notEqual(receipt.currentRecords[role].configurationSha256, before[role].configurationSha256);
  }
  assert.equal(f.tool.activate(f.manifest, f.tool.plan(f.manifest).token).outcome, 'NO_OP');
  assert.equal(f.tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
  assert.equal(f.tool.rollback(f.manifest).outcome, 'NO_OP');
  for (const role of ['backend', 'frontend']) assert.equal(containerRecord(f.containers[role]).configurationSha256, before[role].configurationSha256);
  assert.deepEqual(f.manifest.baselineContainers, before);
});

for (const [name, change, code] of [
  ['absent approval', (f) => { delete f.manifest.runtimeEnvironmentChanges; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['wrong before', (f) => { f.manifest.runtimeEnvironmentChanges.backend.changes[0].before.value = '22.23.4'; }, 'RUNTIME_ENVIRONMENT_CHANGE'],
  ['wrong after', (f) => { f.manifest.runtimeEnvironmentChanges.backend.changes[0].after.value = '22.23.6'; }, 'RUNTIME_ENVIRONMENT_CHANGE'],
  ['absence is not empty', (f) => { f.configs[f.manifest.images.frontend.imageId].Env.push('NJS_VERSION='); }, 'RUNTIME_ENVIRONMENT_CHANGE'],
  ['undeclared version change', (f) => { f.manifest.runtimeEnvironmentChanges.frontend.changes.pop(); }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['unrelated environment', (f) => { f.configs[f.manifest.images.backend.imageId].Env.push('UNAPPROVED=must-not-be-logged'); }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['duplicate image Env', (f) => { f.configs[f.manifest.images.backend.imageId].Env.push('NODE_VERSION=22.23.5'); }, 'IMAGE_DEFAULT_ENVIRONMENT'],
  ['duplicate previous Env', (f) => { f.configs[f.manifest.images.backend.previousImageId].Env.push('NODE_VERSION=22.23.3'); }, 'IMAGE_DEFAULT_ENVIRONMENT'],
  ['Compose override shadowing', (f) => { for (const c of [f.before, f.after]) c.services.backend.environment.NODE_VERSION = '22.23.5'; f.refresh(); }, 'RUNTIME_ENVIRONMENT_OVERRIDE'],
  ['creator version mismatch', (f) => { f.containers.backend.Config.Labels['com.docker.compose.version'] = '5.6.0'; }, 'COMPOSE_CREATOR_EVIDENCE'],
  ['creator hash mismatch', (f) => { f.containers.backend.Config.Labels['com.docker.compose.config-hash'] = '0'.repeat(64); }, 'BASELINE_COMPOSE_IDENTITY'],
  ['creator index substitution', (f) => { f.containers.backend.Config.Labels['com.docker.compose.image'] = f.containers.backend.Image; }, 'COMPOSE_CREATOR_EVIDENCE'],
  ['missing image', (f) => { f.faults.missingImage = true; }, 'DOCKER_COMMAND_FAILED'],
  ['wrong image', (f) => { f.faults.wrongImage = true; }, 'IMAGE_ID_MISMATCH'],
  ['service environment mutation', (f) => { f.after.services.backend.environment.EXTRA = '1'; f.refresh(); }, 'UNAUTHORIZED_CONFIG_CHANGE'],
]) test(`approved runtime delta rejects ${name} before mutation`, (t) => rejectPlan(t, change, code));

for (const key of ['PATH', 'NODE_OPTIONS', 'NODE_ENV', 'DATABASE_URL', 'HOI4_TRUSTED_PROXY_CIDRS', '__proto__'])
  test(`approval cannot authorize ${key}`, (t) => rejectPlan(t, (f) => {
    f.manifest.runtimeEnvironmentChanges.backend.changes[0].key = key;
  }, 'RUNTIME_ENVIRONMENT_APPROVAL'));

for (const [name, mutate] of [
  ['empty approvals', (a, f) => { f.manifest.runtimeEnvironmentChanges = {}; }],
  ['unknown service', (a, f) => { f.manifest.runtimeEnvironmentChanges.edge = a; }],
  ['wrong previous identity', (a) => { a.previousImageId = image('other'); }],
  ['wrong candidate identity', (a) => { a.imageId = image('other'); }],
  ['empty changes', (a) => { a.changes = []; }],
  ['duplicate keys', (_a, f) => { const c = f.manifest.runtimeEnvironmentChanges.frontend.changes; c[1] = structuredClone(c[0]); }],
  ['extra approval field', (a) => { a.allowAnything = true; }],
  ['extra state field', (a) => { a.changes[0].after.extra = '1'; }],
  ['absent state carrying value', (a) => { a.changes[0].after = { present: false, value: '' }; }],
  ['nonboolean presence', (a) => { a.changes[0].after.present = 'true'; }],
  ['identical states', (a) => { a.changes[0].after = structuredClone(a.changes[0].before); }],
  ['whitespace version', (a) => { a.changes[0].after.value = '22.23.5\n'; }],
  ['oversized value', (a) => { a.changes[0].after.value = '1'.repeat(65); }],
  ['arbitrary text', (a) => { a.changes[0].after.value = 'must-not-be-logged'; }],
]) test(`runtime approval schema rejects ${name}`, (t) => rejectPlan(t, (f) => mutate(f.manifest.runtimeEnvironmentChanges.backend, f), 'RUNTIME_ENVIRONMENT_APPROVAL'));

for (const field of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'StopSignal', 'Healthcheck', 'Labels', 'Volumes', 'ExposedPorts'])
  test(`runtime approval never permits image ${field} drift`, (t) => rejectPlan(t, (f) => {
    const c = f.configs[f.manifest.images.backend.imageId];
    c[field] = field === 'Cmd' || field === 'Entrypoint' ? ['unexpected'] : field === 'Healthcheck' ? { Test: ['CMD', 'false'] } : field === 'Labels' || field === 'Volumes' || field === 'ExposedPorts' ? { unapproved: {} } : 'unexpected';
  }, 'IMAGE_DEFAULT_CONFIG_CHANGE'));

for (const version of ['5.5.0', '5.5.2', '5.6.1', '5.7.0'])
  test(`runtime approval cannot authorize unreviewed Compose ${version}`, (t) => rejectPlan(t, (f) => {
    f.controls.version = version;
    for (const role of ['backend', 'frontend']) f.containers[role].Config.Labels['com.docker.compose.version'] = version;
  }, 'COMPOSE_CREATOR_EVIDENCE'));

test('approval is included in plan token and cannot be changed before activation', (t) => {
  const f = runtimeFixture(t), token = f.tool.plan(f.manifest).token;
  f.manifest.runtimeEnvironmentChanges.backend.changes[0].after.value = '22.23.6';
  f.configs[f.manifest.images.backend.imageId].Env[1] = 'NODE_VERSION=22.23.6';
  assert.throws(() => f.tool.activate(f.manifest, token), { code: 'PLAN_APPROVAL_MISMATCH' });
  assert.equal(ups(f).length, 0);
});
test('partial rollout health failure rolls back attempted services and raw version state', (t) => {
  const f = runtimeFixture(t), original = structuredClone(f.manifest.baselineContainers);
  f.controls.afterUp = (role, c) => {
    if (role === 'frontend' && c.Image === f.manifest.images.frontend.imageId) c.State.Health.Status = 'unhealthy';
    else c.State.Health.Status = 'healthy';
  };
  const result = f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  assert.equal(result.outcome, 'ROLLED_BACK'); assert.equal(result.activationFailed, true);
  assert.deepEqual(ups(f).map((a) => a.at(-1)), ['backend', 'frontend', 'frontend', 'backend']);
  for (const role of ['backend', 'frontend']) assert.equal(containerRecord(f.containers[role]).configurationSha256, original[role].configurationSha256);
});
test('completed Docker failure retains scoped rollback with runtime approval', (t) => {
  const f = runtimeFixture(t); f.faults.failedActivations = 1;
  const result = f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  assert.equal(result.outcome, 'ROLLED_BACK'); assert.equal(result.activationFailed, true);
  assert.deepEqual(ups(f).map((a) => a.at(-1)), ['backend', 'backend']);
});
for (const [name, mutate, code] of [
  ['authorized metadata wrong at runtime', (f) => { f.containers.backend.Config.Env = f.containers.backend.Config.Env.map((v) => v.startsWith('NODE_VERSION=') ? 'NODE_VERSION=22.23.6' : v); }, 'BASELINE_RUNTIME_ENVIRONMENT'],
  ['unexpected runtime environment', (f) => { f.containers.backend.Config.Env.push('UNEXPECTED=1'); }, 'BASELINE_RUNTIME_ENVIRONMENT'],
  ['duplicate runtime Env', (f) => { f.containers.backend.Config.Env.push('NODE_VERSION=22.23.5'); }, 'RUNTIME_ENVIRONMENT'],
  ['HostConfig', (f) => { f.containers.backend.HostConfig.Memory = 100; }, 'BASELINE_RUNTIME_HOST_CONFIG'],
]) test(`post-activation ${name} drift is rejected without another mutation`, (t) => {
  const f = runtimeFixture(t);f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  const count = ups(f).length;mutate(f);
  assert.throws(() => f.tool.plan(f.manifest), { code }); assert.equal(ups(f).length, count);
  assert.throws(() => f.tool.rollback(f.manifest), { code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED' });
  assert.equal(ups(f).length, count);
});
test('approval cannot be attached to a service outside authorized recreation set', (t) => {
  const f = runtimeFixture(t, ['backend']);
  f.manifest.runtimeEnvironmentChanges.frontend = { previousImageId: image('a'), imageId: image('b'), changes: [] };
  assert.throws(() => validateManifest(f.manifest), { code: 'RUNTIME_ENVIRONMENT_APPROVAL' });
  assert.equal(ups(f).length, 0);
});
test('Compose cannot hide unrelated image Env changes behind an unchanged override', (t) => rejectPlan(t, (f) => {
  f.configs[f.manifest.images.backend.previousImageId].Env.push('PORT=3001');
  f.configs[f.manifest.images.backend.imageId].Env.push('PORT=9999');
  for (const c of [f.before, f.after]) c.services.backend.environment.PORT = '3001';
  f.refresh();
}, 'IMAGE_DEFAULT_CONFIG_CHANGE'));
test('Compose cannot hide image command changes while metadata approval is active', (t) => rejectPlan(t, (f) => {
  f.configs[f.manifest.images.backend.imageId].Cmd = ['unexpected'];
  for (const c of [f.before, f.after]) c.services.backend.command = ['fixture'];
  f.refresh();
}, 'IMAGE_DEFAULT_CONFIG_CHANGE'));
test('old raw fingerprint cannot bless wrong approved metadata in an attempted candidate', (t) => {
  const f = runtimeFixture(t);
  f.controls.afterUp = (role, c) => {
    if (role === 'backend' && c.Image === f.manifest.images.backend.imageId)
      c.Config.Env = c.Config.Env.map((v) => v.startsWith('NODE_VERSION=') ? 'NODE_VERSION=22.23.3' : v);
  };
  assert.throws(() => f.tool.activate(f.manifest, f.tool.plan(f.manifest).token), { code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED' });
  assert.deepEqual(ups(f).map((a) => a.at(-1)), ['backend']);
});
test('identities cannot be rebound to approve a transition for different images', (t) => rejectPlan(t, (f) => {
  f.manifest.images.backend.imageId = image('replacement');
  f.after.services.backend.image = f.manifest.images.backend.reference = `fixture/replacement@${image('replacement')}`;
  f.refresh();
}, 'RUNTIME_ENVIRONMENT_APPROVAL'));
test('explicit absent-to-present metadata preserves absence on rollback', (t) => {
  const f = runtimeFixture(t, ['backend']), spec = f.manifest.images.backend;
  f.configs[spec.previousImageId].Env = ['PATH=/synthetic'];
  f.containers.backend.Config.Env = f.containers.backend.Config.Env.filter((v) => !v.startsWith('NODE_VERSION='));
  f.manifest.baselineContainers.backend = containerRecord(f.containers.backend);
  f.manifest.runtimeEnvironmentChanges.backend.changes[0].before = absent();
  assert.equal(f.tool.activate(f.manifest, f.tool.plan(f.manifest).token).outcome, 'ACTIVATED');
  assert.equal(f.tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
  assert.equal(f.containers.backend.Config.Env.some((v) => v.startsWith('NODE_VERSION=')), false);
});
for (const [name, change] of [
  ['unrelated Env', (c) => { c.Config.Env.push('UNEXPECTED=must-not-be-logged'); }],
  ['HostConfig', (c) => { c.HostConfig.Memory = 100; }],
]) test(`attempted candidate with ${name} drift cannot be blessed by metadata approval`, (t) => {
  const f = runtimeFixture(t);
  f.controls.afterUp = (_role, c) => change(c);
  assert.throws(() => f.tool.activate(f.manifest, f.tool.plan(f.manifest).token), { code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED' });
  assert.equal(ups(f).length, 1);
});
test('runtime approval never bypasses a contended operation lock', (t) => {
  const f = runtimeFixture(t), token = f.tool.plan(f.manifest).token;
  f.faults.lockBusy = true;
  assert.throws(() => f.tool.activate(f.manifest, token), { code: 'LOCK_BLOCKED' });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
});
test('runtime approval cannot be enabled for the pinned recovery profile', (t) => {
  const f = runtimeFixture(t);
  f.manifest.compatibilityProfile = 'ubuntu-engine-29.1.3-compose-2.40.3';
  assert.throws(() => validateManifest(f.manifest), { code: 'RUNTIME_ENVIRONMENT_APPROVAL' });
  assert.equal(ups(f).length, 0);
});
