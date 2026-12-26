/* Mutation supervisor. No Docker socket/config is passed to tests. Its own
 * process group is detached from the operator; only its child group is signaled.
 * Inherited flock descriptors stay open until child exit has been observed. */
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const compat = require('./release-compose-compatibility.cjs');

function supervise(spec, dependencies = {}) {
  const start = dependencies.spawn || spawn;
  const signals = dependencies.signals || process;
  const later = dependencies.setTimeout || setTimeout;
  const cancel = dependencies.clearTimeout || clearTimeout;
  const kill =
    dependencies.kill || ((pid, signal) => process.kill(-pid, signal));
  const groupAlive =
    dependencies.groupAlive ||
    ((pid) => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch (error) {
        return error.code !== 'ESRCH';
      }
    });
  return new Promise((resolve) => {
    let child,
      timer,
      escalation,
      groupTimer,
      reason,
      settled = false,
      childClosed = false;
    const finish = (code, signal) => {
      if (settled) return;
      childClosed = true;
      // docker may launch a Compose plugin. PID exit alone must not drop locks
      // while its process group remains. Do not signal a reaped/reusable PID's
      // group: wait fail-closed (possibly indefinitely) for independent recovery.
      if (child?.pid && groupAlive(child.pid)) {
        reason ||= 'process-group-remains';
        groupTimer = later(() => finish(code, signal), 100);
        return;
      }
      settled = true;
      cancel(timer);
      cancel(escalation);
      cancel(groupTimer);
      signals.removeListener('SIGINT', onInt);
      signals.removeListener('SIGTERM', onTerm);
      resolve(
        reason || signal || !Number.isInteger(code)
          ? { state: 'indeterminate', reason: reason || 'child-signal' }
          : { state: 'completed', exitCode: code },
      );
    };
    const terminate = (why) => {
      if (reason || settled) return;
      reason = why;
      if (!child?.pid || childClosed) return;
      try {
        kill(child.pid, 'SIGTERM');
      } catch {
        /* still await close */
      }
      escalation = later(() => {
        if (!childClosed)
          try {
            kill(child.pid, 'SIGKILL');
          } catch {
            /* still await close */
          }
        // No optimistic unlock timer: an unkillable child keeps the supervisor
        // and locks alive. The durable fence also survives supervisor/host loss.
      }, spec.killGraceMs ?? 5000);
    };
    const onInt = () => terminate('SIGINT');
    const onTerm = () => terminate('SIGTERM');
    signals.on('SIGINT', onInt);
    signals.on('SIGTERM', onTerm);
    try {
      const bound = spec.compatibilityProfile === compat.RECOVERY ? compat.attestRecovery(spec) : null;
      if (bound && (bound.policyFingerprint !== spec.expectedPolicyFingerprint || compat.ledger()[compat.RECOVERY] !== spec.expectedProfileFingerprint)) throw Error('Compatibility binding changed');
      if (spec.compatibilityProfile !== undefined && !bound) throw Error('Unapproved compatibility profile');
      child = start(bound ? bound.docker.composeExecutable : 'docker', [...(bound ? ['--config', bound.docker.configDirectory] : []), '--context', spec.context, ...(bound ? spec.args.slice(1) : spec.args)], {
        detached: true,
        // Defense in depth if the supervisor is killed: the direct Docker
        // process also retains the same flock descriptions until it exits.
        stdio: ['ignore', 'ignore', 'ignore', 3, 4],
        env: bound ? {PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C'} : spec.env || process.env,
      });
      child.once('error', () => {
        reason ||= 'spawn-error';
        if (!child.pid) finish(null, null);
      });
      child.once('close', finish);
      timer = later(() => terminate('timeout'), spec.timeout);
    } catch {
      reason = 'spawn-error';
      finish(null, null);
    }
  });
}
async function main() {
  const spec = JSON.parse(fs.readFileSync(0, 'utf8'));
  const release = spec.args?.[0] === 'compose' &&
    JSON.stringify(spec.args.slice(-11, -1)) ===
      JSON.stringify([
        'up', '-d', '--no-deps', '--no-build', '--pull', 'never',
        '--force-recreate', '--wait', '--wait-timeout', '90',
      ]) &&
    ['backend', 'frontend'].includes(spec.args.at(-1)) &&
    spec.args.filter((v) => v === '-f').length === 5;
  if (
    process.platform !== 'linux' ||
    typeof spec.context !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(spec.context) ||
    !Array.isArray(spec.args) ||
    !spec.args.every((s) => typeof s === 'string' && !s.includes('\0')) ||
    !(spec.backendRollback ? backendRollbackArgs(spec) : release) ||
    !Number.isInteger(spec.timeout) ||
    spec.timeout < 1 ||
    spec.timeout > 120000
  )
    throw Error('Invalid supervisor request');
  // These are inherited open file descriptions, not newly opened lock paths.
  for (const fd of [3, 4])
    if (!fs.fstatSync(fd).isFile()) throw Error('Missing lock descriptor');
  const result = await supervise(spec);
  // The synchronous parent can disappear: no raw diagnostics and no EPIPE crash.
  process.stdout.on('error', () => {});
  process.stdout.write(JSON.stringify(result));
}
function backendRollbackArgs(spec) {
  const policy = spec.backendRollback;
  if (spec.compatibilityProfile !== undefined || !policy || !Array.isArray(spec.args)) return false;
  const exact = (args) => JSON.stringify(args) === JSON.stringify(spec.args);
  if (policy.action === 'stop' || policy.action === 'start') {
    if (!/^[a-f0-9]{64}$/.test(policy.containerId)) return false;
    return policy.action === 'stop'
      ? exact(['container', 'stop', '--time', '75', policy.containerId])
      : exact(['container', 'start', policy.containerId]);
  }
  const abs = (value) => typeof value === 'string' && value.startsWith('/') &&
    require('node:path').posix.resolve(value) === value;
  return policy.action === 'create' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(policy.project) &&
    abs(policy.projectDirectory) && abs(policy.envFile) &&
    Array.isArray(policy.files) && policy.files.length === 5 &&
    new Set(policy.files).size === 5 && policy.files.every(abs) &&
    exact([
      'compose', '--project-directory', policy.projectDirectory, '--project-name', policy.project,
      '--env-file', policy.envFile, ...policy.files.flatMap((file) => ['-f', file]),
      'up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', 'backend',
    ]);
}
module.exports = { supervise, backendRollbackArgs };
if (require.main === module)
  main().catch(() => {
    process.exitCode = 1;
  });
