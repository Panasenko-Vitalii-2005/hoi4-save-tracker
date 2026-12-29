'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { fixture, id, image } = require('./release-test-fixture.cjs');
const {createFinalizer} = require('./finalize-deployed-release.cjs');
const {createExecutor} = require('./controlled-backend-rollback.cjs');
const {
  validateManifest,
  createTool,
  ReleaseError,
  sanitizedEnvironment,
  hash,
  containerRecord,
  baselineRuntimeFingerprint,
  matchesBaselineRuntimeFingerprint,
  fencePath,
  feedGuardRecord,
  volumeFingerprint,
} = require('./verify-release-plan.cjs');
const upCalls = (f) => f.calls.filter((c) => c.includes('up'));
function use(t, services) {
  const f = fixture(services);
  t.after(f.cleanup);
  return f;
}
function rejectsPlan(t, mutate, code) {
  const f = use(t);
  mutate(f);
  assert.throws(
    () => f.tool.plan(f.manifest),
    code ? { message: code } : undefined,
  );
  assert.equal(upCalls(f).length, 0);
}
test('read-only plan validates five ordered files and emits no receipt', (t) => {
  const f = use(t);
  const p = f.tool.plan(f.manifest);
  assert.deepEqual(p.changes, ['backend']);
  assert.match(p.token, /^[a-f0-9]{64}$/);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
});

const DEPENDENCY_LABEL = 'com.docker.compose.depends_on';
const VERSION_LABEL = 'com.docker.compose.version';
function scopedComposeFixture(t, f = use(t, ['backend', 'frontend'])) {
  const dependencies = {
    backend: { migrate: { condition: 'service_completed_successfully', required: true } },
    frontend: { backend: { condition: 'service_healthy', required: true } },
  };
  for (const [name, dependsOn] of Object.entries(dependencies)) {
    f.before.services[name].depends_on = dependsOn;
    f.after.services[name].depends_on = structuredClone(dependsOn);
    Object.assign(f.containers[name].Config.Labels, {
      [VERSION_LABEL]: '5.5.1',
      [DEPENDENCY_LABEL]: name === 'backend' ? '' : 'backend:service_healthy:false',
      'com.docker.compose.config-hash': hash(f.before.services[name]),
    });
  }
  f.refresh();
  f.manifest.composeNoDeps = {
    version: '5.5.1',
    baseline: {
      backend: {
        containerId: f.containers.backend.Id,
        dependsOnSha256: hash(dependencies.backend),
        evidence: 'fixture/recorded-backend-scoped-create',
      },
    },
  };
  let cliVersion = '5.5.1';
  f.setComposeVersion = (version) => { cliVersion = version; };
  f.toolOptions = {
    locks: (_m, operation) => operation(),
    docker: (m, args, timeout, input) => {
      if (args[0] === 'ps' && args.includes('label=com.docker.compose.service=backend') &&
          f.faults.failBackendAttemptRead) {
        f.faults.failBackendAttemptRead = false;
        throw new ReleaseError('DOCKER_COMMAND_FAILED');
      }
      if (args.includes('up')) {
        if (f.faults.uncertainFrontend && args.at(-1) === 'frontend')
          throw new ReleaseError('DOCKER_OPERATION_INDETERMINATE');
        f.containers[args.at(-1)].Config.Labels[DEPENDENCY_LABEL] = '';
      }
      try {
        const result = f.docker(m, args, timeout, input);
        if (args.includes('up')) {
          const name = args.at(-1);
          const c = f.containers[name];
          c.Config.Labels['com.docker.compose.project.config_files'] = args
            .flatMap((arg, index) => arg === '-f' ? [args[index + 1]] : []).join(',');
          f.faults.afterScopedUp?.(name, c, c.Image === m.images[name].imageId);
        }
        return args[0] === 'compose' && args[1] === 'version' ? cliVersion : result;
      } catch (error) {
        if (args.includes('up') && !(error instanceof ReleaseError))
          throw new ReleaseError('DOCKER_COMMAND_FAILED');
        throw error;
      }
    },
    imageEvidence: (m, imageId) => ({
      apiVersion: '1.56',
      daemon: { ID: m.docker.daemonId, OSType: 'linux', Architecture: 'amd64', Driver: 'overlay2', DriverStatus: [] },
      image: { Id: imageId, Os: 'linux', Architecture: 'amd64' },
    }),
  };
  f.tool = createTool(f.toolOptions);
  return f;
}

test('Compose 5.5.1 accepts only the independently approved scoped baseline and receipt-owned recreations', (t) => {
  const f = scopedComposeFixture(t);
  const m = f.manifest;
  const { token, changes } = f.tool.plan(m);
  assert.deepEqual(changes, ['backend', 'frontend']);
  assert.deepEqual(fs.readdirSync(m.stateDirectory), []);
  assert.equal(f.tool.activate(m, token).outcome, 'ACTIVATED');
  assert.deepEqual(f.tool.plan(m).changes, []);
  assert.equal(f.tool.rollback(m).outcome, 'ROLLED_BACK');
  assert.equal(f.tool.rollback(m).outcome, 'NO_OP');
  assert.deepEqual(f.tool.plan(m).changes, ['backend', 'frontend']);
  assert.deepEqual(upCalls(f).map((call) => call.at(-1)), ['backend', 'frontend', 'frontend', 'backend']);
});

for (const [name, change, code] of [
  ['missing attestation', (f) => { delete f.manifest.composeNoDeps; }, 'BASELINE_RUNTIME_DEPENDENCIES'],
  ['missing label', (f) => { delete f.containers.backend.Config.Labels[DEPENDENCY_LABEL]; }, 'BASELINE_RUNTIME_DEPENDENCIES'],
  ['different label', (f) => { f.containers.backend.Config.Labels[DEPENDENCY_LABEL] = 'migrate:service_started:false'; }, 'BASELINE_RUNTIME_DEPENDENCIES'],
  ['unapproved service', (f) => { f.containers.frontend.Config.Labels[DEPENDENCY_LABEL] = ''; }, 'BASELINE_RUNTIME_DEPENDENCIES'],
  ['different baseline ID', (f) => { f.manifest.composeNoDeps.baseline.backend.containerId = id('other'); }, 'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL'],
  ['different dependency graph', (f) => {
    f.before.services.backend.depends_on.migrate.condition = 'service_started';
    f.after.services.backend.depends_on.migrate.condition = 'service_started';
    f.refresh();
  }, 'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL'],
  ['different CLI version', (f) => f.setComposeVersion('5.6.0'), 'COMPOSE_SCOPED_DEPENDENCIES_VERSION'],
  ['different creator version', (f) => { f.containers.backend.Config.Labels[VERSION_LABEL] = '5.6.0'; }, 'COMPOSE_CREATOR_EVIDENCE'],
]) {
  test(`scoped dependencies reject ${name}`, (t) => {
    const f = scopedComposeFixture(t);
    change(f);
    assert.throws(() => f.tool.plan(f.manifest), { message: code });
    assert.equal(upCalls(f).length, 0);
  });
}

