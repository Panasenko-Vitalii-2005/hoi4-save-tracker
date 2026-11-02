'use strict';
const crypto = require('node:crypto');

const MESSAGES = Object.freeze({
  USAGE: 'Explicit command and supported arguments required.',
  SOURCE_PROVENANCE: 'Reviewed source-object provenance could not be established.',
  GENERATOR_MISMATCH: 'Copied generator/harness bytes do not match the reviewed package.',
  TOOLING_MISMATCH: 'Copied release tooling bytes do not match the reviewed Git source objects.',
  ARTIFACT_MISMATCH: 'Installed fixture content or artifact hashes differ from the reviewed package.',
  DESTINATION_EXISTS: 'A destination or retained preparation record already exists; no overwrite or adoption is allowed.',
  PREPARATION_APPROVAL: 'An explicit fingerprint-bound preparation or approval invocation is required.',
  CANDIDATE_CHECKED: 'Candidate files and local images were inspected; this is not image approval or scenario completion.',
  FILES_PREPARED: 'Fixture source files and candidate record prepared; operator approval remains required.',
  SOURCE_EXPORTED: 'Deterministic source package exported; no Linux provisioning or Docker validation is implied.',
  IMAGES_APPROVED: 'Reviewed image approval file created exclusively; scenario execution remains disabled.',
  IMAGE_INCOMPATIBLE: 'Image defaults or runtime compatibility evidence are unsuitable for these fixtures.',
  PROBE_BLOCKED: 'Image runtime probe is incomplete or its owned state cannot be verified; preserve all evidence.',
  PROBE_ENGINE_ERROR: 'Docker rejected an owned probe operation; inspect private evidence and preserve retained state.',
  PROBE_COMPLETED: 'Owned image compatibility probes completed; release CLI acceptance remains unexecuted.',
  EXECUTION_DISABLED: 'Acceptance scenario execution remains disabled.',
  CLEANUP_DISABLED: 'Destructive cleanup remains disabled.',
  SIGNALING_DISABLED: 'Native release process execution and signaling remain disabled.',
  COMMAND_FAILED: 'A bounded read-only command failed, timed out or produced unsafe output.',
  COMMAND_TIMEOUT: 'Read-only subprocess deadline expired; inspection is incomplete.',
  COMMAND_OUTPUT: 'Read-only subprocess output exceeded the approved bound.',
  INSPECTION_INVALID: 'Read-only inspection response is malformed or incomplete.',
  LINUX_POLICY: 'Explicit current Linux policy and operator attestation are required.',
  MOUNT_UNSAFE: 'Filesystem identity or approved mount boundary could not be established.',
  PROC_UNAVAILABLE: 'Required self process information or FD visibility is unavailable.',
  CAPABILITY_PENDING: 'Functional Linux capabilities have not been probed with explicit scratch approval.',
  CAPABILITY_UNSUPPORTED: 'A required native capability is unavailable, restricted or inconclusive.',
  MODEL_ONLY: 'Controlled model evidence only; real Linux and Docker checks remain unverified.',
  LINUX_CHECKED: 'Linux infrastructure capabilities were checked; fixture execution remains disabled.',
  NETWORK_INVALID: 'Complete, valid IPv4/IPv6 allocation and route evidence is required.',
  NETWORK_COLLISION: 'A proposed fixture subnet overlaps an existing allocation or specific host route.',
  HOST_STATE_PRESENT: 'Existing acceptance state must be retained and reviewed before a fresh run.',
  INVALID_SELECTION: 'Unknown, duplicate or malformed scenario selection.',
  INVALID_APPROVAL: 'Approval is missing, malformed or inconsistent.',
  HOST_REQUIRES_LINUX: 'Native Linux is required for environment preflight.',
  HOST_IDENTITY: 'Disposable host identity does not match explicit approval.',
  ENVIRONMENT_OVERRIDE: 'Ambient execution or Docker overrides are forbidden.',
  MISSING_PREREQUISITE: 'A required approved prerequisite is missing.',
  UNSAFE_PATH: 'Path isolation, identity or permissions could not be established.',
  FILE_CHANGED: 'A protected file changed during observation.',
  UNSAFE_SOCKET: 'Approved local Unix socket identity could not be established.',
  CONTEXT_REJECTED: 'Docker context is unknown or inconsistent.',
  DAEMON_IDENTITY: 'Docker daemon identity does not match explicit approval.',
  DAEMON_OS: 'Docker daemon must run Linux on the approved native platform.',
  UNSUPPORTED_VERSION: 'An observed runtime version is not approved.',
  FIXTURE_IDENTITY: 'Immutable fixture identity or provenance does not match approval.',
  INVENTORY_INVALID: 'Complete resource inventory is required.',
  PROJECT_COLLISION: 'Generated namespace collides with existing resources.',
  RESOURCE_UNOWNED: 'Resource is outside the explicit owned-resource allowlist.',
  CLEANUP_APPROVAL: 'Explicit scoped cleanup approval is required.',
  UNRESOLVED_STATE: 'Unresolved receipt or operation fence must be preserved.',
  PROCESS_UNOWNED: 'Process handle is not owned by this registry.',
  PROCESS_CHANGED: 'Process identity changed or authoritative observation is missing.',
  PIDFD_REQUIRED: 'A process-bound pidfd capability is required.',
  GROUP_REJECTED: 'Arbitrary or mixed process-group signaling is forbidden.',
  READ_FAILED: 'Bounded read-only observation failed; raw diagnostics suppressed.',
  READ_NOT_ALLOWED: 'Request is not in the read-only adapter allowlist.',
  PREFLIGHT_PASSED: 'Read-only Docker preflight passed; fixture execution remains disabled.',
  DISCOVERY_ONLY: 'Scenario discovery only; none of the acceptance scenarios was executed.',
  SELF_TESTS_PASSED: 'Controlled local safety self-tests passed.',
  SELF_TESTS_FAILED: 'Safety self-test assertions failed; raw diagnostics suppressed.',
  INCOMPLETE: 'Execution or observation is incomplete; no acceptance success is established.',
  ISOLATION_CHANGED: 'Resource inventory changed or evidence is incomplete.',
});

class SafetyError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.READ_FAILED);
    this.code = Object.hasOwn(MESSAGES, code) ? code : 'READ_FAILED';
  }
}
function check(condition, code) { if (!condition) throw new SafetyError(code); }
function exact(value, keys, code = 'INVALID_APPROVAL') {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), code);
  check(Object.keys(value).sort().join('\0') === [...keys].sort().join('\0'), code);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonical(value[key])]),
  );
  return value;
}
function hash(value) {
  return crypto.createHash('sha256').update(
    typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(canonical(value)),
  ).digest('hex');
}
const sha = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const imageId = value => typeof value === 'string' && value.length === 71 && /^sha256:[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && value.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const digits = value => typeof value === 'string' && value.length > 0 && value.length <= 32 && !/[^0-9]/.test(value);
module.exports = { MESSAGES, SafetyError, check, exact, hash, sha, imageId, uuid, digits };
