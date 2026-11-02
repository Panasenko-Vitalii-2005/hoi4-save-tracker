'use strict';
const { MESSAGES, SafetyError, check, exact, sha } = require('./safety.cjs');
const { SCENARIOS } = require('./scenarios.cjs');
const {publicHost, CAPABILITIES} = require('./linux-host.cjs');
const {cidr} = require('./network.cjs');
const compat = require('../release-compose-compatibility.cjs');

const STATUSES = Object.freeze(['PASS', 'FAIL', 'BLOCKED', 'NOT EXECUTED']);
const EVIDENCE = Object.freeze(['SIMULATED', 'MOCKED', 'LOCAL_ARTIFACT_GENERATION', 'REAL_LINUX_FILE_PREPARATION', 'REAL_LINUX_READ_ONLY', 'REAL_DOCKER_READ_ONLY', 'REAL_DOCKER', 'REAL_OPERATOR_CLI', 'NONE']);
function result({scope, status, evidenceKind = 'NONE', code, selected = [], counts, evidence, hostEvidence, networkEvidence, dockerEvidence} = {}) {
  check(['CLI', 'FIXTURE_PREPARATION', 'FIXTURE_CANDIDATE', 'LINUX_HOST', 'PREFLIGHT', 'SELF_TEST', 'DISCOVERY', 'SCENARIO', 'OBSERVATION'].includes(scope) &&
    STATUSES.includes(status) && EVIDENCE.includes(evidenceKind) && Object.hasOwn(MESSAGES, code), 'INVALID_APPROVAL');
  const scenarioIds = selected.map(s => typeof s === 'string' ? s : s.id);
  check(new Set(scenarioIds).size === scenarioIds.length && scenarioIds.every(id => SCENARIOS.some(s => s.id === id)), 'INVALID_SELECTION');
  // Claimed evidence cannot enable acceptance PASS in this implementation stage.
  const acceptance = scope === 'SCENARIO';
  if (scope === 'LINUX_HOST' && status === 'PASS' && evidenceKind === 'REAL_LINUX_READ_ONLY') {
    check(hostEvidence && CAPABILITIES.every(k => hostEvidence.capabilities?.[k] === 'SUPPORTED'), 'INCOMPLETE');
  }
  if (scope === 'PREFLIGHT' && status === 'PASS' && evidenceKind === 'REAL_DOCKER_READ_ONLY') {
    check(hostEvidence && networkEvidence && dockerEvidence && evidence, 'INCOMPLETE');
  }
  const incompleteInfrastructure = ['LINUX_HOST', 'PREFLIGHT', 'FIXTURE_CANDIDATE'].includes(scope) && status === 'PASS' &&
    evidenceKind !== (scope === 'LINUX_HOST' ? 'REAL_LINUX_READ_ONLY' : 'REAL_DOCKER_READ_ONLY');
  const publicCode = incompleteInfrastructure ? ['MOCKED', 'SIMULATED'].includes(evidenceKind) ? 'MODEL_ONLY' : 'INCOMPLETE' :
    acceptance && code !== 'INCOMPLETE' ? 'EXECUTION_DISABLED' : code;
  const safe = {
    schemaVersion: 2, stage: '2B-2', scope, status: incompleteInfrastructure || (acceptance && status !== 'BLOCKED') ? 'NOT EXECUTED' : status,
    evidenceKind, code: publicCode, message: MESSAGES[publicCode],
    executionEnabled: false, phase2bComplete: false, e4: {status: 'BLOCKED', reason: 'EVENTS_OBSERVER_NOT_IMPLEMENTED'},
    composeSdkApiEvidence: 'SOURCE_DERIVED_WIRE_UNVERIFIED',
    authorization: {
      selfTests: scope === 'SELF_TEST' ? status : 'NOT EXECUTED',
      linuxCapabilities: scope === 'LINUX_HOST' && evidenceKind === 'REAL_LINUX_READ_ONLY' ? status : 'NOT EXECUTED',
      dockerPreflight: scope === 'PREFLIGHT' && evidenceKind === 'REAL_DOCKER_READ_ONLY' ? status : 'NOT EXECUTED',
      fixtureExecution: 'DISABLED', acceptanceCompletion: 'NOT EXECUTED',
    },
    scenarios: SCENARIOS.map(s => ({id: s.id, name: s.name, selected: scenarioIds.includes(s.id),
      status: 'NOT EXECUTED', verification: 'NOT VERIFIED', existingEvidence: s.existingEvidence})),
  };
  if (hostEvidence) safe.hostEvidence = {...publicHost(hostEvidence), evidenceKind:
    ['REAL_LINUX_READ_ONLY', 'REAL_DOCKER_READ_ONLY'].includes(evidenceKind) ? 'REAL_LINUX_READ_ONLY' : 'MOCKED'};
  if (networkEvidence) {
    exact(networkEvidence, ['fingerprint', 'proposedSubnets', 'reservation', 'ipv6Inspected']);
    check(sha(networkEvidence.fingerprint) && networkEvidence.reservation === 'NOT RESERVED' && networkEvidence.ipv6Inspected === true &&
      Array.isArray(networkEvidence.proposedSubnets) && networkEvidence.proposedSubnets.length === 3 &&
      networkEvidence.proposedSubnets.every(s => {const c = cidr(s); return c.family === 4 && c.value === c.start;}), 'NETWORK_INVALID');
    safe.networkEvidence = {...networkEvidence, proposedSubnets: [...networkEvidence.proposedSubnets]};
  }
  if (dockerEvidence) {
    const keys = ['context', 'endpoint', 'daemonId', 'daemonOS', 'architecture', 'engineVersion', 'composeVersion', 'clientVersion', 'proposedProject', 'resourceCount', 'compatibilityProfile', 'directApi', 'composeSdkApi', 'minApi', 'maxApi', 'creatorVersion'];
    exact(dockerEvidence, keys);
    const d = dockerEvidence, profile = compat.profile(d.compatibilityProfile);
    check(d.context === 'default' && d.endpoint === 'unix:///var/run/docker.sock' && typeof d.daemonId === 'string' && !/\s/.test(d.daemonId) &&
      /^[a-zA-Z0-9][a-zA-Z0-9:-]{5,127}$/.test(d.daemonId) && d.daemonOS === 'linux' && d.architecture === 'amd64' &&
      d.engineVersion === profile.engineVersion && d.clientVersion === profile.clientVersion && d.composeVersion === profile.cliVersion &&
      d.directApi === profile.directApi && d.composeSdkApi === profile.composeSdkApi && d.minApi === profile.minApi && d.maxApi === profile.maxApi && d.creatorVersion === profile.creatorVersion &&
      typeof d.proposedProject === 'string' && /^hoi4-p2b-[a-f0-9]{32}$/.test(d.proposedProject) && !/\s/.test(d.proposedProject) &&
      Number.isSafeInteger(d.resourceCount) && d.resourceCount >= 0 && d.resourceCount <= 4096, 'INSPECTION_INVALID');
    safe.dockerEvidence = Object.fromEntries(keys.map(k => [k, d[k]]));
  }
  if (counts) {
    const keys = ['tests', 'passed', 'failed', 'skipped', 'cancelled'];
    check(keys.every(k => Number.isSafeInteger(counts[k]) && counts[k] >= 0), 'INCOMPLETE');
    safe.counts = Object.fromEntries(keys.map(k => [k, counts[k]]));
  }
  if (evidence) {
    const fingerprints = ['hostFingerprint', 'fixtureFingerprint', 'daemonFingerprint', 'socketFingerprint', 'inventoryFingerprint'];
    exact(evidence, [...fingerprints, 'sourceRevision', 'engineVersion']);
    check(fingerprints.every(k => sha(evidence[k])) && typeof evidence.sourceRevision === 'string' &&
      evidence.sourceRevision.length === 40 && /^[a-f0-9]{40}$/.test(evidence.sourceRevision) &&
      dockerEvidence && evidence.engineVersion === dockerEvidence.engineVersion, 'INVALID_APPROVAL');
    safe.evidence = Object.fromEntries([...fingerprints, 'sourceRevision', 'engineVersion'].map(k => [k, evidence[k]]));
  }
  return safe;
}
function failure(error, scope = 'CLI') {
  const report=result({scope, status: 'BLOCKED', code: error instanceof SafetyError ? error.code : 'READ_FAILED',
    evidenceKind: error instanceof SafetyError && EVIDENCE.includes(error.evidenceKind) ? error.evidenceKind : 'NONE'});
  if(error instanceof SafetyError&&error.probeDiagnostic)try{
    report.probeDiagnostic=require('./fixture-probe.cjs').publicDiagnostic(error.probeDiagnostic);
  }catch{ /* Never forward arbitrary diagnostic text or fields. */ }
  return report;
}
function humanSummary(report) {
  // Reproject rather than interpolating untrusted message/diagnostic fields.
  check(report?.stage === '2B-2' && STATUSES.includes(report.status) && Object.hasOwn(MESSAGES, report.code), 'INVALID_APPROVAL');
  let detail='';
  if(report.probeDiagnostic)try{
    const d=require('./fixture-probe.cjs').publicDiagnostic(report.probeDiagnostic);
    detail=`Probe ${d.role}: phase=${d.phase}, state=${d.status}, exit=${d.exitCode??'unknown'}, OOMKilled=${d.oomKilled??'unknown'}, State.Error=${d.stateErrorClass}, logs=${d.logBytes} bytes, privateEvidence=${d.evidenceRecorded}.\n`;
    if(d.transport)detail+=`Docker ${d.transport.operation}: HTTP=${d.transport.httpStatus}, error=${d.transport.errorClass}.\n`;
  }catch{ /* Invalid diagnostics never become terminal text. */ }
  return `Stage 2B-2 ${report.status}: ${MESSAGES[report.code]}\n${detail}25 acceptance scenarios remain NOT EXECUTED; 0 VERIFIED.\n`;
}
function selfTestResult(completion) {
  if (completion.signal || completion.error || completion.status === null) return result({
    scope: 'SELF_TEST', status: 'BLOCKED', evidenceKind: 'MOCKED', code: 'INCOMPLETE',
  });
  const raw = typeof completion.stdout === 'string' ? completion.stdout : '';
  const read = name => Number(raw.match(new RegExp(`^# ${name} (\\d+)$`, 'm'))?.[1]);
  const counts = {tests: read('tests'), passed: read('pass'), failed: read('fail'), skipped: read('skipped'), cancelled: read('cancelled')};
  const plan = Number(raw.match(/^1\.\.(\d+)$/m)?.[1]);
  const todo = read('todo');
  const complete = Object.values(counts).every(Number.isSafeInteger) && counts.tests > 0 && plan === counts.tests &&
    todo === 0 && counts.passed + counts.failed + counts.skipped + counts.cancelled === counts.tests;
  if (!complete || counts.cancelled || counts.skipped) return result({scope: 'SELF_TEST', status: 'BLOCKED', evidenceKind: 'MOCKED', code: 'INCOMPLETE'});
  const passed = completion.status === 0 && counts.failed === 0 && counts.passed === counts.tests;
  return result({scope: 'SELF_TEST', status: passed ? 'PASS' : 'FAIL', evidenceKind: 'MOCKED',
    code: passed ? 'SELF_TESTS_PASSED' : 'SELF_TESTS_FAILED', counts});
}
module.exports = { STATUSES, EVIDENCE, result, failure, humanSummary, selfTestResult };
