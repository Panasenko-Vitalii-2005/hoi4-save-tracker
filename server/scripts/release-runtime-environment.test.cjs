'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, image } = require('./release-test-fixture.cjs');
const { createTool, containerRecord, validateManifest, ReleaseError, hash } = require('./verify-release-plan.cjs');
const present = (value) => ({ present: true, value });
const absent = () => ({ present: false });
const ups = (f) => f.calls.filter((a) => a.includes('up'));
const runnable = (id) => image(`runnable:${id}`);
const equivalenceProfile = 'docker-empty-defaults-208edce-7115722-v1';
const actualPairs = {
  backend: ['sha256:208edce139700efad7f29710cf0cee9786f72e878845bb2200494f522d5c9086', 'sha256:76bb33d0cde8c1a68fa6b586cfea505ee4f7f3586ce06ede33d5639b745870ef'],
  frontend: ['sha256:7115722c96c3343fceb12a6e2271f99bba85a9611d1b6314432df380b1a7b645', 'sha256:4ac784388aace991e88e6ad6a5b4118fe290ad23a77ae4713f4a0eee03c4c89b'],
};
const defaultStates = {
  backend: { Labels: null, OnBuild: null, User: '', Volumes: null },
  frontend: { OnBuild: null, User: '', Volumes: null },
};

