'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { fixture, id } = require('./release-test-fixture.cjs');
const {
  createTool,
  ReleaseError,
  containerRecord,
  validateAncestors,
  regular,
  readProtected,
  loadManifest,
  fencePath,
  mutationProcess,
  runtimeModel,
  hash,
} = require('./verify-release-plan.cjs');
const { supervise } = require('./release-docker-process.cjs');
const ups = (f) => f.calls.filter((a) => a.includes('up'));
function use(t, services) {
  const f = fixture(services);
  t.after(f.cleanup);
  return f;
}

test('review reproduction: identical inactive env in baseline/candidate rejects before mutation', (t) => {
  const f = use(t);
  for (const c of [f.before, f.after])
    c.services.backend.environment.BASELINE_ONLY_DRIFT = 'must-not-be-logged';
  f.refresh();
  assert.throws(() => f.tool.plan(f.manifest), {
    code: 'BASELINE_RUNTIME_ENVIRONMENT',
  });
  assert.equal(ups(f).length, 0);
  assert.deepEqual(fs.readdirSync(f.manifest.stateDirectory), []);
});
for (const [name, change] of [
  [
    'command',
    (s) => {
      s.command = ['unapproved'];
    },
  ],
  [
    'entrypoint',
    (s) => {
      s.entrypoint = ['unapproved'];
    },
  ],
  [
    'user',
    (s) => {
      s.user = '1001';
    },
  ],
  [
    'working dir',
    (s) => {
      s.working_dir = '/different';
    },
  ],
  [
    'mount',
    (s) => {
      s.volumes = [{ type: 'bind', source: '/different', target: '/data' }];
    },
  ],
  [
    'expose',
    (s) => {
      s.expose = ['4000'];
    },
  ],
  [
    'healthcheck',
    (s) => {
      s.healthcheck = { test: ['CMD', 'false'] };
    },
  ],
  [
    'restart',
    (s) => {
      s.restart = 'always';
    },
  ],
  [
    'dependency',
    (s) => {
      s.depends_on = {
        migrate: { condition: 'service_completed_successfully' },
      };
    },
  ],
  [
    'logging',
    (s) => {
      s.logging = { driver: 'none', options: {} };
    },
  ],
  [
    'unsupported critical property',
    (s) => {
      s.deploy = { resources: { limits: { memory: '1G' } } };
    },
  ],
])
  test(`baseline/runtime ${name} mismatch fails closed`, (t) => {
    const f = use(t);
    for (const c of [f.before, f.after]) change(c.services.backend);
    f.refresh();
    assert.throws(() => f.tool.plan(f.manifest));
    assert.equal(ups(f).length, 0);
  });