test('a scoped release container without its recorded identity fails closed', (t) => {
  const f = scopedComposeFixture(t);
  const m = f.manifest;
  assert.equal(f.tool.activate(m, f.tool.plan(m).token).outcome, 'ACTIVATED');
  const file = path.join(m.stateDirectory, `${m.releaseId}.json`);
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete receipt.currentRecords.backend;
  fs.writeFileSync(file, JSON.stringify(receipt));
  assert.throws(() => f.tool.plan(m), { message: 'BASELINE_RUNTIME_DEPENDENCIES' });
  assert.equal(upCalls(f).length, 2);
});

const DNS_FIELDS = ['Dns', 'DnsOptions', 'DnsSearch'];
function setDns(container, value) {
  for (const key of DNS_FIELDS) container.HostConfig[key] = value;
}

test('activation accepts equivalent empty DNS fields and records the exact live configuration', (t) => {
  const f = scopedComposeFixture(t), m = f.manifest;
  setDns(f.containers.frontend, []);
  m.baselineContainers.frontend = containerRecord(f.containers.frontend);
  f.faults.afterScopedUp = (name, c, candidate) => {
    if (name === 'frontend') setDns(c, candidate ? null : []);
  };
  assert.equal(f.tool.activate(m, f.tool.plan(m).token).outcome, 'ACTIVATED');
  const active = f.tool.plan(m);
  assert.deepEqual(active.changes, []);
  const frontend = containerRecord(f.containers.frontend);
  assert.deepEqual(active.receipt.currentRecords.frontend, frontend);
  assert.notEqual(frontend.configurationSha256, m.baselineContainers.frontend.configurationSha256);
  assert.equal(f.tool.rollback(m).outcome, 'ROLLED_BACK');
});

for (const name of ['backend', 'frontend']) {
  test(`a verified scoped ${name} rejected on fingerprint can be replaced during rollback`, (t) => {
    const f = scopedComposeFixture(t), m = f.manifest;
    let failedId;
    f.faults.afterScopedUp = (service, c, candidate) => {
      if (service !== name) return;
      if (candidate) {
        c.HostConfig.Annotations = {opaque: 'fixture-private-value'};
        failedId = c.Id;
      } else delete c.HostConfig.Annotations;
    };
    const rolled = f.tool.activate(m, f.tool.plan(m).token);
    assert.equal(rolled.outcome, 'ROLLED_BACK');
    assert.equal(rolled.activationFailed, true);
    const raw = fs.readFileSync(path.join(m.stateDirectory, `${m.releaseId}.json`), 'utf8');
    const receipt = JSON.parse(raw);
    assert.equal(receipt.activationFailure, 'ATTEMPT_RUNTIME_FINGERPRINT_DRIFT');
    assert.equal(receipt.rollbackFailure, undefined);
    assert.deepEqual(receipt.runtimeFingerprintFailure.fields, ['host.Annotations']);
    assert.equal(receipt.scopedAttempts[name].record.id, failedId);
    assert.equal(receipt.scopedAttempts[name].dependsOnSha256, hash(f.before.services[name].depends_on));
    assert.notEqual(receipt.currentIds[name], failedId);
    assert.deepEqual(receipt.currentRecords[name], containerRecord(f.containers[name]));
    assert.ok(!raw.includes('fixture-private-value'));
    assert.equal(fs.existsSync(fencePath(m)), false);
    assert.deepEqual(upCalls(f).map((args) => args.at(-1)),
      name === 'backend' ? ['backend', 'backend'] : ['backend', 'frontend', 'frontend', 'backend']);
  });
}