// Synthetic responses, not native Compose execution or production inspection.
function runtimeFixture(t, services = ['backend', 'frontend'], emptyDefaults = false) {
  const f = fixture(services);
  t.after(f.cleanup);
  if (emptyDefaults) {
    f.manifest.imageConfigEquivalence = equivalenceProfile;
    for (const [role, pair] of Object.entries(actualPairs)) {
      Object.assign(f.manifest.images[role], { previousImageId: pair[0], imageId: pair[1],
        previousReference: `fixture/${role}-old@${pair[0]}`, reference: `fixture/${role}-new@${pair[1]}` });
      const spec = f.manifest.images[role], c = f.containers[role];
      c.Image = spec.previousImageId; c.Config.Image = spec.previousReference;
      f.before.services[role].image = spec.previousReference;
      f.after.services[role].image = spec.reference;
      c.Config.Labels['com.docker.compose.config-hash'] = hash(f.before.services[role]);
    }
    f.refresh();
  }
  const configs = {};
  const oldEnv = {
    backend: ['PATH=/synthetic', 'NODE_VERSION=22.23.3'],
    frontend: ['PATH=/synthetic', 'NGINX_VERSION=1.28.3', 'ACME_VERSION=0.3.1', 'NJS_VERSION=0.9.6', 'NJS_RELEASE=1'],
  };
  const newEnv = {
    backend: ['PATH=/synthetic', 'NODE_VERSION=22.23.5'],
    frontend: ['PATH=/synthetic', 'NGINX_VERSION=1.30.6'],
  };
  const controls = { version: '5.5.1', afterUp: () => {}, rawImage: (_id, raw) => raw };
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
    if (emptyDefaults) Object.assign(configs[spec.imageId], defaultStates[role]);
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
        return controls.rawImage(result[0].Id, JSON.stringify(result));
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


function rejectEquivalence(t, mutate, code) {
  const f = runtimeFixture(t, undefined, true);
  mutate(f);
  assert.throws(() => f.tool.plan(f.manifest), { code });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
}
test('explicit empty-default profile preserves raw images and full lifecycle', (t) => {
  const f = runtimeFixture(t, undefined, true), configs = structuredClone(f.configs);
  const original = structuredClone(f.manifest.baselineContainers);
  const plan = f.tool.plan(f.manifest);
  assert.equal(f.tool.activate(f.manifest, plan.token).outcome, 'ACTIVATED');
  assert.equal(f.tool.activate(f.manifest, f.tool.plan(f.manifest).token).outcome, 'NO_OP');
  assert.equal(f.tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
  assert.equal(f.tool.rollback(f.manifest).outcome, 'NO_OP');
  assert.deepEqual(f.configs, configs);
  for (const role of ['backend', 'frontend'])
    assert.equal(containerRecord(f.containers[role]).configurationSha256, original[role].configurationSha256);
});
for (const [role, fields] of Object.entries(defaultStates))
  for (const [field, value] of Object.entries(fields)) {
    const alternatives = field === 'User' ? [null, 'root', '0', '1000', ' ', false] :
      field === 'OnBuild' ? [[], ['RUN unexpected'], {}, ''] : [{}, { unexpected: {} }, [], ''];
    for (const alternative of alternatives)
      test('empty-default profile rejects ' + role + '.' + field + ' candidate ' + JSON.stringify(alternative), (t) =>
        rejectEquivalence(t, (f) => {
          f.configs[f.manifest.images[role].imageId][field] = alternative;
        }, 'IMAGE_CONFIG_EQUIVALENCE_STATE'));
    test('empty-default profile rejects missing candidate ' + role + '.' + field, (t) =>
      rejectEquivalence(t, (f) => {
        delete f.configs[f.manifest.images[role].imageId][field];
      }, 'IMAGE_CONFIG_EQUIVALENCE_STATE'));
    test('empty-default profile rejects present previous ' + role + '.' + field, (t) =>
      rejectEquivalence(t, (f) => {
        f.configs[f.manifest.images[role].previousImageId][field] = value;
      }, 'IMAGE_CONFIG_EQUIVALENCE_STATE'));
  }
for (const [name, mutate, code] of [
  ['no opt-in', (f) => { delete f.manifest.imageConfigEquivalence; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['unknown profile', (f) => { f.manifest.imageConfigEquivalence += '-unknown'; }, 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL'],
  ['wrong pair', (f) => { f.manifest.images.backend.imageId = f.manifest.runtimeEnvironmentChanges.backend.imageId = image('other'); }, 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL'],
  ['wrong previous pair', (f) => { f.manifest.images.frontend.previousImageId = f.manifest.runtimeEnvironmentChanges.frontend.previousImageId = image('other'); }, 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL'],
  ['recovery profile', (f) => { f.manifest.compatibilityProfile = 'ubuntu-engine-29.1.3-compose-2.40.3'; delete f.manifest.runtimeEnvironmentChanges; }, 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL'],
  ['no Env approval', (f) => { delete f.manifest.runtimeEnvironmentChanges; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['other raw Labels shape', (f) => { f.configs[f.manifest.images.frontend.imageId].Labels = null; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['other raw Healthcheck shape', (f) => { f.configs[f.manifest.images.backend.imageId].Healthcheck = {}; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['other raw ExposedPorts shape', (f) => { f.configs[f.manifest.images.frontend.imageId].ExposedPorts = {}; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['unknown field', (f) => { f.configs[f.manifest.images.backend.imageId].FutureField = null; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['different command', (f) => { f.configs[f.manifest.images.backend.imageId].Cmd = ['unexpected']; }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['unapproved Env', (f) => { f.configs[f.manifest.images.backend.imageId].Env.push('OTHER=unexpected'); }, 'IMAGE_DEFAULT_CONFIG_CHANGE'],
  ['duplicate Env', (f) => { f.configs[f.manifest.images.backend.imageId].Env.push('NODE_VERSION=22.23.5'); }, 'IMAGE_DEFAULT_ENVIRONMENT'],
  ['Compose User override cannot hide nonempty image User', (f) => {
    f.configs[f.manifest.images.backend.imageId].User = '1000';
    f.before.services.backend.user = f.after.services.backend.user = '1000'; f.refresh();
  }, 'IMAGE_CONFIG_EQUIVALENCE_STATE'],
]) test('empty-default profile rejects ' + name + ' before mutation', (t) => rejectEquivalence(t, mutate, code));
test('empty-default profile requires both application services', (t) => {
  const f = runtimeFixture(t, ['backend'], true);
  assert.throws(() => validateManifest(f.manifest), { code: 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL' });
  assert.equal(ups(f).length, 0);
});
test('empty-default profile opt-in is included in approval token', (t) => {
  const f = runtimeFixture(t, undefined, true);
  const token = f.tool.plan(f.manifest).token;
  assert.notEqual(token, hash({ manifest: hash({ ...f.manifest, imageConfigEquivalence: undefined }),
    records: f.manifest.baselineContainers }));
  assert.throws(() => f.tool.activate(f.manifest, '0'.repeat(64)), { code: 'PLAN_APPROVAL_MISMATCH' });
  assert.equal(ups(f).length, 0);
});
test('empty-default profile preserves scoped health-failure rollback', (t) => {
  const f = runtimeFixture(t, undefined, true);
  f.controls.afterUp = (role, c) => {
    c.State.Health.Status = role === 'frontend' && c.Image === f.manifest.images.frontend.imageId ?
      'unhealthy' : 'healthy';
  };
  assert.equal(f.tool.activate(f.manifest, f.tool.plan(f.manifest).token).outcome, 'ROLLED_BACK');
  assert.deepEqual(ups(f).map((a) => a.at(-1)), ['backend', 'frontend', 'frontend', 'backend']);
});
test('empty-default profile does not bless runtime User drift', (t) => {
  const f = runtimeFixture(t, undefined, true);
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  const count = ups(f).length; f.containers.backend.Config.User = '1000';
  assert.throws(() => f.tool.plan(f.manifest), { code: 'BASELINE_RUNTIME_COMMAND' });
  assert.equal(ups(f).length, count);
});


// Tokens are inserted into raw CLI JSON, before the production parsing boundary.
function numericFixture(t, previous, candidate, nested = false) {
  const f = runtimeFixture(t, undefined, true), spec = f.manifest.images.backend;
  const oldMarker = '__RAW_CONFIG_PREVIOUS__', newMarker = '__RAW_CONFIG_CANDIDATE__';
  for (const [id, marker] of [[spec.previousImageId, oldMarker], [spec.imageId, newMarker]]) {
    if (nested) f.configs[id].NumericProbe = marker;
    else f.configs[id].Healthcheck = { Test: ['CMD', 'synthetic'], Interval: marker };
  }
  if (!nested) {
    for (const model of [f.before, f.after]) model.services.backend.healthcheck = { disable: true };
    f.containers.backend.Config.Healthcheck = { Test: ['NONE'] };
    delete f.containers.backend.State.Health;
    f.containers.backend.Config.Labels['com.docker.compose.config-hash'] = hash(f.before.services.backend);
    f.manifest.baselineContainers.backend = containerRecord(f.containers.backend);
    f.refresh();
  }
  f.controls.rawImage = (id, raw) => id === spec.previousImageId ?
    raw.replace(JSON.stringify(oldMarker), previous) : id === spec.imageId ?
      raw.replace(JSON.stringify(newMarker), candidate) : raw;
  return f;
}
function rejectNumeric(t, previous, candidate, code = 'IMAGE_CONFIG_NUMBER_UNSUPPORTED', nested = false) {
  const f = numericFixture(t, previous, candidate, nested);
  assert.throws(() => f.tool.plan(f.manifest), (error) => {
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    assert(!error.message.includes('must-not-be-logged'));
    return true;
  });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
}
for (const [name, previous, candidate] of [
  ['review reproduction', '9007199254740992', '9007199254740993'],
  ['review reproduction reverse', '9007199254740993', '9007199254740992'],
  ['equal large integers', '9007199254740993', '9007199254740993'],
  ['negative large integers', '-9007199254740992', '-9007199254740993'],
  ['equal negative large integers', '-9007199254740993', '-9007199254740993'],
  ['apparently safe fractional round-to-one', '1', '1.0000000000000001'],
  ['fractional round-to-one reverse', '1.0000000000000001', '1'],
  ['two fractions rounding to one', '1.00000000000000001', '1.00000000000000002'],
  ['fraction rounds down to safe integer', '9007199254740991', '9007199254740991.1'],
  ['fraction rounds up to safe integer', '1', '0.99999999999999999'],
  ['fraction rounds to two', '2', '1.99999999999999999'],
  ['equal ordinary fractions unsupported', '0.5', '0.5'],
  ['exact decimal alias unsupported', '1', '1.0'],
  ['fraction zero alias unsupported', '0', '0.0'],
  ['large exponent', '9007199254740992', '9.007199254740993e15'],
  ['equal large exponents', '9.007199254740993e15', '9.007199254740993e15'],
  ['safe exact exponent alias unsupported', '1000', '1e3'],
  ['positive exponent sign unsupported', '1000', '1E+3'],
  ['fractional exponent underflow', '0', '1e-4000'],
  ['negative fractional exponent underflow', '0', '-1e-4000'],
  ['exponent overflow', '1', '1e4000'],
  ['negative zero', '0', '-0'],
]) test('raw Config numeric boundary rejects ' + name + ' before mutation', (t) =>
  rejectNumeric(t, previous, candidate));

for (const token of ['0', '1', '10000000000', '9007199254740991'])
  test('raw Config numeric boundary accepts exact safe integer ' + token, (t) => {
    const f = numericFixture(t, token, token);
    assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
    assert.equal(ups(f).length, 0);
  });
test('safe integer difference remains an unauthorized Config change', (t) =>
  rejectNumeric(t, '1', '2', 'IMAGE_DEFAULT_CONFIG_CHANGE'));
test('minimum safe negative integer is preserved in nested Config data', (t) => {
  const f = numericFixture(t, '-9007199254740991', '-9007199254740991', true);
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
  assert.equal(ups(f).length, 0);
});
for (const token of [
  '{"items":[0,{"nested":9007199254740993}]}',
  '[0,{"nested":[1,1.0000000000000001]}]',
  '{"nested":{"count":1e-4000}}',
]) test('raw Config rejects unsupported numbers in nested values ' + token, (t) =>
  rejectNumeric(t, token, token, 'IMAGE_CONFIG_NUMBER_UNSUPPORTED', true));
test('escaped Config and nested property names cannot evade the numeric check', (t) => {
  const f = numericFixture(t, '{"\\u0076alue":1}', '{"\\u0076alue":1.0000000000000001}', true);
  const original = f.controls.rawImage;
  f.controls.rawImage = (id, raw) => original(id, raw).replace('"Config":', '"\\u0043onfig":');
  assert.throws(() => f.tool.plan(f.manifest), { code: 'IMAGE_CONFIG_NUMBER_UNSUPPORTED' });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
});
test('numeric-looking strings, escaped quotes/backslashes and property names are ordinary data', (t) => {
  const text = JSON.stringify({
    integer: '9007199254740993', fractional: '1.0000000000000001', exponent: '1e4000',
    quoted: 'escaped quote " then number 9007199254740993 and backslash \\',
    jsonText: '{"Interval":9007199254740993,"exponent":1e4000}',
    '1e4000': [{ value: 1, source: '9007199254740993' }, '-0', '0.5'],
  });
  const f = numericFixture(t, text, text, true);
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
  assert.equal(ups(f).length, 0);
});
test('escaped numeric-looking string contents are not parsed as numbers', (t) => {
  const f = numericFixture(t, '"\\u0031e4000"', '"1e4000"', true);
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
  assert.equal(ups(f).length, 0);
});
for (const token of ['true', 'null', '"1"', '[]', '{}'])
  test('unexpected numeric value type remains rejected: ' + token, (t) =>
    rejectNumeric(t, '1', token, 'IMAGE_DEFAULT_CONFIG_CHANGE'));
for (const token of [
  '01', '+1', '1.', '.1', '1e', '1e+', 'NaN', 'Infinity', '-Infinity',
  '[1,]', '{"x":1,}', '"unterminated', '{"must-not-be-logged":',
]) test('malformed raw Config JSON fails closed: ' + token, (t) =>
  rejectNumeric(t, '1', token, 'IMAGE_CONFIG_JSON'));

test('unprotected image metadata retains historical numeric handling', (t) => {
  const f = numericFixture(t, '1', '1');
  const original = f.controls.rawImage;
  f.controls.rawImage = (id, raw) => original(id, raw).replace('"Config":', '"Size":1e4000,"Config":');
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
  assert.equal(ups(f).length, 0);
});
test('numeric protection is independent of empty-default opt-in', (t) => {
  const f = numericFixture(t, '9007199254740992', '9007199254740993');
  delete f.manifest.imageConfigEquivalence;
  assert.throws(() => f.tool.plan(f.manifest), { code: 'IMAGE_CONFIG_NUMBER_UNSUPPORTED' });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
});
test('missing native numeric token provenance fails closed instead of trusting a rounded Number', (t) => {
  const f = numericFixture(t, '1', '1');
  const original = JSON.parse;
  JSON.parse = (raw, reviver) => reviver ? original(raw, function (key, value) {
    return reviver.call(this, key, value); // Simulate an older engine with no context.source.
  }) : original(raw);
  try {
    assert.throws(() => f.tool.plan(f.manifest), { code: 'IMAGE_CONFIG_NUMBER_SOURCE_REQUIRED' });
    assert.equal(ups(f).length, 0);
    assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
  } finally {
    JSON.parse = original;
  }
});
