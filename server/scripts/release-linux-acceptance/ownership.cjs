'use strict';
const crypto = require('node:crypto');
const { check, exact, sha, uuid, digits, SafetyError } = require('./safety.cjs');

function validateIdentity(value) {
  exact(value, ['pid', 'ppid', 'pgid', 'sid', 'uid', 'startTicks', 'bootId', 'executableSha256', 'cgroup'], 'PROCESS_CHANGED');
  for (const key of ['pid', 'ppid', 'pgid', 'sid']) check(Number.isSafeInteger(value[key]) && value[key] > 1, 'PROCESS_CHANGED');
  check(Number.isSafeInteger(value.uid) && value.uid > 0 && digits(value.startTicks) && value.startTicks[0] !== '0' &&
    uuid(value.bootId) && sha(value.executableSha256) &&
    /^\/hoi4-p2b\/[a-f0-9]{32}$/.test(value.cgroup), 'PROCESS_CHANGED');
}
// Only controlled model backends exist in Stage 2A. There is deliberately no
// native spawn/kill or caller-supplied PID adoption path. A future pidfd helper
// must establish kernel ownership; JSON identity fields cannot do that.
function createOwnershipRegistry({ backend, programs = {} } = {}) {
  check(!backend || ['MOCKED', 'SIMULATED'].includes(backend.evidenceKind), 'SIGNALING_DISABLED');
  const allowed = structuredClone(programs);
  const records = new WeakMap();
  const scopes = new Map();
  return Object.freeze({
    launch(role) {
      check(backend, 'SIGNALING_DISABLED');
      check(Object.hasOwn(allowed, role) && sha(allowed[role]), 'PROCESS_UNOWNED');
      const nonce = crypto.randomBytes(32).toString('hex');
      // The model launcher, not the caller, supplies identity, child reference
      // and a process-bound pidfd token in one ready-barrier transaction.
      const launched = backend.spawnOwned({role, executableSha256: allowed[role], nonce});
      validateIdentity(launched.identity);
      check(launched.identity.executableSha256 === allowed[role] && launched.child &&
        launched.readyNonce === nonce, 'PROCESS_CHANGED');
      check(![...scopes.values()].some(r => r.identity.pid === launched.identity.pid), 'PROCESS_CHANGED');
      const handle = Object.freeze({});
      const record = {identity: structuredClone(launched.identity), child: launched.child, pidfd: launched.pidfd};
      records.set(handle, record); scopes.set(handle, record);
      return handle;
    },
    describe(handle) {
      check(records.has(handle), 'PROCESS_UNOWNED');
      return Object.freeze(structuredClone(records.get(handle).identity));
    },
    signal(handle, signal) {
      check(records.has(handle), 'PROCESS_UNOWNED');
      check(['SIGINT', 'SIGTERM', 'SIGKILL'].includes(signal), 'PROCESS_UNOWNED');
      const record = records.get(handle);
      const current = backend.observe(record.child);
      validateIdentity(current);
      for (const key of Object.keys(record.identity)) check(current[key] === record.identity[key], 'PROCESS_CHANGED');
      check(record.pidfd && backend.pidfdMatches(record.pidfd, record.child), 'PIDFD_REQUIRED');
      // Only a test backend can reach this. Numeric PIDs/PGIDs are never sent.
      backend.sendPidfdSignal(record.pidfd, signal);
      return Object.freeze({status: 'PASS', scope: 'SELF_TEST', evidenceKind: backend.evidenceKind});
    },
    validateGroup(handles, pgid) {
      check(Array.isArray(handles) && handles.length > 0 && new Set(handles).size === handles.length &&
        Number.isSafeInteger(pgid) && pgid > 1, 'GROUP_REJECTED');
      for (const handle of handles) {
        check(records.has(handle), 'GROUP_REJECTED');
        const record = records.get(handle);
        const now = backend.observe(record.child); validateIdentity(now);
        check(now.pgid === pgid && Object.keys(record.identity).every(k => now[k] === record.identity[k]), 'GROUP_REJECTED');
      }
      check(handles.some(h => records.get(h).identity.pid === pgid) &&
        new Set(handles.map(h => records.get(h).identity.sid)).size === 1, 'GROUP_REJECTED');
      const observed = backend.groupMembers(pgid);
      const expected = handles.map(h => records.get(h).identity.pid).sort((a, b) => a - b);
      check(Array.isArray(observed) && JSON.stringify([...observed].sort((a, b) => a - b)) === JSON.stringify(expected), 'GROUP_REJECTED');
      return Object.freeze({executionEnabled: false, evidenceKind: backend.evidenceKind});
    },
    signalGroup() { throw new SafetyError('GROUP_REJECTED'); },
  });
}
module.exports = { validateIdentity, createOwnershipRegistry };
