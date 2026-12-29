#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const v = require('./verify-release-plan.cjs');
const {audit, checkHistoryAccess} = require('./release-cold-retention.cjs');

const CREATE = ['up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', 'backend'];
const HEX = /^[a-f0-9]{64}$/;

function check(value, code) {
  if (!value) throw new v.ReleaseError(code);
}
function equal(a, b, code) {
  check(v.hash(a) === v.hash(b), code);
}
function failure(error) {
  return error instanceof v.ReleaseError && /^[A-Z0-9_]+$/.test(error.code)
    ? error.code : 'VALIDATION_OR_IO_FAILED';
}
function exists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
function isHealthy(state) {
  return state.Running && state.Health?.Status === 'healthy';
}

function createExecutor(m, incident, window, options = {}) {
  const docker = options.docker || ((args, input) => v.runDocker(m, args, 45000, input));
  const verifier = v.createTool({
    ...(options.docker ? {docker: (_m, args, _timeout, input) => docker(args, input)} : {}),
    ...(options.imageEvidence ? {imageEvidence: options.imageEvidence} : {}),
  });
  const verifyOriginal = () => verifier.checkBackendRollbackIncident(m, incident);
  const inspect = (protectedOnly = false) => verifier.inspectBackendRollback(m, incident, protectedOnly);
  const perform = options.mutate || ((args, policy) =>
    v.mutationProcess(m, args, 120000, undefined, undefined, undefined, undefined, policy));
  const lock = options.locks || v.acquireLocks;
  const coldAudit = options.audit || ((snapshot, running = null) => audit(m, snapshot, docker, running));
  const file = path.join(m.stateDirectory, m.releaseId + '.backend-rollback.json');
  const image = m.images.backend;
  const token = () => v.hash({action: 'controlled-backend-rollback-v1', manifest: v.hash(m),
    incident: v.hash(incident), exclusiveWindow: window});
  const forSide = (side) => side === 'baseline' ? m.compose.baselineFiles : m.compose.candidateFiles;
  const imageFor = (side) => side === 'baseline' ? image.previousImageId : image.imageId;

  function inspectPlan() {
    check(typeof window === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{2,127}$/.test(window),
      'EXCLUSIVE_WINDOW_EVIDENCE_REQUIRED');
    check(m.infrastructure.feedGuard && m.infrastructure.volumes['analysis-history'] &&
      m.images.backend.reference === m.images.backend.imageId &&
      m.images.backend.previousReference === m.images.backend.previousImageId &&
      m.images.backend.previousImageId !== m.images.backend.imageId,
    'CONTROLLED_ROLLBACK_SCOPE');
    check(!exists(file) && !exists(path.join(m.stateDirectory, m.releaseId + '.recovery.json')),
      'INCIDENT_OPERATION_JOURNAL_EXISTS');
    const snapshot = inspect();
    check(docker(['info', '--format', '{{.ServerVersion}}']) === '29.8.0',
      'CONTROLLED_ROLLBACK_ENGINE_VERSION');
    const backend = snapshot.containers.backend;
    check(backend && isHealthy(backend.State) && isHealthy(snapshot.containers.frontend.State),
      'MIXED_RELEASE_UNHEALTHY');
    equal(v.containerRecord(backend), incident.backend, 'INCIDENT_BACKEND_CHANGED');
    equal(backend.Config.Labels['com.docker.compose.project.config_files'],
      forSide('candidate').map((f) => f.path).join(','), 'INCIDENT_CREATOR_FILES_CHANGED');
    verifyOriginal();
    return {outcome: 'BACKEND_ROLLBACK_PLAN', releaseId: m.releaseId, services: ['backend'],
      approvalToken: token(), snapshot};
  }

  function plan() {
    const result = inspectPlan();
    checkHistoryAccess(m, docker);
    return result;
  }

  function execute(approval) {
    return lock(m, () => {
      const p = inspectPlan();
      check(HEX.test(approval) && approval === p.approvalToken, 'BACKEND_ROLLBACK_APPROVAL_MISMATCH');
      const initial = p.snapshot.containers.backend;
      const expectedRuntime = v.baselineRuntimeFingerprint(m, 'backend', initial);
      const journal = {
        schemaVersion: 1, operation: 'controlled-backend-rollback-v1',
        manifestSha256: v.hash(m), incidentSha256: v.hash(incident), approval,
        exclusiveWindow: window, originalReceiptSha256: incident.receiptSha256,
        originalFenceSha256: incident.fenceSha256, sourceBackend: incident.backend,
        sourceRuntimeFields: v.runtimeFieldHashes(m, 'backend', initial),
        status: 'prepared', operations: [],
      };
      const persist = () => v.writePrivateJson(file, journal);
      let journalCreated = false;
      let dataBefore;
      let oldStartSubmitted = false;
      let createdByAttempt;

      function mutate(label, args, policy, expectedId = policy.containerId) {
        verifyOriginal();
        const current = inspect(true).containers.backend;
        check(current?.Id === expectedId, 'BACKEND_CHANGED_BEFORE_MUTATION');
        if (policy.action !== 'stop')
          check(!current?.State.Running, 'BACKEND_ALREADY_RUNNING');
        if (!journalCreated) {
          checkHistoryAccess(m, docker);
          v.writePrivateJson(file, journal, true);
          journalCreated = true;
        }
        const entry = {step: label, at: new Date().toISOString(), result: 'submitted'};
        journal.operations.push(entry);
        persist();
        try {
          perform(args, policy);
          entry.result = 'completed';
          persist();
        } catch (error) {
          entry.result = failure(error);
          persist();
          throw error;
        }
      }
      function stop(id, label) {
        mutate(label, ['container', 'stop', '--time', '75', id], {action: 'stop', containerId: id});
        const c = inspect(true).containers.backend;
        check(c?.Id === id && !c.State.Running && c.State.Status === 'exited', 'BACKEND_STOP_UNVERIFIED');
        check(c.State.ExitCode === 0 && !c.State.OOMKilled, 'BACKEND_STOP_UNCLEAN');
        return c;
      }
      function createdIdentity(c, side, started, replaceId) {
        check(c && c.Id !== replaceId && c.Name === initial.Name && c.Image === imageFor(side) &&
          c.Config.Image === imageFor(side) && c.State.Status === 'created' && !c.State.Running &&
          Date.parse(c.Created) >= started &&
          c.Config.Labels['com.docker.compose.version'] === m.composeNoDeps.version &&
          c.Config.Labels['com.docker.compose.depends_on'] === '' &&
          c.Config.Labels['com.docker.compose.project.config_files'] === forSide(side).map((f) => f.path).join(','),
        'NEW_BACKEND_OWNERSHIP_UNVERIFIED');
      }
      function create(side, replaceId) {
        const files = forSide(side);
        const startAt = Date.now();
        let createError;
        createdByAttempt = undefined;
        try {
          mutate('create-' + side, v.composeArgs(m, files, CREATE), {
            action: 'create', project: m.compose.project, projectDirectory: m.compose.projectDirectory,
            envFile: m.compose.envFile.path, files: files.map((f) => f.path),
          }, replaceId);
        } catch (error) {
          if (failure(error) !== 'DOCKER_COMMAND_FAILED') throw error;
          createError = error;
        }
        const c = inspect(true).containers.backend;
        if (c && c.Id !== replaceId) {
          createdIdentity(c, side, startAt, replaceId);
          createdByAttempt = {id: c.Id, imageId: c.Image, side};
          journal.createdBackend = createdByAttempt;
          persist();
        }
        if (createError) throw createError;
        check(createdByAttempt, 'NEW_BACKEND_MISSING');
        return createdByAttempt.id;
      }
      function checkRuntime(c, stopped) {
        const comparable = structuredClone(c);
        // The default AppArmor profile may be reported only after initial start.
        // An explicit profile or any change in the pinned HostConfig stays strict.
        if (stopped && c.State.Status === 'created' && c.AppArmorProfile === '' &&
            initial.AppArmorProfile === 'docker-default')
          comparable.AppArmorProfile = 'docker-default';
        // On Engine 29.8.0 the created container reports an explicit false
        // for the OOM killer flag which is null after initial startup.
        if (stopped && c.State.Status === 'created' && c.HostConfig.OomKillDisable === false &&
            initial.HostConfig.OomKillDisable === null)
          comparable.HostConfig.OomKillDisable = null;
        if (!v.matchesBaselineRuntimeFingerprint(m, 'backend', comparable, expectedRuntime)) {
          const fields = v.runtimeFingerprintDifferences(m, 'backend', initial, comparable);
          journal.runtimeRefusal = {id: c.Id, fields,
            observed: v.baselineRuntimeFingerprint(m, 'backend', comparable), expected: expectedRuntime};
          persist();
          throw new v.ReleaseError('INDEPENDENT_RUNTIME_FINGERPRINT_DRIFT');
        }
      }
      function verifiedToStart(id, side) {
        const snapshot = inspect();
        const c = snapshot.containers.backend;
        check(c?.Id === id && c.Image === imageFor(side) && !c.State.Running &&
          ['created', 'exited'].includes(c.State.Status) && !c.State.OOMKilled, 'BACKEND_START_NOT_APPROVED');
        checkRuntime(c, true);
        return snapshot;
      }
      function start(id, side) {
        const staged = verifiedToStart(id, side);
        equal(verifyCold(staged), dataBefore, 'COLD_AUDIT_CHANGED_BEFORE_START');
        if (side === 'baseline') oldStartSubmitted = true;
        mutate('start-' + side, ['container', 'start', id], {action: 'start', containerId: id});
        const until = Date.now() + 90000;
        for (;;) {
          const [c] = JSON.parse(docker(['inspect', '--type', 'container', id]));
          check(c?.Id === id && c.Image === imageFor(side) && c.State.Running &&
            c.State.Health?.Status !== 'unhealthy', 'BACKEND_START_UNHEALTHY');
          if (isHealthy(c.State)) break;
          check(Date.now() < until, 'BACKEND_HEALTH_TIMEOUT');
          (options.wait || (() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)))();
        }
        const snapshot = inspect();
        check(snapshot.containers.backend?.Id === id && isHealthy(snapshot.containers.backend.State),
          'BACKEND_START_IDENTITY_CHANGED');
        checkRuntime(snapshot.containers.backend, false);
        docker(['exec', snapshot.containers.edge.Id, 'wget', '-qO', '/dev/null', '-T', '3',
          'http://backend-proxy:3001/api/readiness']);
        return snapshot;
      }
      function verifyCold(snapshot) {
        check(!snapshot.containers.backend?.State.Running, 'COLD_AUDIT_BACKEND_RUNNING');
        return coldAudit(snapshot);
      }
      function fallback() {
        const snapshot = inspect(true);
        const c = snapshot.containers.backend;
        if (c?.Id === initial.Id && isHealthy(c.State)) {
          equal(v.containerRecord(c), incident.backend, 'FALLBACK_ORIGINAL_CHANGED');
          return {outcome: 'BACKEND_RETAINED', backend: c};
        }
        check(!c || c.Id === initial.Id || c.Id === createdByAttempt?.id, 'FALLBACK_CONTAINER_UNOWNED');
        if (c?.State.Running) stop(c.Id, 'stop-failed-backend');
        const frozen = inspect(true);
        // A failed audit about the actual data or exclusivity cannot authorize startup.
        const observed = verifyCold(frozen);
        if (dataBefore) equal(observed, dataBefore, 'FALLBACK_DATA_DRIFT');
        else {
          check(!oldStartSubmitted, 'FALLBACK_DATA_BASELINE_MISSING');
          dataBefore = observed;
          journal.coldAudit = observed;
          persist();
        }
        const id = frozen.containers.backend?.Id === initial.Id
          ? initial.Id
          : create('candidate', frozen.containers.backend?.Id);
        const restored = start(id, 'candidate');
        equal(coldAudit(restored, id), dataBefore, 'FALLBACK_POST_START_DATA_DRIFT');
        return {outcome: 'BACKEND_RESTORED_TO_CANDIDATE', backend: restored.containers.backend};
      }

      try {
        stop(initial.Id, 'stop-candidate');
        dataBefore = verifyCold(inspect());
        journal.coldAudit = dataBefore;
        persist();
        const id = create('baseline', initial.Id);
        const started = start(id, 'baseline');
        equal(coldAudit(started, id), dataBefore, 'BACKEND_POST_START_DATA_DRIFT');
        verifyOriginal();
        journal.finalBackend = v.containerRecord(started.containers.backend);
        journal.finalRuntimeFields = v.runtimeFieldHashes(m, 'backend', started.containers.backend);
        journal.status = 'completed';
        persist();
        return {outcome: 'BACKEND_ROLLED_BACK', releaseId: m.releaseId, journal: file,
          backendId: id, imageId: image.previousImageId};
      } catch (error) {
        if (!journalCreated) throw error;
        journal.failure = failure(error);
        if (journal.failure === 'DOCKER_OPERATION_INDETERMINATE') {
          journal.status = 'indeterminate';
          persist();
          throw new v.ReleaseError('BACKEND_ROLLBACK_INDETERMINATE');
        }
        try {
          const restored = fallback();
          verifyOriginal();
          journal.status = 'fell-back';
          journal.finalBackend = v.containerRecord(restored.backend);
          persist();
          return {outcome: restored.outcome, releaseId: m.releaseId, journal: file,
            backendId: restored.backend.Id, imageId: restored.backend.Image,
            failedCheck: journal.failure, failed: true};
        } catch (fallbackError) {
          journal.fallbackFailure = failure(fallbackError);
          journal.status = journal.fallbackFailure === 'DOCKER_OPERATION_INDETERMINATE'
            ? 'indeterminate' : 'manual-recovery-required';
          persist();
          throw new v.ReleaseError(journal.status === 'indeterminate'
            ? 'BACKEND_ROLLBACK_INDETERMINATE' : 'BACKEND_FALLBACK_BLOCKED');
        }
      }
    });
  }

  return {plan, execute};
}

function main(argv) {
  const [command, file, evidence, window, approveFlag, approval] = argv;
  check(process.platform === 'linux' &&
    (command === 'plan' && argv.length === 4 ||
     command === 'execute' && argv.length === 6 && approveFlag === '--approve'),
  'BACKEND_ROLLBACK_USAGE');
  const m = v.loadManifest(file);
  const incident = JSON.parse(v.readProtected(evidence, true));
  const tool = createExecutor(m, incident, window);
  if (command === 'plan') {
    const {outcome, releaseId, services, approvalToken} = tool.plan();
    console.log(JSON.stringify({outcome, releaseId, services, approvalToken}));
    return;
  }
  const result = tool.execute(approval);
  console.log(JSON.stringify(result));
  if (result.failed) process.exitCode = 1;
}

module.exports = {createExecutor};
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const code = failure(error);
    const result = {outcome: 'BLOCKED', code};
    if (code === 'ANALYSIS_HISTORY_ACCESS_DENIED')
      result.detail = 'The operator must be able to read the local analysis-history volume directly.';
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  }
}
