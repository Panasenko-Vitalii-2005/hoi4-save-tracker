#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {audit} = require('./release-cold-retention.cjs');
const v = require('./verify-release-plan.cjs');

const SERVICES = ['backend', 'frontend'];
const HEX = /^[a-f0-9]{64}$/;

function check(value, code) {
  if (!value) throw new v.ReleaseError(code);
}
function same(left, right) {
  return left !== undefined && right !== undefined && v.hash(left) === v.hash(right);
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
function syncDirectory(directory) {
  if (process.platform !== 'linux') return;
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function saveOriginal(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o400);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  syncDirectory(path.dirname(file));
}

function verifySettled(m) {
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    let args;
    try { args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); }
    catch (error) { if (['ENOENT', 'ESRCH'].includes(error.code)) continue; throw error; }
    const compose = ['docker', 'docker-compose'].includes(path.basename(args[0])) &&
      (args.includes(m.compose.project) || args.includes('--project-name=' + m.compose.project));
    check(!args[1]?.endsWith('/release-docker-process.cjs') &&
      !(compose && args.some((arg) => ['up', 'down', 'start', 'stop', 'restart', 'create', 'rm'].includes(arg))),
    'DOCKER_MUTATION_STILL_RUNNING');
  }
}

function createFinalizer(m, evidence, options = {}) {
  const fingerprint = v.hash(m);
  const tool = v.createTool(options);
  const locks = options.locks || v.acquireLocks;
  const settled = options.verifySettled || verifySettled;
  const docker = options.docker || v.runDocker;
  const auditData = options.audit || ((snapshot) => audit(m, snapshot,
    (args, input) => docker(m, args, 45000, input), snapshot.containers.backend.Id));
  const receiptFile = path.join(m.stateDirectory, `${m.releaseId}.json`);
  const fenceFile = v.fencePath(m);
  const parent = path.join(path.dirname(m.stateDirectory), 'incident-archive');
  const archive = path.join(parent, `${m.releaseId}-finalized`);
  const read = (file) => v.readProtected(file, true);

  function validateEvidence() {
    v.validateManifest(m);
    check(m.composeNoDeps && !m.compatibilityProfile && same([...m.services].sort(), SERVICES) &&
      evidence?.schemaVersion === 1 && evidence.manifestSha256 === fingerprint &&
      same(Object.keys(evidence).sort(), ['containers', 'fenceSha256', 'manifestSha256', 'receiptSha256', 'schemaVersion', 'settledEvidence']) &&
      HEX.test(evidence.receiptSha256) && HEX.test(evidence.fenceSha256) &&
      typeof evidence.settledEvidence === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{2,127}$/.test(evidence.settledEvidence) &&
      same(Object.keys(evidence.containers || {}).sort(), SERVICES) &&
      SERVICES.every((name) => {
        const record = evidence.containers[name];
        return record && HEX.test(record.id) && record.id !== m.baselineContainers[name].id &&
          record.imageId === m.images[name].imageId && HEX.test(record.configurationSha256) &&
          record.status === 'running' && record.exitCode === 0;
      }) && evidence.containers.backend.id !== evidence.containers.frontend.id, 'FINALIZATION_EVIDENCE');
  }
  function verifyOriginal() {
    v.privateDirectory(m.stateDirectory);
    const receiptBytes = read(receiptFile), fenceBytes = read(fenceFile);
    check(v.hash(receiptBytes) === evidence.receiptSha256 &&
      v.hash(fenceBytes) === evidence.fenceSha256, 'FINALIZATION_ORIGINAL_DRIFT');
    return {receiptBytes, fenceBytes};
  }
  function inspect() {
    validateEvidence();
    settled(m);
    check(!exists(archive), 'FINALIZATION_ARCHIVE_EXISTS');
    const original = verifyOriginal();
    const receipt = JSON.parse(original.receiptBytes), fence = JSON.parse(original.fenceBytes);
    check(fence.releaseId === m.releaseId && fence.manifestSha256 === fingerprint &&
      fence.state === 'indeterminate' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(fence.token),
    'FINALIZATION_FENCE');
    const {backend, frontend} = evidence.containers;
    check(receipt.status === 'rollback-failed' && receipt.manifestSha256 === fingerprint &&
      receipt.activationFailure === 'ATTEMPT_RUNTIME_FINGERPRINT_DRIFT' &&
      receipt.rollbackFailure === 'BASELINE_RUNTIME_DEPENDENCIES' && same(receipt.touched, SERVICES) &&
      receipt.approval === v.hash({manifest: fingerprint, records: m.baselineContainers}) &&
      same(receipt.previousContainers, m.baselineContainers) &&
      same(receipt.infrastructure, m.infrastructure) &&
      receipt.previousReleaseId === m.rollback.releaseId && receipt.previousConfigurationSha256 === m.compose.baselineConfigSha256 &&
      same(receipt.previousContext, {project: m.compose.project, projectDirectory: m.compose.projectDirectory,
        envFile: m.compose.envFile, files: m.compose.baselineFiles}) &&
      same(receipt.previousImages, Object.fromEntries(SERVICES.map((name) => [name, {
        reference: m.images[name].previousReference, imageId: m.images[name].previousImageId,
      }]))) &&
      same(receipt.currentIds, {...Object.fromEntries(Object.entries(m.baselineContainers).map(([name, c]) => [name, c.id])), backend: backend.id}) &&
      same(receipt.currentRecords, {backend}), 'FINALIZATION_RECEIPT');
    const failed = receipt.runtimeFingerprintFailure;
    check(failed?.service === 'frontend' && failed.containerId === frontend.id &&
      failed.expected === m.baselineContainers.frontend.configurationSha256, 'FINALIZATION_DNS_EVIDENCE');
    const snapshot = tool.inspectFinalization(m, receipt, evidence.containers);
    const live = snapshot.containers.frontend;
    const before = receipt.previousRuntimeFields?.frontend;
    const after = v.runtimeFieldHashes(m, 'frontend', live);
    check(before && typeof before === 'object', 'FINALIZATION_DNS_EVIDENCE');
    const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((field) => before[field] !== after[field]).sort();
    check(fields.length > 0 && same(fields, failed.fields) &&
      fields.every((field) => v.equivalentEmptyDnsField(field, before[field], after[field])) &&
      failed.observed === v.baselineRuntimeFingerprint(m, 'frontend', live) &&
      [snapshot.before, snapshot.after].every((model) => ['dns', 'dns_opt', 'dns_search']
        .every((key) => !Object.hasOwn(model.services.frontend, key))), 'FINALIZATION_DNS_EVIDENCE');
    return {original, receipt, snapshot, fields};
  }
  function assess() {
    const value = inspect();
    const data = auditData(value.snapshot);
    verifyOriginal();
    settled(m);
    return {...value, data, token: v.hash({action: 'finalize-deployed-release-v1', evidence: v.hash(evidence)})};
  }
  function plan() {
    const reviewed = assess();
    return {outcome: 'FINALIZATION_PLAN', releaseId: m.releaseId, services: SERVICES,
      approvalToken: reviewed.token, dnsFields: reviewed.fields, artifactCount: reviewed.data.artifactCount};
  }
  function execute(approval) {
    v.validateManifest(m);
    return locks(m, () => {
      const reviewed = assess();
      check(HEX.test(approval) && approval === reviewed.token, 'FINALIZATION_APPROVAL_MISMATCH');
      check(same(reviewed.data, auditData(inspect().snapshot)), 'FINALIZATION_DATA_CHANGED');
      if (!exists(parent)) {
        v.validateAncestors(parent);
        fs.mkdirSync(parent, {mode: 0o700});
        syncDirectory(path.dirname(parent));
      }
      v.privateDirectory(parent);
      check(fs.statSync(parent).dev === fs.statSync(fenceFile).dev, 'FINALIZATION_ARCHIVE_CROSS_DEVICE');
      fs.mkdirSync(archive, {mode: 0o700});
      syncDirectory(parent);
      const originalReceipt = path.join(archive, 'original-receipt.json');
      const originalFence = path.join(archive, 'original-operation-fence.json');
      saveOriginal(originalReceipt, reviewed.original.receiptBytes);
      const record = {...reviewed.receipt, status: 'active',
        currentIds: {...reviewed.receipt.currentIds, frontend: evidence.containers.frontend.id},
        currentRecords: evidence.containers, finalization: {evidenceSha256: v.hash(evidence), approval, archive}};
      for (const key of ['activationFailure', 'rollbackFailure', 'runtimeFingerprintFailure']) delete record[key];
      v.writePrivateJson(path.join(archive, 'finalization.json'), {evidence, approval,
        activeReceiptSha256: v.hash(record), dnsFields: reviewed.fields, audit: reviewed.data}, true);
      verifyOriginal();
      check(v.hash(read(originalReceipt)) === evidence.receiptSha256, 'FINALIZATION_ARCHIVE_DRIFT');
      tool.inspectFinalization(m, reviewed.receipt, evidence.containers);
      settled(m);
      v.writePrivateJson(receiptFile, record);
      check(same(JSON.parse(read(receiptFile)), record) &&
        v.hash(read(fenceFile)) === evidence.fenceSha256 && !exists(originalFence), 'FINALIZATION_PUBLISH_DRIFT');
      // The ordinary verifier remains fenced until this final atomic move.
      fs.renameSync(fenceFile, originalFence);
      syncDirectory(path.dirname(fenceFile));
      syncDirectory(archive);
      check(v.hash(read(originalFence)) === evidence.fenceSha256, 'FINALIZATION_ARCHIVE_DRIFT');
      return {outcome: 'FINALIZED', releaseId: m.releaseId, services: SERVICES};
    });
  }
  return {plan, execute};
}

if (require.main === module) {
  try {
    const [command, file, evidenceFile, flag, approval, ...extra] = process.argv.slice(2);
    check(process.platform === 'linux' && !extra.length && file && evidenceFile &&
      (command === 'plan' && flag === undefined || command === 'execute' && flag === '--approve' && HEX.test(approval)), 'FINALIZATION_USAGE');
    const tool = createFinalizer(v.loadManifest(file), JSON.parse(v.readProtected(evidenceFile, true)));
    console.log(JSON.stringify(command === 'plan' ? tool.plan() : tool.execute(approval)));
  } catch (error) {
    const code = error instanceof v.ReleaseError ? error.code : 'FINALIZATION_VALIDATION_OR_IO_FAILED';
    console.error(JSON.stringify({outcome: 'BLOCKED', code}));
    process.exitCode = 1;
  }
}

module.exports = {createFinalizer};
