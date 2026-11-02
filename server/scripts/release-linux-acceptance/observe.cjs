'use strict';
const { check, hash, SafetyError } = require('./safety.cjs');
const { validateInventory } = require('./fixtures.cjs');
const { selectScenarios } = require('./scenarios.cjs');
const { result } = require('./report.cjs');

function compareInventory(before, after, {complete = false, eventGap = true} = {}) {
  check(complete === true && eventGap === false, 'INVENTORY_INVALID');
  validateInventory(before); validateInventory(after);
  const map = values => new Map(values.map(v => [`${v.kind}:${v.id}`, hash(v)]));
  const a = map(before), b = map(after);
  check(a.size === b.size && [...a].every(([id, digest]) => b.get(id) === digest), 'ISOLATION_CHANGED');
  return Object.freeze({status: 'PASS', scope: 'OBSERVATION', evidenceKind: 'SIMULATED', executionEnabled: false});
}
function observationSession(selection = 'all') {
  const selected = selectScenarios(selection);
  let interrupted = false, closed = false;
  return Object.freeze({
    interrupt() { interrupted = true; },
    finish() {
      check(!closed, 'INCOMPLETE'); closed = true;
      return result({scope: 'SCENARIO', status: interrupted ? 'BLOCKED' : 'NOT EXECUTED', code: interrupted ? 'INCOMPLETE' : 'EXECUTION_DISABLED', selected});
    },
    clearFence() { throw new SafetyError('UNRESOLVED_STATE'); },
  });
}
module.exports = { compareInventory, observationSession };