test('runtime Docker update cannot hide behind a valid Compose creator hash', (t) => {
  for (const mutate of [
    (c) => {
      c.HostConfig.Privileged = true;
    },
    (c) => {
      c.HostConfig.Memory = 1234;
    },
    (c) => {
      c.HostConfig.PortBindings = { '3001/tcp': [{ HostPort: '3001' }] };
    },
  ]) {
    const f = use(t);
    mutate(f.containers.backend);
    // Even a fresh operator fingerprint cannot bless non-equivalent runtime.
    f.manifest.baselineContainers.backend = containerRecord(
      f.containers.backend,
    );
    assert.throws(() => f.tool.plan(f.manifest));
    assert.equal(ups(f).length, 0);
  }
});
test('missing/changed creator evidence fails closed, independent of approved fingerprints', (t) => {
  for (const key of [
    'com.docker.compose.config-hash',
    'com.docker.compose.version',
    'com.docker.compose.image',
    'com.docker.compose.project.working_dir',
  ]) {
    const f = use(t);
    delete f.containers.backend.Config.Labels[key];
    assert.throws(() => f.tool.plan(f.manifest));
    assert.equal(ups(f).length, 0);
  }
});
test('a fresh runtime fingerprint cannot substitute for independent Compose creator identity', (t) => {
  const f = use(t);
  f.containers.backend.Config.Labels['com.docker.compose.config-hash'] =
    '0'.repeat(64);
  f.manifest.baselineContainers.backend = containerRecord(f.containers.backend);
  assert.throws(() => f.tool.plan(f.manifest), {
    code: 'BASELINE_COMPOSE_IDENTITY',
  });
});
test('image reference spelling may differ only when resolved identity and creator evidence agree', (t) => {
  const f = use(t);
  f.containers.backend.Config.Image = 'fixture/old-tag:retained';
  const intent = structuredClone(f.before.services.backend);
  intent.image = f.containers.backend.Config.Image;
  f.containers.backend.Config.Labels['com.docker.compose.config-hash'] =
    hash(intent);
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
});
test('literal dollars compare as raw runtime values without environment expansion', (t) => {
  const f = use(t);
  for (const config of [f.before, f.after])
    config.services.backend.environment.LITERAL = '$${NOT_A_SECRET}-$$$$';
  f.containers.backend.Config.Env.push('LITERAL=${NOT_A_SECRET}-$$');
  f.containers.backend.Config.Labels['com.docker.compose.config-hash'] = hash(
    f.before.services.backend,
  );
  f.manifest.baselineContainers.backend = containerRecord(f.containers.backend);
  f.refresh();
  assert.equal(runtimeModel('$${X}-$$$$'), '${X}-$$');
  assert.equal(f.tool.plan(f.manifest).outcome, 'PLAN');
});
test('inherited health settings and image labels cannot silently change under a Compose override', (t) => {
  for (const field of ['Healthcheck', 'Labels']) {
    const f = use(t);
    for (const config of [f.before, f.after])
      config.services.backend.healthcheck = { test: ['CMD', 'true'] };
    f.refresh();
    const tool = createTool({
      docker: (m, args, ...rest) => {
        const result = f.docker(m, args, ...rest);
        if (args[0] !== 'image') return result;
        const data = JSON.parse(result);
        data[0].Config[field] =
          field === 'Healthcheck'
            ? { Interval: args[2] === m.images.backend.reference ? 200 : 100 }
            : {
                unapproved:
                  args[2] === m.images.backend.reference ? 'new' : 'old',
              };
        return JSON.stringify(data);
      },
    });
    assert.throws(() => tool.plan(f.manifest), {
      code: 'IMAGE_DEFAULT_CONFIG_CHANGE',
    });
    assert.equal(ups(f).length, 0);
  }
});
test('rollback validates baseline/runtime equivalence before choosing targets', (t) => {
  const f = use(t);
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  f.containers.backend.HostConfig.Memory = 100;
  assert.throws(() => f.tool.rollback(f.manifest), {
    code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.equal(ups(f).length, 1);
});
test('stale receipt cannot roll back a newer unrelated container', (t) => {
  const f = use(t);
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  f.containers.backend.Id = id('newer-unrelated-release');
  assert.throws(() => f.tool.rollback(f.manifest), {
    code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.equal(ups(f).length, 1);
});

function processFixture() {
  const signals = new EventEmitter(),
    child = new EventEmitter();
  child.pid = 4321;
  const timers = [],
    killed = [];
  let started;
  const dependencies = {
    signals,
    spawn: (...args) => {
      started = args;
      return child;
    },
    setTimeout: (cb, ms) => {
      const v = { cb, ms };
      timers.push(v);
      return v;
    },
    clearTimeout: (v) => {
      if (v) v.cleared = true;
    },
    kill: (pid, signal) => killed.push({ pid, signal }),
    groupAlive: () => false,
  };
  return {
    signals,
    child,
    timers,
    killed,
    dependencies,
    started: () => started,
  };
}
for (const exitCode of [0, 1])
  test(`supervisor observes normal child exit ${exitCode} before completion/unlock`, async () => {
    const f = processFixture();
    let resolved = false;
    const promise = supervise(
      { context: 'fixture', args: ['compose', 'up'], timeout: 100 },
      f.dependencies,
    ).then((v) => {
      resolved = true;
      return v;
    });
    await Promise.resolve();
    assert.equal(resolved, false);
    assert.equal(f.started()[0], 'docker');
    assert.equal(f.started()[2].detached, true);
    assert.deepEqual(f.started()[2].stdio, [
      'ignore',
      'ignore',
      'ignore',
      3,
      4,
    ]);
    assert.equal(f.signals.listenerCount('SIGTERM'), 1);
    f.child.emit('close', exitCode, null);
    assert.deepEqual(await promise, { state: 'completed', exitCode });
    assert.equal(f.signals.listenerCount('SIGTERM'), 0);
    assert.equal(f.killed.length, 0);
  });
for (const signal of ['SIGINT', 'SIGTERM', 'timeout'])
  test(`supervisor ${signal}: targeted group termination, no early release, indeterminate result`, async () => {
    const f = processFixture();
    let done = false;
    const promise = supervise(
      {
        context: 'fixture',
        args: ['compose', 'up'],
        timeout: 100,
        killGraceMs: 50,
      },
      f.dependencies,
    ).then((v) => {
      done = true;
      return v;
    });
    if (signal === 'timeout') f.timers[0].cb();
    else f.signals.emit(signal);
    f.signals.emit('SIGTERM'); // repeated signals must not target unrelated processes
    assert.deepEqual(f.killed, [{ pid: 4321, signal: 'SIGTERM' }]);
    await Promise.resolve();
    assert.equal(done, false);
    f.timers.at(-1).cb();
    assert.equal(f.killed.at(-1).signal, 'SIGKILL');
    await Promise.resolve();
    assert.equal(done, false); // even KILL is not exit observation
    f.child.emit('close', null, 'SIGKILL');
    assert.deepEqual(await promise, { state: 'indeterminate', reason: signal });
  });
test('supervisor spawn failure and externally signaled child are indeterminate', async () => {
  const f = processFixture();
  f.child.pid = undefined;
  const p = supervise(
    { context: 'fixture', args: [], timeout: 100 },
    f.dependencies,
  );
  f.child.emit('error', Error('secret child diagnostics'));
  assert.equal((await p).state, 'indeterminate');
  const g = processFixture();
  const q = supervise(
    { context: 'fixture', args: [], timeout: 100 },
    g.dependencies,
  );
  g.child.emit('close', null, 'SIGTERM');
  assert.equal((await q).state, 'indeterminate');
});
test('supervisor retains lifetime while a plugin process group outlives its parent', async () => {
  const f = processFixture();
  let alive = true,
    done = false;
  f.dependencies.groupAlive = () => alive;
  const p = supervise(
    { context: 'fixture', args: [], timeout: 100 },
    f.dependencies,
  ).then((v) => {
    done = true;
    return v;
  });
  f.child.emit('close', 0, null);
  await Promise.resolve();
  assert.equal(done, false);
  f.signals.emit('SIGTERM');
  assert.equal(f.killed.length, 0);
  f.timers.at(-1).cb();
  await Promise.resolve();
  assert.equal(done, false);
  alive = false;
  f.timers.at(-1).cb();
  assert.equal((await p).state, 'indeterminate');
});
test('mutation parent launches isolated supervisor with inherited lock descriptions and no outer unlock timeout', () => {
  let options;
  const runner = (_file, _args, spec) => {
    options = spec;
    return { status: 0, stdout: '{"state":"completed","exitCode":0}' };
  };
  assert.equal(
    mutationProcess(
      { docker: { context: 'fixture' } },
      ['compose', 'up'],
      120000,
      runner,
      [10, 11],
      'linux',
    ),
    '',
  );
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe', 10, 11]);
  assert.equal(options.detached, true);
  assert.equal(options.timeout, undefined);
  for (const result of [
    { status: 0, stdout: '{"state":"indeterminate"}' },
    { status: null, signal: 'SIGTERM' },
    { error: Error('secret') },
    undefined,
  ])
    assert.throws(
      () =>
        mutationProcess(
          { docker: { context: 'fixture' } },
          [],
          1,
          () => result,
          [10, 11],
          'linux',
        ),
      { code: 'DOCKER_OPERATION_INDETERMINATE' },
    );
  assert.throws(() => mutationProcess({}, [], 1, runner, [], 'linux'), {
    code: 'MUTATION_LOCKS_REQUIRED',
  });
  assert.throws(
    () =>
      mutationProcess(
        { docker: { context: 'fixture' } },
        [],
        1,
        () => {
          throw Error('unknown spawn failure');
        },
        [10, 11],
        'linux',
      ),
    { code: 'DOCKER_OPERATION_INDETERMINATE' },
  );
});
test('uncertain mutation persists a shared fence and never attempts automatic rollback', (t) => {
  const f = use(t, ['backend', 'frontend']);
  const tool = createTool({
    locks: (_m, op) => op(),
    docker: (m, args, ...rest) => {
      const result = f.docker(m, args, ...rest);
      if (args.includes('up'))
        throw new ReleaseError('DOCKER_OPERATION_INDETERMINATE');
      return result;
    },
  });
  assert.throws(() => tool.activate(f.manifest, tool.plan(f.manifest).token), {
    code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
  });
  assert.equal(ups(f).length, 1);
  const fence = JSON.parse(fs.readFileSync(fencePath(f.manifest)));
  assert.equal(fence.state, 'indeterminate');
  const receipt = JSON.parse(
    fs.readFileSync(
      path.join(f.manifest.stateDirectory, `${f.manifest.releaseId}.json`),
    ),
  );
  assert.equal(receipt.status, 'indeterminate');
  for (const other of [
    f.manifest,
    { ...f.manifest, releaseId: 'unrelated-later-release' },
  ]) {
    const fresh = createTool({ docker: f.docker, locks: (_m, op) => op() });
    assert.throws(() => fresh.plan(other), {
      code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
    });
    assert.throws(() => fresh.activate(other, '0'.repeat(64)), {
      code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
    });
    assert.throws(() => fresh.rollback(other), {
      code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
    });
  }
  assert.equal(ups(f).length, 1);
});
test('durable in-progress fence exists before child activity; concurrent/restarted tool cannot overlap', (t) => {
  const f = use(t);
  const observer = createTool({ docker: f.docker, locks: (_m, op) => op() });
  let observed = false;
  const tool = createTool({
    locks: (_m, op) => op(),
    docker: (m, args, ...rest) => {
      if (args.includes('up')) {
        observed = true;
        assert.equal(
          JSON.parse(fs.readFileSync(fencePath(m))).state,
          'in-progress',
        );
        assert.throws(() => observer.activate(m, '0'.repeat(64)), {
          code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
        });
      }
      return f.docker(m, args, ...rest);
    },
  });
  assert.equal(
    tool.activate(f.manifest, tool.plan(f.manifest).token).outcome,
    'ACTIVATED',
  );
  assert(observed);
  assert.equal(fs.existsSync(fencePath(f.manifest)), false);
});
test('unsettled fence survives without a live PID/receipt; ordinary completion and verified rollback clear it', (t) => {
  const f = use(t);
  fs.writeFileSync(fencePath(f.manifest), '{}', { mode: 0o600 });
  assert.throws(() => f.tool.plan(f.manifest), {
    code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
  });
  fs.unlinkSync(fencePath(f.manifest)); // synthetic operator reconciliation only
  f.faults.failedActivations = 1;
  assert.equal(
    f.tool.activate(f.manifest, f.tool.plan(f.manifest).token).outcome,
    'ROLLED_BACK',
  );
  assert.equal(fs.existsSync(fencePath(f.manifest)), false);
});
test('uncertain explicit rollback retains its fence and never reports successful rollback', (t) => {
  const f = use(t);
  f.tool.activate(f.manifest, f.tool.plan(f.manifest).token);
  const tool = createTool({
    locks: (_m, op) => op(),
    docker: (m, args, ...rest) => {
      const result = f.docker(m, args, ...rest);
      if (args.includes('up'))
        throw new ReleaseError('DOCKER_OPERATION_INDETERMINATE');
      return result;
    },
  });
  assert.throws(() => tool.rollback(f.manifest), {
    code: 'ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED',
  });
  assert.equal(ups(f).length, 2);
  assert.equal(
    JSON.parse(fs.readFileSync(fencePath(f.manifest))).state,
    'indeterminate',
  );
  assert.throws(() => f.tool.plan(f.manifest), {
    code: 'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
  });
});

function tree(file, changes = {}) {
  const parents = new Map();
  let current = path.parse(file).root;
  parents.set(current, { uid: 0, mode: 0o755 });
  for (const part of path
    .relative(current, path.dirname(file))
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part);
    parents.set(current, { uid: 1000, mode: 0o700 });
  }
  for (const [k, v] of Object.entries(changes))
    Object.assign(parents.get(k), v);
  return {
    lstatSync: (dir) => ({
      ...parents.get(dir),
      isDirectory: () => true,
      isSymbolicLink: () => Boolean(parents.get(dir).symlink),
    }),
  };
}
test('parent validation: private operator directories and trusted sticky boundary accepted', () => {
  const file = path.resolve('parent-fixture', 'operator', 'manifest.json');
  const owner = (s) => [0, 1000].includes(s.uid);
  validateAncestors(file, tree(file), 'linux', owner);
  const sticky = path.dirname(path.dirname(file));
  validateAncestors(
    file,
    tree(file, { [sticky]: { uid: 0, mode: 0o1777 } }),
    'linux',
    owner,
  );
});
test('parent validation: nonsticky writable, untrusted owner, symlink and sticky/untrusted child rejected', () => {
  const file = path.resolve('parent-fixture', 'operator', 'manifest.json'),
    parent = path.dirname(file),
    sticky = path.dirname(parent);
  const owner = (s) => [0, 1000].includes(s.uid);
  for (const changes of [
    { [parent]: { mode: 0o777 } },
    { [parent]: { uid: 2000 } },
    { [parent]: { symlink: true } },
    { [sticky]: { uid: 0, mode: 0o1777 }, [parent]: { uid: 2000 } },
  ])
    assert.throws(() =>
      validateAncestors(file, tree(file, changes), 'linux', owner),
    );
  assert.throws(() =>
    validateAncestors(
      `${path.dirname(file)}${path.sep}..${path.sep}operator${path.sep}manifest.json`,
    ),
  );
});
test('protected reads accept regular canonical files and reject hard-linked inputs', (t) => {
  const f = use(t);
  const p = f.manifest.compose.envFile.path;
  assert(readProtected(p, true).includes('SYNTHETIC_PASSWORD'));
  const linked = path.join(f.root, 'linked.env');
  fs.linkSync(p, linked);
  assert.throws(() => regular(p, true), { code: 'UNSAFE_FILE' });
  assert.throws(() => regular(linked, true), { code: 'UNSAFE_FILE' });
});
test('manifest read uses the protected reader and rejects traversal aliases', (t) => {
  const f = use(t);
  const p = path.join(f.root, 'manifest.json');
  fs.writeFileSync(p, JSON.stringify(f.manifest), { mode: 0o600 });
  assert.equal(loadManifest(p).releaseId, f.manifest.releaseId);
  assert.throws(
    () =>
      loadManifest(
        `${f.root}${path.sep}receipts${path.sep}..${path.sep}manifest.json`,
      ),
    { code: 'ABSOLUTE_PATH_REQUIRED' },
  );
});
test('protected reader detects concurrent modification through the opened file', (t) => {
  const f = use(t),
    file = f.manifest.compose.envFile.path;
  const io = {
    ...fs,
    readFileSync: (fd) => {
      const content = fs.readFileSync(fd);
      fs.writeFileSync(file, 'changed-after-read-with-a-different-length');
      return content;
    },
  };
  assert.throws(() => readProtected(file, true, io), { code: 'FILE_REPLACED' });
});