test('unverifiable scoped provenance keeps the fence and prohibits automatic rollback', (t) => {
  const f = scopedComposeFixture(t), m = f.manifest;
  f.faults.afterScopedUp = (name, c) => {
    c.HostConfig.Annotations = {unexpected: true};
    c.Config.Labels['com.docker.compose.project.config_files'] = 'outside-verified-inputs';
  };
  assert.throws(() => f.tool.activate(m, f.tool.plan(m).token), {code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED'});
  const receipt = JSON.parse(fs.readFileSync(path.join(m.stateDirectory, `${m.releaseId}.json`)));
  assert.equal(receipt.activationFailure, 'ATTEMPT_RUNTIME_FINGERPRINT_DRIFT');
  assert.equal(receipt.scopedAttemptFailure, 'ATTEMPT_PROVENANCE_DRIFT');
  assert.equal(receipt.scopedAttempts, undefined);
  assert.deepEqual(upCalls(f).map((args) => args.at(-1)), ['backend']);
  assert.equal(JSON.parse(fs.readFileSync(fencePath(m))).state, 'indeterminate');
});

test('a proven scoped attempt is rechecked before rollback and rejected after runtime drift', (t) => {
  const f = scopedComposeFixture(t), m = f.manifest;
  const file = path.join(m.stateDirectory, `${m.releaseId}.json`);
  f.faults.afterScopedUp = (_name, c) => { c.HostConfig.Annotations = {attempted: true}; };
  const tool = createTool({...f.toolOptions, docker(...args) {
    if (args[1][0] === 'context' && fs.existsSync(file) &&
        JSON.parse(fs.readFileSync(file)).scopedAttempts?.backend) {
      f.containers.backend.HostConfig.Annotations = {changedAfterProof: true};
    }
    return f.toolOptions.docker(...args);
  }});
  assert.throws(() => tool.activate(m, tool.plan(m).token), {code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED'});
  const receipt = JSON.parse(fs.readFileSync(file));
  assert.equal(receipt.activationFailure, 'ATTEMPT_RUNTIME_FINGERPRINT_DRIFT');
  assert.equal(receipt.rollbackFailure, 'ATTEMPT_PROVENANCE_DRIFT');
  assert.equal(receipt.currentIds.backend, m.baselineContainers.backend.id);
  assert.deepEqual(upCalls(f).map((args) => args.at(-1)), ['backend']);
  assert.equal(JSON.parse(fs.readFileSync(fencePath(m))).state, 'indeterminate');
});

test('DNS equivalence preserves nonempty lists, list order and absent properties', (t) => {
  const f = scopedComposeFixture(t), m = f.manifest;
  const c = f.containers.frontend;
  setDns(c, null);
  c.HostConfig.DnsSearch = ['first.test', 'second.test'];
  const expected = baselineRuntimeFingerprint(m, 'frontend', c);
  c.HostConfig.Dns = [];
  assert.equal(matchesBaselineRuntimeFingerprint(m, 'frontend', c, expected), true);
  c.HostConfig.DnsSearch.reverse();
  assert.equal(matchesBaselineRuntimeFingerprint(m, 'frontend', c, expected), false);
  c.HostConfig.DnsSearch.reverse();
  delete c.HostConfig.Dns;
  assert.equal(matchesBaselineRuntimeFingerprint(m, 'frontend', c, expected), false);
});

function historicalDnsIncident(t) {
  const f = scopedComposeFixture(t), m = f.manifest;
  setDns(f.containers.frontend, []);
  m.baselineContainers.frontend = containerRecord(f.containers.frontend);
  f.faults.afterScopedUp = (name, c) => { if (name === 'frontend') setDns(c, null); };
  assert.equal(f.tool.activate(m, f.tool.plan(m).token).outcome, 'ACTIVATED');
  const file = path.join(m.stateDirectory, `${m.releaseId}.json`);
  const receipt = JSON.parse(fs.readFileSync(file));
  // Model the old verifier's incident at the exact persistence boundary.
  receipt.status = 'rollback-failed';
  receipt.activationFailure = 'ATTEMPT_RUNTIME_FINGERPRINT_DRIFT';
  receipt.rollbackFailure = 'BASELINE_RUNTIME_DEPENDENCIES';
  receipt.runtimeFingerprintFailure = {service: 'frontend', containerId: f.containers.frontend.Id,
    expected: m.baselineContainers.frontend.configurationSha256,
    observed: baselineRuntimeFingerprint(m, 'frontend', f.containers.frontend),
    fields: DNS_FIELDS.map((key) => `host.${key}`)};
  receipt.currentIds.frontend = m.baselineContainers.frontend.id;
  delete receipt.currentRecords.frontend;
  const originalReceipt = Buffer.from(JSON.stringify(receipt) + '\n');
  const originalFence = Buffer.from(JSON.stringify({state: 'indeterminate', releaseId: m.releaseId,
    manifestSha256: hash(m), token: '12345678-1234-1234-1234-123456789012'}) + '\n');
  fs.writeFileSync(file, originalReceipt);
  fs.writeFileSync(fencePath(m), originalFence, {mode: 0o600});
  const evidence = {schemaVersion: 1, manifestSha256: hash(m), receiptSha256: hash(originalReceipt),
    fenceSha256: hash(originalFence), settledEvidence: 'fixture/confirmed-settled',
    containers: {backend: containerRecord(f.containers.backend), frontend: containerRecord(f.containers.frontend)}};
  const preserved = () => {
    assert.deepEqual(fs.readFileSync(file), originalReceipt);
    assert.deepEqual(fs.readFileSync(fencePath(m)), originalFence);
    assert.equal(upCalls(f).length, 2);
  };
  const executor = (audit = () => ({artifactCount: 1})) => createFinalizer(m, evidence,
    {...f.toolOptions, verifySettled() {}, audit});
  return {f, m, file, evidence, executor, preserved, originalReceipt, originalFence};
}

test('fenced legacy DNS incident can be finalized under approval without Docker mutation', (t) => {
  const {f, m, executor, preserved, originalReceipt, originalFence} = historicalDnsIncident(t);
  const tool = executor();
  const plan = tool.plan();
  assert.equal(plan.outcome, 'FINALIZATION_PLAN');
  assert.throws(() => tool.execute(id('different-finalization-approval')), {code: 'FINALIZATION_APPROVAL_MISMATCH'});
  preserved();
  assert.equal(tool.execute(plan.approvalToken).outcome, 'FINALIZED');
  const archive = path.join(path.dirname(m.stateDirectory), 'incident-archive', `${m.releaseId}-finalized`);
  assert.deepEqual(fs.readFileSync(path.join(archive, 'original-receipt.json')), originalReceipt);
  assert.deepEqual(fs.readFileSync(path.join(archive, 'original-operation-fence.json')), originalFence);
  assert.equal(fs.existsSync(fencePath(m)), false);
  const active = f.tool.plan(m);
  assert.deepEqual(active.changes, []);
  assert.equal(active.receipt.status, 'active');
  assert.equal(upCalls(f).length, 2);
});

test('legacy finalization rejects protected drift and changing data without changing receipt or fence', (t) => {
  const {f, executor, preserved} = historicalDnsIncident(t);
  const tool = executor();
  const original = f.containers.postgres.State.StartedAt;
  f.containers.postgres.State.StartedAt = 'unexpected-restart';
  assert.throws(() => tool.plan(), {code: 'PROTECTED_CONTAINER_DRIFT'});
  f.containers.postgres.State.StartedAt = original;
  const plan = tool.plan();
  let auditCount = 0;
  assert.throws(() => executor(() => ({artifactCount: ++auditCount})).execute(plan.approvalToken),
    {code: 'FINALIZATION_DATA_CHANGED'});
  preserved();
});

function mixedRecoveryFixture(t, f = scopedComposeFixture(t)) {
  const m = f.manifest;
  f.faults.failBackendAttemptRead = true;
  assert.throws(() => f.tool.activate(m, f.tool.plan(m).token), {
    message: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.deepEqual(upCalls(f).map(call => call.at(-1)), ['backend']);
  const receiptFile = path.join(m.stateDirectory, `${m.releaseId}.json`);
  const originalReceipt = fs.readFileSync(receiptFile);
  const originalFence = fs.readFileSync(fencePath(m));
  const incident = {
    schemaVersion: 1, manifestSha256: hash(m), receiptSha256: hash(originalReceipt),
    fenceSha256: hash(originalFence), backend: containerRecord(f.containers.backend),
    settledEvidence: 'isolated/observed-settled-command',
  };
  const preserved = () => {
    assert.deepEqual(fs.readFileSync(receiptFile), originalReceipt);
    assert.deepEqual(fs.readFileSync(fencePath(m)), originalFence);
    assert.throws(() => f.tool.plan(m), {message:'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED'});
  };
  const recoveryJournal = () => JSON.parse(fs.readFileSync(path.join(m.stateDirectory, `${m.releaseId}.recovery.json`)));
  return {...f, incident, preserved, recoveryJournal};
}

test('mixed recovery recreates only frontend and preserves the incident artifacts', (t) => {
  const f = mixedRecoveryFixture(t), m = f.manifest;
  const backend = f.containers.backend.Id;
  const p = f.tool.planRecovery(m, f.incident);
  assert.deepEqual(p.changes, ['frontend']);
  assert.equal(fs.readdirSync(m.stateDirectory).length, 1);
  assert.equal(f.tool.recover(m, f.incident, p.token).outcome, 'RECOVERED');
  assert.equal(f.containers.backend.Id, backend);
  assert.equal(f.containers.frontend.Image, m.images.frontend.imageId);
  assert.deepEqual(upCalls(f).map(c => c.at(-1)), ['backend','frontend']);
  assert.equal(f.recoveryJournal().status, 'active');
  assert.throws(() => f.tool.recover(m, f.incident, p.token), {message:'RECOVERY_JOURNAL_ALREADY_EXISTS'});
  f.preserved();
});

function controlledRollbackFixture(t) {
  const f = scopedComposeFixture(t, withFeedGuard(use(t, ['backend', 'frontend'])));
  const m = f.manifest;
  const backend = f.containers.backend;
  const folder = fs.realpathSync(f.root);
  const results = path.join(folder, 'analysis-results');
  fs.mkdirSync(results);
  const key = id('history-artifact');
  const artifact = path.join(results, `${key}.json.gz`);
  const savedAt = '2026-01-01T00:00:00Z';
  fs.writeFileSync(artifact, gzipSync(JSON.stringify({formatVersion: 1, hash: key, savedAt, result: {fixture: true}})));
  fs.writeFileSync(path.join(folder, 'recent-analyses.json'), JSON.stringify({
    items: [{hash: key, fileName: 'fixture', analyzedAt: savedAt, hasPersistedResult: true}],
  }));
  f.volume.Mountpoint = folder;
  m.infrastructure.volumes = {'analysis-history': {name: f.volume.Name, sha256: volumeFingerprint(f.volume)}};
  const history = {
    HOI4_RECENT_ANALYSES_FILE: '/app/data/recent-analyses.json',
    HOI4_SHARED_ANALYSES_FILE: '/app/data/shared-analyses.json',
    HOI4_ANALYSIS_RESULTS_DIR: '/app/data/analysis-results',
  };
  backend.Config.Env.push(...Object.entries(history).map(([name, value]) => `${name}=${value}`));
  backend.Mounts.push({Type: 'volume', Name: f.volume.Name, Source: folder, Destination: '/app/data', RW: true});
  for (const model of [f.before, f.after]) {
    model.volumes = {'analysis-history': {name: f.volume.Name}};
    Object.assign(model.services.backend.environment, history);
    model.services.backend.volumes.push({type: 'volume', source: 'analysis-history', target: '/app/data'});
  }
  for (const service of m.services) {
    const image = m.images[service];
    const c = f.containers[service];
    image.reference = image.imageId;
    image.previousReference = image.previousImageId;
    c.Config.Image = f.before.services[service].image = image.previousReference;
    f.after.services[service].image = image.reference;
    c.Config.Labels['com.docker.compose.config-hash'] = hash(f.before.services[service]);
    m.baselineContainers[service] = containerRecord(c);
  }
  f.refresh();
  const sealed = mixedRecoveryFixture(t, f);
  const mutations = [];
  let locked = false;
  const executor = createExecutor(m, sealed.incident, 'isolated/exclusive-window', {
    imageEvidence: f.toolOptions.imageEvidence,
    locks(manifest, operation) {
      assert.deepEqual(manifest.locks, m.locks);
      locked = true;
      try {
        return operation();
      } finally {
        locked = false;
      }
    },
    docker(args, input) {
      if (args[0] === 'info' && args.at(-1) === '{{.ServerVersion}}') return '29.8.0';
      if (args[0] === 'inspect' && args[1] === '--type' && !args.includes(f.feedGuard.Id))
        return f.docker(m, ['inspect', ...args.slice(3)]);
      if (args[0] === 'ps' && args.length === 3)
        return Object.values(f.containers).filter(c => c.State.Running).map(c => c.Id).join('\n');
      if (args[0] === 'exec' && args[1] === '-i')
        return JSON.stringify({readOnly: 'on', clients: backend.State.Running ? 1 : 0, owners: []});
      return f.toolOptions.docker(m, args, undefined, input);
    },
    mutate(args, policy) {
      assert(locked);
      mutations.push(policy.action);
      if (policy.action === 'create') {
        f.toolOptions.docker(m, args);
        backend.Created = new Date().toISOString();
        backend.State.Running = false;
        backend.State.Status = 'created';
      } else {
        assert.equal(policy.containerId, backend.Id);
        backend.State.Running = policy.action === 'start';
        backend.State.Status = backend.State.Running ? 'running' : 'exited';
      }
    },
  });
  return {
    ...sealed, executor, backend, folder, artifact, mutations, isLocked: () => locked,
    journal: path.join(m.stateDirectory, `${m.releaseId}.backend-rollback.json`),
  };
}

test('controlled rollback plan blocks EACCES traversing the host history path', (t) => {
  const f = controlledRollbackFixture(t);
  const before = structuredClone(f.backend);
  const realpath = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', (file, ...args) => {
    if (file === f.folder) throw Object.assign(new Error('permission denied'), {code: 'EACCES'});
    return realpath(file, ...args);
  });
  assert.throws(() => f.executor.plan(), {code: 'ANALYSIS_HISTORY_ACCESS_DENIED'});
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(upCalls(f).map(call => call.at(-1)), ['backend']);
  assert.deepEqual(f.backend, before);
  assert(!fs.existsSync(f.journal));
  f.preserved();
});

test('controlled rollback rechecks access under both locks before stopping the backend', (t) => {
  const f = controlledRollbackFixture(t);
  const token = f.executor.plan().approvalToken;
  const before = structuredClone(f.backend);
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === f.artifact) {
      assert(f.isLocked());
      throw Object.assign(new Error('permission denied'), {code: 'EACCES'});
    }
    return open(file, ...args);
  });
  assert.throws(() => f.executor.execute(token), {code: 'ANALYSIS_HISTORY_ACCESS_DENIED'});
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(upCalls(f).map(call => call.at(-1)), ['backend']);
  assert.deepEqual(f.backend, before);
  assert(!fs.existsSync(f.journal));
  f.preserved();
});

test('controlled rollback with readable history still restores the approved backend and preserves provenance', (t) => {
  const f = controlledRollbackFixture(t);
  const before = structuredClone(f.containers);
  const history = fs.readFileSync(f.artifact);
  const result = f.executor.execute(f.executor.plan().approvalToken);
  assert.equal(result.outcome, 'BACKEND_ROLLED_BACK');
  assert.deepEqual(f.mutations, ['stop', 'create', 'start']);
  assert.notEqual(f.backend.Id, before.backend.Id);
  assert.equal(f.backend.Image, f.manifest.images.backend.previousImageId);
  assert.equal(f.backend.State.Status, 'running');
  before.backend = f.backend;
  assert.deepEqual(f.containers, before);
  assert.deepEqual(fs.readFileSync(f.artifact), history);
  const journal = JSON.parse(fs.readFileSync(f.journal, 'utf8'));
  assert.equal(journal.status, 'completed');
  assert.equal(journal.coldAudit.artifactCount, 1);
  assert.deepEqual(journal.operations.map(({step, result}) => [step, result]),
    [['stop-candidate', 'completed'], ['create-baseline', 'completed'], ['start-baseline', 'completed']]);
  assert.deepEqual(f.record(), f.manifest.infrastructure.feedGuard);
  f.preserved();
});

test('attributable frontend failure rolls back frontend then the already adopted backend', (t) => {
  const f = mixedRecoveryFixture(t), m = f.manifest;
  f.faults.failedActivations = 1;
  f.faults.exitedFailure = true;
  const result = f.tool.recover(m, f.incident, f.tool.planRecovery(m, f.incident).token);
  assert.equal(result.outcome, 'RECOVERY_ROLLED_BACK');
  assert.equal(result.activationFailed, true);
  assert.deepEqual(result.services, ['frontend','backend']);
  for (const name of m.services)
    assert.equal(f.containers[name].Image, m.images[name].previousImageId);
  assert.deepEqual(upCalls(f).map(c => c.at(-1)), ['backend','frontend','frontend','backend']);
  assert.equal(f.recoveryJournal().status, 'rolled-back');
  f.preserved();
});

test('mixed recovery rolls back a frontend whose runtime fingerprint was rejected', (t) => {
  const f = mixedRecoveryFixture(t), m = f.manifest;
  f.faults.afterScopedUp = (name, c, candidate) => {
    if (name !== 'frontend') return;
    if (candidate) c.HostConfig.Annotations = {unexpected: true};
    else delete c.HostConfig.Annotations;
  };
  const result = f.tool.recover(m, f.incident, f.tool.planRecovery(m, f.incident).token);
  assert.equal(result.outcome, 'RECOVERY_ROLLED_BACK');
  assert.deepEqual(result.services, ['frontend', 'backend']);
  const journal = f.recoveryJournal();
  assert.equal(journal.recoveryFailure, 'ATTEMPT_RUNTIME_FINGERPRINT_DRIFT');
  assert.equal(journal.scopedAttempts.frontend.side, 'candidate');
  f.preserved();
});

test('uncertain frontend submission stops recovery without rolling back either service', (t) => {
  const f = mixedRecoveryFixture(t), m = f.manifest;
  f.faults.uncertainFrontend = true;
  assert.throws(() => f.tool.recover(m, f.incident, f.tool.planRecovery(m, f.incident).token),
    {message:'RECOVERY_OPERATION_INDETERMINATE'});
  assert.deepEqual(upCalls(f).map(c => c.at(-1)), ['backend']);
  assert.equal(f.recoveryJournal().status, 'indeterminate');
  f.preserved();
});

for (const [label, check] of [
  ['changed fence fingerprint', f => {
    f.incident.fenceSha256 = id('foreign fence');
    assert.throws(() => f.tool.planRecovery(f.manifest, f.incident), {message:'RECOVERY_ORIGINAL_JOURNAL_DRIFT'});
  }],
  ['unapproved token', f => {
    assert.throws(() => f.tool.recover(f.manifest, f.incident, id('unapproved token')), {message:'RECOVERY_APPROVAL_MISMATCH'});
  }],
  ['raw runtime drift', f => {
    f.containers.backend.HostConfig.Annotations = {unknown:'unexpected'};
    assert.throws(() => f.tool.planRecovery(f.manifest, f.incident));
  }],
  ['protected container restart', f => {
    f.containers.postgres.State.StartedAt = 'unexpected restart';
    assert.throws(() => f.tool.planRecovery(f.manifest, f.incident), {message:'PROTECTED_CONTAINER_DRIFT'});
  }],
]) test(`mixed recovery rejects ${label} before recreating a service`, (t) => {
  const f = mixedRecoveryFixture(t);
  check(f);
  assert.deepEqual(upCalls(f).map(c=>c.at(-1)), ['backend']);
  f.preserved();
});
test('missing/reordered proxy, extra file and unexpected manifest fields are rejected', (t) => {
  for (const mutate of [
    (m) => m.compose.candidateFiles.pop(),
    (m) => m.compose.candidateFiles.reverse(),
    (m) => m.compose.candidateFiles.push(m.compose.candidateFiles[0]),
    (m) => {
      m.password = 'must-not-be-logged';
    },
  ]) {
    const f = use(t);
    mutate(f.manifest);
    assert.throws(() => validateManifest(f.manifest));
  }
});
test('missing and modified files fail before Docker mutation', (t) => {
  rejectsPlan(
    t,
    (f) => fs.writeFileSync(f.manifest.compose.candidateFiles[3].path, 'drift'),
    'FILE_DRIFT',
  );
  rejectsPlan(t, (f) =>
    fs.unlinkSync(f.manifest.compose.candidateFiles[3].path),
  );
});
for (const [name, mutate] of [
  [
    'CIDR',
    (f) => {
      f.after.services.backend.environment.HOI4_TRUSTED_PROXY_CIDRS =
        '10.253.241.0/28';
    },
  ],
  [
    'upstream',
    (f) => {
      f.after.services.edge.environment.HOI4_BACKEND_UPSTREAM = 'backend:3001';
    },
  ],
  [
    'network membership',
    (f) => {
      f.after.services.postgres.networks.proxy_link = {};
    },
  ],
  [
    'environment',
    (f) => {
      f.after.services.backend.environment.EXTRA = 'must-not-be-logged';
    },
  ],
  [
    'port',
    (f) => {
      f.after.services.backend.ports = [{ published: '3001', target: 3001 }];
    },
  ],
  [
    'mount',
    (f) => {
      f.after.services.backend.volumes.push({
        source: '/unexpected',
        target: '/data',
      });
    },
  ],
  [
    'dependency',
    (f) => {
      f.after.services.backend.depends_on = { migrate: {} };
    },
  ],
  [
    'volume definition',
    (f) => {
      f.after.volumes.history.name = 'replacement';
    },
  ],
])
  test(`reject unauthorized ${name} even with updated approved hash`, (t) =>
    rejectsPlan(t, (f) => {
      mutate(f);
      f.refresh();
    }));
test('Caddy Basic Auth/header/upstream changes rejected independently', (t) => {
  for (const mutate of [
    (f) => {
      f.caddy.handler = 'authentication';
    },
    (f) => {
      f.caddy.apps.http.servers.fixture.routes[0].handle[0].headers = {};
    },
    (f) => {
      f.caddy.apps.http.servers.fixture.routes[0].handle[0].upstreams[0].dial =
        'backend:3001';
    },
  ])
    rejectsPlan(t, mutate);
});
function caddyServer(f) {
  return f.caddy.apps.http.servers.fixture;
}
function feedGuardRoute(f) {
  f.manifest.security.allowFeedGuardRoute = true;
  const route = {
    match: [{ path: ['/feedguard/*'] }],
    handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: 'feedguard-static:8080' }] }],
  };
  caddyServer(f).routes.unshift(route);
  return route;
}
function pinCaddy(f, adapted = f.caddy, active = f.caddy) {
  f.manifest.security.adaptedConfigSha256 = hash(adapted);
  f.manifest.security.activeConfigSha256 = hash(active);
}
function useFeedGuard(t) {
  return withFeedGuard(use(t, ['backend', 'frontend']));
}
function withFeedGuard(f) {
  feedGuardRoute(f);
  pinCaddy(f);
  const proxy = f.networks.proxy_link;
  const attachment = {
    NetworkID: proxy.Id,
    EndpointID: id('feedguard-endpoint'),
    IPAddress: '10.253.250.9',
    IPPrefixLen: 28,
    DNSNames: ['feedguard-static'],
  };
  const feedGuard = {
    ...structuredClone(f.containers.frontend),
    Id: id('feedguard-container'),
    Name: '/feedguard-static',
    Image: image('feedguard'),
    NetworkSettings: { Networks: { [proxy.Name]: attachment } },
  };
  const feedGuardId = feedGuard.Id;
  feedGuard.Config.Labels = null;
  const endpoints = {
    [feedGuard.Id]: {
      Name: 'feedguard-static',
      EndpointID: attachment.EndpointID,
      IPv4Address: '10.253.250.9/28',
    },
  };
  const record = () => feedGuardRecord(feedGuard, { ...proxy, Containers: endpoints });
  f.manifest.infrastructure.feedGuard = record();
  const docker = (m, args, ...rest) => {
    if (args[0] === 'inspect' && args[2] === 'container' && args[3] === feedGuardId)
      return JSON.stringify([feedGuard]);
    const result = f.docker(m, args, ...rest);
    if (args[0] !== 'network' || args[2] !== proxy.Id) return result;
    const [network] = JSON.parse(result);
    Object.assign(network.Containers, endpoints);
    return JSON.stringify([network]);
  };
  return {
    ...f, attachment, feedGuard, endpoints, record, docker,
    tool: createTool({ docker, locks: (_m, op) => op() }),
  };
}
test('dedicated proxy network accepts the original backend and edge pair', (t) => {
  const f = use(t);
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
  assert.equal(upCalls(f).length, 0);
});
test('FeedGuard membership requires a separate pin and the Caddy route approval', (t) => {
  const f = useFeedGuard(t);
  const approved = structuredClone(f.manifest);
  assert.equal(f.tool.plan(approved).outcome, 'PLAN');
  delete f.manifest.security.allowFeedGuardRoute;
  assert.throws(() => f.tool.plan(f.manifest), { code: 'FEEDGUARD_MEMBERSHIP_APPROVAL' });
  delete approved.infrastructure.feedGuard;
  assert.throws(() => f.tool.plan(approved), { code: 'PROXY_MEMBERSHIP_DRIFT' });
  assert.equal(upCalls(f).length, 0);
});
for (const [name, drift, code] of [
  ['unexpected extra container', (f) => {
    f.endpoints[id('unrelated')] = { Name: 'unrelated' };
  }, 'PROXY_MEMBERSHIP_DRIFT'],
  ['same name on a different container', (f) => {
    const oldId = f.feedGuard.Id;
    f.feedGuard.Id = id('replacement');
    f.endpoints[f.feedGuard.Id] = f.endpoints[oldId];
    delete f.endpoints[oldId];
  }, 'PROXY_MEMBERSHIP_DRIFT'],
  ['inspect returns a different ID from the approved endpoint', (f) => {
    f.feedGuard.Id = id('replacement');
  }, 'FEEDGUARD_CONTAINER_DRIFT'],
  ['missing FeedGuard network member', (f) => {
    delete f.endpoints[f.feedGuard.Id];
  }, 'PROXY_MEMBERSHIP_DRIFT'],
  ['restart under the same container ID', (f) => {
    f.feedGuard.State.StartedAt = 'restarted';
    f.feedGuard.RestartCount++;
  }, 'FEEDGUARD_CONTAINER_DRIFT'],
  ['configuration change under the same container ID', (f) => {
    f.feedGuard.HostConfig.RestartPolicy = { Name: 'always' };
  }, 'FEEDGUARD_CONTAINER_DRIFT'],
  ['reattachment of the same container to the same address', (f) => {
    f.attachment.EndpointID = id('new-endpoint');
    f.endpoints[f.feedGuard.Id].EndpointID = f.attachment.EndpointID;
  }, 'FEEDGUARD_ATTACHMENT_DRIFT'],
  ['backend alias impersonation', (f) => {
    f.attachment.DNSNames.push('backend-proxy');
  }, 'RUNTIME_PROXY_ALIAS'],
]) {
  test(`FeedGuard plan rejects ${name}`, (t) => {
    const f = useFeedGuard(t);
    drift(f);
    assert.throws(() => f.tool.plan(f.manifest), { code });
    assert.equal(upCalls(f).length, 0);
  });
}
test('activation and rollback recreate only app services with FeedGuard pinned', (t) => {
  const f = useFeedGuard(t);
  const original = f.record();
  const plan = f.tool.plan(f.manifest);
  assert.equal(f.tool.activate(f.manifest, plan.token).outcome, 'ACTIVATED');
  assert.deepEqual(f.record(), original);
  assert.equal(f.tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
  assert.deepEqual(f.record(), original);
  assert.deepEqual(upCalls(f).map((args) => args.at(-1)), [
    'backend', 'frontend', 'frontend', 'backend',
  ]);
});
for (const action of ['activate', 'rollback']) {
  test(`FeedGuard disappearance during ${action} fences further recreation`, (t) => {
    const f = useFeedGuard(t);
    const plan = f.tool.plan(f.manifest);
    if (action === 'rollback') f.tool.activate(f.manifest, plan.token);
    const before = upCalls(f).length;
    const tool = createTool({
      locks: (_m, op) => op(),
      docker: (m, args, ...rest) => {
        const result = f.docker(m, args, ...rest);
        if (args.includes('up')) delete f.endpoints[f.feedGuard.Id];
        return result;
      },
    });
    assert.throws(() => tool[action](f.manifest, plan.token), {
      code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
    });
    assert.equal(upCalls(f).length, before + 1);
    assert(fs.existsSync(`${f.manifest.locks.deployment}.operation.json`));
  });
}
test('Caddy FeedGuard approval accepts the literal path and Caddy handle_path shape', async (t) => {
  for (const scoped of [false, true]) {
    await t.test(scoped ? 'host-scoped handle_path' : 'direct path matcher', (t) => {
      const f = use(t, ['backend', 'frontend']);
      const route = feedGuardRoute(f);
      const server = caddyServer(f);
      const [backend, frontend] = server.routes[1].handle;
      server.routes = [
        { match: [{ path: ['/api/*'] }], handle: [backend] },
        route,
        { handle: [frontend] },
      ];
      if (scoped) {
        route.handle = [{
          handler: 'subroute',
          routes: [
            { handle: [{ handler: 'rewrite', strip_path_prefix: '/feedguard' }] },
            { handle: route.handle },
          ],
        }];
        server.routes = [{
          terminal: true,
          match: [{ host: ['private.example'] }],
          handle: [{ handler: 'subroute', routes: server.routes }],
        }];
      }
      pinCaddy(f);
      assert.deepEqual(f.tool.plan(f.manifest).changes, ['backend', 'frontend']);
      assert.equal(upCalls(f).length, 0);
      assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
    });
  }
});
test('Caddy FeedGuard schema requires explicit boolean approval', async (t) => {
  for (const value of [false, null, 'true', { path: '/feedguard/*' }]) {
    await t.test(JSON.stringify(value), (t) => {
      rejectsPlan(t, (f) => {
        f.manifest.security.allowFeedGuardRoute = value;
      }, 'CADDY_FEEDGUARD_APPROVAL');
    });
  }
});
for (const [name, mutate, code] of [
  ['absent approval', (f) => { delete f.manifest.security.allowFeedGuardRoute; }, 'CADDY_UPSTREAM'],
  ['approved upstream missing', (f) => caddyServer(f).routes.shift(), 'CADDY_UPSTREAM'],
  ['unknown upstream', (_, r) => { r.handle[0].upstreams[0].dial = 'other:8080'; }, 'CADDY_UPSTREAM'],
  ['duplicate upstream', (f, r) => caddyServer(f).routes.push(structuredClone(r)), 'CADDY_UPSTREAM'],
  ['mixed upstream pool', (f, r) => {
    r.handle[0].upstreams.push(caddyServer(f).routes[1].handle.pop().upstreams[0]);
  }, 'CADDY_FEEDGUARD_ROUTE'],
  ['catch-all', (_, r) => { delete r.match; }, 'CADDY_FEEDGUARD_ROUTE'],
  ['different path', (_, r) => { r.match[0].path = ['/api/*']; }, 'CADDY_FEEDGUARD_ROUTE'],
  ['wider prefix', (_, r) => { r.match[0].path = ['/feedguard*']; }, 'CADDY_FEEDGUARD_ROUTE'],
  ['second path in set', (_, r) => r.match[0].path.push('/*'), 'CADDY_FEEDGUARD_ROUTE'],
  ['alternative matcher set', (_, r) => r.match.push({ host: ['private.example'] }), 'CADDY_FEEDGUARD_ROUTE'],
  ['capitalized matcher field', (_, r) => { r.Match = [{}]; }, 'CADDY_FEEDGUARD_ROUTE'],
  ['regexp instead of path', (_, r) => { r.match = [{ path_regexp: { pattern: '.*' } }]; }, 'CADDY_FEEDGUARD_ROUTE'],
  ['error-route nesting', (f, r) => {
    const s = caddyServer(f);
    s.routes.shift();
    s.errors = { routes: [r] };
  }, 'CADDY_FEEDGUARD_ROUTE'],
  ['unrelated JSON nesting', (f, r) => {
    caddyServer(f).routes.shift();
    f.caddy.unrelated = { routes: [r] };
  }, 'CADDY_FEEDGUARD_ROUTE'],
  ['earlier rewrite into approved path', (f) => {
    caddyServer(f).routes.unshift({ handle: [{ handler: 'rewrite', uri: '/feedguard/forced' }] });
  }, 'CADDY_FEEDGUARD_HANDLER'],
  ['named route invocation', (f) => {
    caddyServer(f).routes.unshift({ handle: [{ handler: 'invoke', name: 'other' }] });
  }, 'CADDY_FEEDGUARD_HANDLER'],
  ['unexpected scoped rewrite', (_, r) => {
    r.handle.unshift({ handler: 'rewrite', strip_path_prefix: '/other' });
  }, 'CADDY_FEEDGUARD_ROUTE'],
  ['dynamic upstream in HoI4 proxy', (f) => {
    caddyServer(f).routes[1].handle[0].dynamic_upstreams = { source: 'a', name: 'feedguard-static' };
  }, 'CADDY_PROXY_POLICY'],
  ['authentication handler', (f) => {
    caddyServer(f).routes[1].handle.unshift({ handler: 'authentication' });
  }, 'BASIC_AUTH_POLICY_CHANGE'],
  ['trusted proxy override', (f) => {
    caddyServer(f).trusted_proxies = { source: 'static', ranges: ['0.0.0.0/0'] };
  }, 'CADDY_PROXY_POLICY'],
  ['proxy header override', (_, r) => { r.handle[0].headers = {}; }, 'CADDY_HEADER_POLICY'],
]) {
  test(`Caddy FeedGuard blocks ${name} even with matching fingerprints`, (t) => {
    rejectsPlan(t, (f) => {
      const route = feedGuardRoute(f);
      mutate(f, route);
      pinCaddy(f);
    }, code);
  });
}
test('Caddy FeedGuard checks the adapted and active route policies independently', async (t) => {
  for (const invalid of ['adapted', 'active']) {
    await t.test(invalid, (t) => {
      const f = use(t);
      feedGuardRoute(f);
      const changed = structuredClone(f.caddy);
      changed.apps.http.servers.fixture.routes[0].match = [];
      const adapted = invalid === 'adapted' ? changed : f.caddy;
      const active = invalid === 'active' ? changed : f.caddy;
      pinCaddy(f, adapted, active);
      const tool = createTool({
        docker: (m, args, ...rest) => args[0] === 'exec'
          ? JSON.stringify(args[2] === 'caddy' ? adapted : active)
          : f.docker(m, args, ...rest),
      });
      assert.throws(() => tool.plan(f.manifest), { message: 'CADDY_FEEDGUARD_ROUTE' });
      assert.equal(upCalls(f).length, 0);
    });
  }
});
test('Caddy FeedGuard approval keeps the full Caddy fingerprints pinned', (t) => {
  rejectsPlan(t, (f) => {
    feedGuardRoute(f);
    pinCaddy(f);
    caddyServer(f).routes[1].match = [{ path: ['/changed-hoi4-path/*'] }];
  }, 'CADDY_CONFIG_DRIFT');
});
test('Caddy FeedGuard approval cannot change the edge service', (t) => {
  rejectsPlan(t, (f) => {
    feedGuardRoute(f);
    pinCaddy(f);
    f.after.services.edge.image = 'unexpected-edge:latest';
    f.refresh();
  }, 'UNAUTHORIZED_CONFIG_CHANGE');
});
test('missing image and wrong image ID block plan; mutable refs forbidden', (t) => {
  rejectsPlan(t, (f) => {
    f.faults.missingImage = true;
  });
  rejectsPlan(
    t,
    (f) => {
      f.faults.wrongImage = true;
    },
    'IMAGE_ID_MISMATCH',
  );
  rejectsPlan(
    t,
    (f) => {
      f.manifest.images.backend.reference = 'backend:latest';
    },
    'IMMUTABLE_IMAGE_REQUIRED',
  );
});
test('target daemon/context mismatch is blocked', (t) => {
  const f = use(t);
  const docker = (m, args) =>
    args[0] === 'info'
      ? JSON.stringify({ ID: 'wrong-daemon', OSType: 'linux' })
      : f.docker(m, args);
  assert.throws(() => createTool({ docker }).plan(f.manifest), {
    message: 'DOCKER_TARGET_MISMATCH',
  });
  const other = (m, args) =>
    args[0] === 'context'
      ? JSON.stringify([
          { Endpoints: { docker: { Host: 'unix:///other.sock' } } },
        ])
      : f.docker(m, args);
  assert.throws(() => createTool({ docker: other }).plan(f.manifest), {
    message: 'DOCKER_TARGET_MISMATCH',
  });
});
test('schema-required, unknown compatibility and unsafe rollback are blocked', (t) => {
  for (const mutate of [
    (m) => {
      m.migration.decision = 'migration-required';
    },
    (m) => {
      m.migration.rollbackCompatible = false;
    },
    (m) => {
      m.migration.evidence = '';
    },
  ]) {
    const f = use(t);
    mutate(f.manifest);
    assert.throws(() => validateManifest(f.manifest), {
      message: 'SCHEMA_COMPATIBILITY_REQUIRED',
    });
  }
});
for (const services of [['backend'], ['frontend'], ['backend', 'frontend']])
  test(`${services.join('+')} activation is scoped; repeats are no-op; rollback scoped`, (t) => {
    const f = use(t, services);
    const original = structuredClone(f.containers);
    const p = f.tool.plan(f.manifest);
    assert.equal(f.tool.activate(f.manifest, p.token).outcome, 'ACTIVATED');
    assert.deepEqual(
      upCalls(f).map((c) => c.at(-1)),
      services,
    );
    for (const c of upCalls(f))
      assert.deepEqual(c.slice(-11), [
        'up',
        '-d',
        '--no-deps',
        '--no-build',
        '--pull',
        'never',
        '--force-recreate',
        '--wait',
        '--wait-timeout',
        '90',
        c.at(-1),
      ]);
    for (const s of [
      'edge',
      'postgres',
      'migrate',
      ...['backend', 'frontend'].filter((s) => !services.includes(s)),
    ])
      assert.deepEqual(f.containers[s], original[s]);
    const again = f.tool.plan(f.manifest);
    assert.equal(f.tool.activate(f.manifest, again.token).outcome, 'NO_OP');
    assert.equal(upCalls(f).length, services.length);
    assert.equal(f.tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
    assert.deepEqual(
      upCalls(f).map((c) => c.at(-1)),
      [...services, ...[...services].reverse()],
    );
    assert.equal(f.tool.rollback(f.manifest).outcome, 'NO_OP');
    const receipt = fs.readFileSync(
      path.join(f.manifest.stateDirectory, `${f.manifest.releaseId}.json`),
      'utf8',
    );
    assert(!receipt.includes('must-not-be-logged'));
    assert(!receipt.includes('SYNTHETIC_PASSWORD'));
  });
test('authorization forbids edge/migrate and omitted frontend changes', (t) => {
  rejectsPlan(
    t,
    (f) => {
      f.manifest.services = ['edge'];
    },
    'AUTHORIZED_SERVICES',
  );
  rejectsPlan(
    t,
    (f) => {
      f.manifest.images.frontend.imageId = image('unauthorized');
    },
    'UNAUTHORIZED_IMAGE_CHANGE',
  );
});
test('both deployment and backup lock contention block mutation', (t) => {
  for (const lock of ['deployment', 'historyBackup']) {
    const f = use(t);
    const p = f.tool.plan(f.manifest);
    const tool = createTool({
      docker: f.docker,
      locks: () => {
        throw new ReleaseError(`LOCK_BLOCKED_${lock}`);
      },
    });
    assert.throws(() => tool.activate(f.manifest, p.token), {
      message: `LOCK_BLOCKED_${lock}`,
    });
    assert.equal(upCalls(f).length, 0);
  }
});

test('image-inherited runtime configuration changes are rejected before recreation', (t) => {
  const f = use(t);
  const docker = (m, args) => {
    const result = f.docker(m, args);
    if (args[0] !== 'image') return result;
    const values = JSON.parse(result);
    values[0].Config = {
      Env: [
        args[2] === m.images.backend.reference ? 'UNEXPECTED=1' : 'EXPECTED=1',
      ],
    };
    return JSON.stringify(values);
  };
  assert.throws(() => createTool({ docker }).plan(f.manifest), {
    message: 'IMAGE_DEFAULT_CONFIG_CHANGE',
  });
  assert.equal(upCalls(f).length, 0);
});

test('retained image loss blocks rollback without recreating other services', (t) => {
  const f = use(t);
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  f.faults.missingImage = true;
  assert.throws(() => f.tool.rollback(f.manifest), {
    message: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.equal(upCalls(f).length, 1);
});

test('runtime record restarts after successful activation are detected', (t) => {
  const f = use(t);
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  f.containers.backend.RestartCount++;
  assert.throws(() => f.tool.plan(f.manifest), {
    message: 'RELEASE_RUNTIME_DRIFT',
  });
});
test('approval fingerprint rechecked against runtime drift', (t) => {
  const f = use(t);
  const p = f.tool.plan(f.manifest);
  f.containers.backend.State.StartedAt = 'unexpected-restart';
  assert.throws(() => f.tool.activate(f.manifest, p.token), {
    message: 'BASELINE_RUNTIME_DRIFT',
  });
  assert.equal(upCalls(f).length, 0);
});
test('activation failure restores only attempted service; never starts remaining frontend', (t) => {
  const f = use(t, ['backend', 'frontend']);
  f.faults.failedActivations = 1;
  const p = f.tool.plan(f.manifest);
  const result = f.tool.activate(f.manifest, p.token);
  assert.equal(result.outcome, 'ROLLED_BACK');
  assert.equal(result.activationFailed, true);
  assert.deepEqual(
    upCalls(f).map((c) => c.at(-1)),
    ['backend', 'backend'],
  );
});

test('a failed candidate that exits and detaches its proxy endpoint is rolled back', (t) => {
  const f = use(t);
  f.faults.failedActivations = 1;
  f.faults.exitedFailure = true;
  const result = f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  assert.equal(result.outcome, 'ROLLED_BACK');
  assert.equal(f.containers.backend.State.Running, true);
  assert.equal(
    f.containers.backend.Image,
    f.manifest.images.backend.previousImageId,
  );
});
test('rollback failure stops without escalating or retrying entire stack', (t) => {
  const f = use(t);
  f.faults.failedActivations = 1;
  f.faults.failRollback = true;
  const p = f.tool.plan(f.manifest);
  assert.throws(() => f.tool.activate(f.manifest, p.token), {
    message: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.equal(upCalls(f).length, 2);
});
test('protected identity, network, volume and runtime configuration drift blocks plan', (t) => {
  rejectsPlan(
    t,
    (f) => {
      f.containers.migrate.Id = id('replacement');
    },
    'PROTECTED_CONTAINER_DRIFT',
  );
  rejectsPlan(
    t,
    (f) => {
      f.networks.application.IPAM = {};
    },
    'NETWORK_DRIFT',
  );
  rejectsPlan(
    t,
    (f) => {
      f.volume.CreatedAt = 'replacement';
    },
    'VOLUME_DRIFT',
  );
  rejectsPlan(
    t,
    (f) => {
      f.containers.backend.Config.Env.push('UNEXPECTED=1');
    },
    'BASELINE_RUNTIME_ENVIRONMENT',
  );
});

test('live extra network attachments and alias impersonation are rejected', (t) => {
  rejectsPlan(
    t,
    (f) => {
      f.containers.backend.NetworkSettings.Networks.unexpected = {};
    },
    'RUNTIME_NETWORK_MEMBERSHIP',
  );
  rejectsPlan(
    t,
    (f) => {
      f.containers.frontend.NetworkSettings.Networks[
        `${f.manifest.compose.project}_application`
      ].Aliases.push('backend-proxy');
    },
    'RUNTIME_PROXY_ALIAS',
  );
});
test('post-command protected drift blocks automatic rollback rather than broader mutation', (t) => {
  const f = use(t);
  const p = f.tool.plan(f.manifest);
  const docker = (m, args, ...rest) => {
    const result = f.docker(m, args, ...rest);
    if (args.includes('up')) f.containers.postgres.Id = id('foreign-change');
    return result;
  };
  const tool = createTool({ docker, locks: (_m, op) => op() });
  assert.throws(() => tool.activate(f.manifest, p.token), {
    message: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.equal(upCalls(f).length, 1);
});
test('incomplete receipt blocks new activation and rollback needs an owned receipt', (t) => {
  const f = use(t);
  assert.throws(() => f.tool.rollback(f.manifest), {
    message: 'ROLLBACK_RECEIPT_REQUIRED',
  });
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  const receiptPath = path.join(
    f.manifest.stateDirectory,
    `${f.manifest.releaseId}.json`,
  );
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  receipt.status = 'activating';
  fs.writeFileSync(receiptPath, JSON.stringify(receipt));
  assert.throws(() => f.tool.plan(f.manifest), {
    message: 'INCOMPLETE_RELEASE_USE_ROLLBACK',
  });
});
test('CLI error reports are sanitized and ambient interpolation overrides removed', (t) => {
  const f = use(t);
  f.manifest.password = 'must-not-be-logged';
  const file = path.join(f.root, 'manifest.json');
  fs.writeFileSync(file, JSON.stringify(f.manifest), { mode: 0o600 });
  let output;
  try {
    execFileSync(
      process.execPath,
      [path.join(__dirname, 'verify-release-plan.cjs'), 'plan', file],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (e) {
    output = e.stderr;
  }
  assert(output.includes('BLOCKED'));
  assert(!output.includes('must-not-be-logged'));
  const prior = process.env.HOI4_TRUSTED_PROXY_CIDRS;
  process.env.HOI4_TRUSTED_PROXY_CIDRS = 'spoof';
  try {
    assert.equal(sanitizedEnvironment().HOI4_TRUSTED_PROXY_CIDRS, undefined);
  } finally {
    if (prior === undefined) delete process.env.HOI4_TRUSTED_PROXY_CIDRS;
    else process.env.HOI4_TRUSTED_PROXY_CIDRS = prior;
  }
});
