'use strict';
const { check } = require('./safety.cjs');

const names = [
  'Read-only plan', 'Manifest and authorization rejection', 'Backend-only activation',
  'Frontend-only activation', 'Backend and frontend activation', 'Verified repeated no-op',
  'Explicit authorized rollback', 'Known candidate failure and scoped recovery',
  'Second-service failure and reverse recovery', 'Protected infrastructure drift',
  'Retained baseline image unavailable', 'Retained baseline configuration unavailable',
  'Deployment lock contention', 'History-backup lock contention', 'Competing operator processes',
  'Operator parent termination', 'Native and inherited lock-FD lifetime', 'Supervisor SIGINT',
  'Supervisor SIGTERM', 'Real command timeout and escalation', 'Surviving plugin-style group',
  'Durable interrupted-mutation fence', 'Fence denies new operations',
  'Runtime image and creator identity drift', 'Stale receipt and unrelated replacement',
];
const SCENARIOS = Object.freeze(names.map((name, index) => Object.freeze({
  id: `P2B-${String(index + 1).padStart(2, '0')}`, name,
  executionEnabled: false, status: 'NOT EXECUTED', verification: 'NOT VERIFIED',
  existingEvidence: [12, 16, 17].includes(index + 1) ? 'NOT EXECUTED' : 'PARTIALLY COVERED',
})));
function selectScenarios(selection) {
  if (selection === 'all') return [...SCENARIOS];
  check(typeof selection === 'string' && /^P2B-\d{2}(?:,P2B-\d{2})*$/.test(selection), 'INVALID_SELECTION');
  const ids = selection.split(',');
  check(new Set(ids).size === ids.length, 'INVALID_SELECTION');
  return ids.map(id => {
    const scenario = SCENARIOS.find(item => item.id === id);
    check(scenario, 'INVALID_SELECTION');
    return scenario;
  });
}
module.exports = { SCENARIOS, selectScenarios };
