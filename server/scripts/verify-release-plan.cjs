/* Image-only application releases. Docker/config output never reaches the console. */
'use strict';
const compat = require('./release-compose-compatibility.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { validateProxy } = require('./verify-trusted-proxy-compose.cjs');
const {
  verifyCreatorImage,
  readImageEvidence,
  readDaemonEvidence,
} = require('./release-image-identity.cjs');
const {
  verifyRuntimeService,
  effectiveHealth,
} = require('./release-runtime.cjs');

const SERVICES = ['backend', 'frontend', 'edge', 'postgres', 'migrate'];
const SCOPED_COMPOSE_VERSION = '5.5.1';
const ROLES = ['base', 'privateAlpha', 'releaseBase', 'releaseImages', 'proxy'];
const ID = /^sha256:[a-f0-9]{64}$/;
const HEX = /^[a-f0-9]{64}$/;
const REF = /^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[a-f0-9]{64}$/;
const FEEDGUARD_PATH = '/feedguard/*';
const FEEDGUARD_NAME = 'feedguard-static';
const FEEDGUARD_UPSTREAM = `${FEEDGUARD_NAME}:8080`;
const RUNTIME_METADATA_KEYS = {
  backend: ['NODE_VERSION'],
  frontend: ['NGINX_VERSION', 'ACME_VERSION', 'NJS_VERSION', 'NJS_RELEASE'],
};
// Opt-in, image-pair-bound representation equivalence; never a generic ignore list.
const IMAGE_CONFIG_EQUIVALENCE = 'docker-empty-defaults-208edce-7115722-v1';
const EQUIVALENT_IMAGE_PAIRS = {
  backend: ['sha256:208edce139700efad7f29710cf0cee9786f72e878845bb2200494f522d5c9086',
    'sha256:76bb33d0cde8c1a68fa6b586cfea505ee4f7f3586ce06ede33d5639b745870ef'],
  frontend: ['sha256:7115722c96c3343fceb12a6e2271f99bba85a9611d1b6314432df380b1a7b645',
    'sha256:4ac784388aace991e88e6ad6a5b4118fe290ad23a77ae4713f4a0eee03c4c89b'],
};
const EQUIVALENT_CONFIG_FIELDS = {
  backend: { Labels: null, OnBuild: null, User: '', Volumes: null },
  frontend: { OnBuild: null, User: '', Volumes: null },
};
class ReleaseError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
function failureCode(error) {
  return error instanceof ReleaseError && /^[A-Z0-9_]+$/.test(error.code)
    ? error.code : 'VALIDATION_OR_IO_FAILED';
}
function check(value, code) {
  if (!value) throw new ReleaseError(code);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
function hash(value) {
  return crypto
    .createHash('sha256')
    .update(
      typeof value === 'string' || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(canonical(value)),
    )
    .digest('hex');
}
function equal(a, b, code) {
  check(hash(a) === hash(b), code);
}
// Compose's emitted model doubles literal dollars for round-tripping. Runtime
// inspect is raw: undo escaping once, never shell expansion/interpolation.
function runtimeModel(value) {
  if (typeof value === 'string') return value.replaceAll('$$', '$');
  if (Array.isArray(value)) return value.map(runtimeModel);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, runtimeModel(v)]),
    );
  return value;
}
function keys(value, expected, code = 'MANIFEST_SCHEMA') {
  check(value && typeof value === 'object' && !Array.isArray(value), code);
  equal(Object.keys(value).sort(), [...expected].sort(), code);
}
function absolute(value) {
  check(
    typeof value === 'string' &&
      path.isAbsolute(value) &&
      !value.includes('\0') &&
      value === path.resolve(value),
    'ABSOLUTE_PATH_REQUIRED',
  );
  return path.resolve(value);
}
function trustedOwner(info) {
  return (
    info.uid === 0 ||
    info.uid === process.getuid() ||
    (process.getuid() === 0 &&
      /^\d+$/.test(process.env.SUDO_UID || '') &&
      info.uid === Number(process.env.SUDO_UID))
  );
}
// No untrusted ancestor may rename a protected input, lock or receipt directory.
// A root/operator-owned sticky ancestor (e.g. /tmp) protects the next trusted
// component from other users; an ordinary writable directory does not.
function validateAncestors(
  file,
  io = fs,
  platform = process.platform,
  owner = trustedOwner,
) {
  const resolved = absolute(file);
  const root = path.parse(resolved).root;
  const components = [root];
  let current = root;
  for (const part of path
    .relative(root, path.dirname(resolved))
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part);
    components.push(current);
  }
  for (const dir of components) {
    const info = io.lstatSync(dir);
    check(
      info.isDirectory() && !info.isSymbolicLink(),
      'UNSAFE_PATH_COMPONENT',
    );
    if (platform !== 'win32') {
      check(owner(info), 'UNTRUSTED_PATH_OWNER');
      check(
        (info.mode & 0o022) === 0 || (info.mode & 0o1000) !== 0,
        'WRITABLE_PATH_COMPONENT',
      );
    }
  }
}
function regular(file, privateFile = false) {
  validateAncestors(file);
  const info = fs.lstatSync(file);
  check(
    info.isFile() && !info.isSymbolicLink() && info.nlink === 1,
    'UNSAFE_FILE',
  );
  check(fs.realpathSync(file) === path.resolve(file), 'SYMLINK_PATH');
  if (process.platform !== 'win32') {
    check(
      (info.mode & (privateFile ? 0o077 : 0o022)) === 0,
      'PRIVATE_FILE_PERMISSIONS',
    );
    check(trustedOwner(info), 'PRIVATE_FILE_OWNER');
  }
  return info;
}
function readProtected(file, privateFile = false, io = fs) {
  const expected = regular(file, privateFile);
  check(expected.size <= 4 * 1024 * 1024, 'CONFIG_TOO_LARGE');
  const fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = io.fstatSync(fd);
    check(
      opened.ino === expected.ino &&
        opened.dev === expected.dev &&
        opened.size === expected.size,
      'FILE_REPLACED',
    );
    const content = io.readFileSync(fd);
    const after = regular(file, privateFile);
    const final = io.fstatSync(fd);
    check(
      after.ino === opened.ino &&
        after.dev === opened.dev &&
        final.size === opened.size &&
        final.mtimeMs === opened.mtimeMs &&
        final.ctimeMs === opened.ctimeMs,
      'FILE_REPLACED',
    );
    return content;
  } finally {
    io.closeSync(fd);
  }
}
function fileHash(file, privateFile = false) {
  return hash(readProtected(file, privateFile));
}
function privateDirectory(dir) {
  validateAncestors(dir);
  const info = fs.lstatSync(dir);
  check(
    info.isDirectory() &&
      !info.isSymbolicLink() &&
      fs.realpathSync(dir) === path.resolve(dir),
    'UNSAFE_STATE_DIRECTORY',
  );
  if (process.platform !== 'win32') {
    check(
      (info.mode & 0o077) === 0 && trustedOwner(info),
      'PRIVATE_DIRECTORY_PERMISSIONS',
    );
  }
}
function validateContainerRecord(c) {
  keys(c, [
    'id',
    'imageId',
    'configurationSha256',
    'startedAt',
    'restartCount',
    'status',
    'exitCode',
  ]);
  check(
    HEX.test(c.id) && ID.test(c.imageId) && HEX.test(c.configurationSha256),
    'BASELINE_CONTAINER',
  );
  check(
    typeof c.startedAt === 'string' &&
      Number.isInteger(c.restartCount) &&
      ['running', 'exited'].includes(c.status) &&
      Number.isInteger(c.exitCode),
    'BASELINE_CONTAINER',
  );
}
function validateManifest(m) {
  keys(m, [
    'schemaVersion',
    ...(Object.hasOwn(m, 'compatibilityProfile') ? ['compatibilityProfile'] : []),
    ...(Object.hasOwn(m, 'runtimeEnvironmentChanges') ? ['runtimeEnvironmentChanges'] : []),
    ...(Object.hasOwn(m, 'imageConfigEquivalence') ? ['imageConfigEquivalence'] : []),
    ...(Object.hasOwn(m, 'composeNoDeps') ? ['composeNoDeps'] : []),
    'releaseId',
    'sourceRevisions',
    'docker',
    'compose',
    'images',
    'services',
    'baselineContainers',
    'infrastructure',
    'security',
    'migration',
    'rollback',
    'locks',
    'stateDirectory',
  ]);
  if (Object.hasOwn(m, 'compatibilityProfile')) check(m.compatibilityProfile === compat.RECOVERY, 'MANIFEST_SCHEMA');
  check(
    m.schemaVersion === 1 && /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.releaseId),
    'MANIFEST_SCHEMA',
  );
  keys(m.sourceRevisions, ['backend', 'frontend', 'operations']);
  for (const rev of Object.values(m.sourceRevisions))
    check(/^[a-f0-9]{40}$/.test(rev), 'SOURCE_REVISION');
  keys(m.docker, ['context', 'endpoint', 'daemonId']);
  check(
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(m.docker.context),
    'DOCKER_TARGET',
  );
  check(
    /^(unix:\/\/|npipe:\/\/)/.test(m.docker.endpoint) &&
      typeof m.docker.daemonId === 'string' &&
      m.docker.daemonId.length > 5,
    'DOCKER_TARGET',
  );
  keys(m.compose, [
    'project',
    'projectDirectory',
    'envFile',
    'baselineFiles',
    'candidateFiles',
    'baselineConfigSha256',
    'candidateConfigSha256',
  ]);
  check(
    /^[a-z0-9][a-z0-9_-]{0,62}$/.test(m.compose.project),
    'COMPOSE_PROJECT',
  );
  absolute(m.compose.projectDirectory);
  keys(m.compose.envFile, ['path', 'sha256']);
  absolute(m.compose.envFile.path);
  for (const h of [
    m.compose.envFile.sha256,
    m.compose.baselineConfigSha256,
    m.compose.candidateConfigSha256,
  ])
    check(HEX.test(h), 'CONFIG_FINGERPRINT');
  for (const list of [m.compose.baselineFiles, m.compose.candidateFiles]) {
    check(Array.isArray(list) && list.length === 5, 'COMPOSE_FILE_ORDER');
    equal(
      list.map((f) => f.role),
      ROLES,
      'COMPOSE_FILE_ORDER',
    );
    check(
      new Set(list.map((f) => absolute(f.path))).size === 5,
      'COMPOSE_FILE_ORDER',
    );
    for (const f of list) {
      keys(f, ['role', 'path', 'sha256']);
      check(HEX.test(f.sha256), 'CONFIG_FINGERPRINT');
    }
    for (const [i, name] of [
      [0, 'docker-compose.yml'],
      [1, 'docker-compose.private-alpha.yml'],
      [4, 'docker-compose.private-alpha.proxy.yml'],
    ])
      check(path.basename(list[i].path) === name, 'COMPOSE_FILE_ORDER');
  }
  for (const i of [0, 1, 2, 4])
    equal(
      m.compose.baselineFiles[i],
      m.compose.candidateFiles[i],
      'NON_IMAGE_FILE_CHANGE',
    );
  check(
    m.compose.baselineFiles[3].path !== m.compose.candidateFiles[3].path,
    'SEPARATE_RELEASE_FILES_REQUIRED',
  );
  keys(m.images, ['backend', 'frontend']);
  for (const spec of Object.values(m.images)) {
    keys(spec, [
      'reference',
      'imageId',
      'previousReference',
      'previousImageId',
    ]);
    check(
      (REF.test(spec.reference) || ID.test(spec.reference)) &&
        (REF.test(spec.previousReference) || ID.test(spec.previousReference)) &&
        ID.test(spec.imageId) &&
        ID.test(spec.previousImageId),
      'IMMUTABLE_IMAGE_REQUIRED',
    );
  }
  check(
    Array.isArray(m.services) &&
      m.services.length >= 1 &&
      m.services.length <= 2 &&
      new Set(m.services).size === m.services.length &&
      m.services.every((s) => ['backend', 'frontend'].includes(s)),
    'AUTHORIZED_SERVICES',
  );
  keys(m.baselineContainers, SERVICES);
  for (const c of Object.values(m.baselineContainers)) validateContainerRecord(c);
  if (Object.hasOwn(m, 'composeNoDeps')) {
    const policy = m.composeNoDeps;
    keys(policy, ['version', 'baseline'], 'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL');
    check(
      !m.compatibilityProfile && policy.version === SCOPED_COMPOSE_VERSION &&
        policy.baseline && typeof policy.baseline === 'object' && !Array.isArray(policy.baseline),
      'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL',
    );
    for (const [name, approval] of Object.entries(policy.baseline)) {
      keys(approval, ['containerId', 'dependsOnSha256', 'evidence'], 'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL');
      check(
        m.services.includes(name) && HEX.test(approval.containerId) &&
          approval.containerId === m.baselineContainers[name].id &&
          typeof approval.dependsOnSha256 === 'string' && HEX.test(approval.dependsOnSha256) &&
          typeof approval.evidence === 'string' &&
          /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{2,127}$/.test(approval.evidence),
        'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL',
      );
    }
  }
  const hasFeedGuard = Object.hasOwn(m.infrastructure ?? {}, 'feedGuard');
  keys(m.infrastructure, [
    'networks',
    'volumes',
    ...(hasFeedGuard ? ['feedGuard'] : []),
  ]);
  if (hasFeedGuard) {
    const { feedGuard } = m.infrastructure;
    keys(feedGuard, ['container', 'attachmentSha256']);
    validateContainerRecord(feedGuard.container);
    check(
      m.security?.allowFeedGuardRoute === true &&
        !m.compatibilityProfile &&
        feedGuard.container.status === 'running' &&
        typeof feedGuard.container.id === 'string' &&
        Object.values(m.baselineContainers).every(
          (c) => c.id !== feedGuard.container.id,
        ) &&
        typeof feedGuard.attachmentSha256 === 'string' &&
        HEX.test(feedGuard.attachmentSha256),
      'FEEDGUARD_MEMBERSHIP_APPROVAL',
    );
  }
  keys(m.infrastructure.networks, ['application', 'database', 'proxy_link']);
  for (const n of Object.values(m.infrastructure.networks)) {
    keys(n, ['id', 'sha256']);
    check(HEX.test(n.id) && HEX.test(n.sha256), 'INFRASTRUCTURE_FINGERPRINT');
  }
  for (const v of Object.values(m.infrastructure.volumes)) {
    keys(v, ['name', 'sha256']);
    check(
      typeof v.name === 'string' && HEX.test(v.sha256),
      'INFRASTRUCTURE_FINGERPRINT',
    );
  }
  const feedGuardApproval = Object.hasOwn(m.security ?? {}, 'allowFeedGuardRoute');
  keys(m.security, [
    'edgeIpv4',
    'subnet',
    'dynamicRange',
    'basicAuth',
    'caddyFile',
    'adaptedConfigSha256',
    'activeConfigSha256',
    ...(feedGuardApproval ? ['allowFeedGuardRoute'] : []),
  ]);
  check(m.security.basicAuth === false, 'BASIC_AUTH_POLICY_CHANGE');
  if (feedGuardApproval)
    check(m.security.allowFeedGuardRoute === true && !m.compatibilityProfile,
      'CADDY_FEEDGUARD_APPROVAL');
  keys(m.security.caddyFile, ['path', 'sha256']);
  absolute(m.security.caddyFile.path);
  for (const h of [
    m.security.caddyFile.sha256,
    m.security.adaptedConfigSha256,
    m.security.activeConfigSha256,
  ])
    check(HEX.test(h), 'CADDY_FINGERPRINT');
  keys(m.migration, ['decision', 'evidence', 'rollbackCompatible']);
  check(
    m.migration.decision === 'compatible-no-migrations' &&
      m.migration.rollbackCompatible === true &&
      /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{2,127}$/.test(m.migration.evidence),
    'SCHEMA_COMPATIBILITY_REQUIRED',
  );
  keys(m.rollback, ['releaseId']);
  check(
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.rollback.releaseId) &&
      m.rollback.releaseId !== m.releaseId,
    'ROLLBACK_REFERENCE',
  );
  keys(m.locks, ['deployment', 'historyBackup']);
  check(
    absolute(m.locks.deployment) !== absolute(m.locks.historyBackup),
    'DISTINCT_LOCKS_REQUIRED',
  );
  absolute(m.stateDirectory);
  validateRuntimeEnvironmentChanges(m);
  if (Object.hasOwn(m, 'imageConfigEquivalence')) {
    check(!m.compatibilityProfile && m.imageConfigEquivalence === IMAGE_CONFIG_EQUIVALENCE &&
      m.services.length === 2, 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL');
    for (const [name, pair] of Object.entries(EQUIVALENT_IMAGE_PAIRS))
      check(m.images[name].previousImageId === pair[0] && m.images[name].imageId === pair[1],
        'IMAGE_CONFIG_EQUIVALENCE_APPROVAL');
  }
  return m;
}
function validateRuntimeEnvironmentChanges(m) {
  if (!Object.hasOwn(m, 'runtimeEnvironmentChanges')) return;
  const approvals = m.runtimeEnvironmentChanges;
  check(!m.compatibilityProfile && approvals && typeof approvals === 'object' &&
    !Array.isArray(approvals), 'RUNTIME_ENVIRONMENT_APPROVAL');
  const names = Object.keys(approvals);
  check(names.length > 0 && names.length <= 2, 'RUNTIME_ENVIRONMENT_APPROVAL');
  for (const name of names) {
    check(Object.hasOwn(RUNTIME_METADATA_KEYS, name) && m.services.includes(name),
      'RUNTIME_ENVIRONMENT_APPROVAL');
    const approval = approvals[name], image = m.images[name];
    keys(approval, ['previousImageId', 'imageId', 'changes'], 'RUNTIME_ENVIRONMENT_APPROVAL');
    check(approval.previousImageId === image.previousImageId && approval.imageId === image.imageId &&
      image.previousImageId !== image.imageId, 'RUNTIME_ENVIRONMENT_APPROVAL');
    check(Array.isArray(approval.changes) && approval.changes.length > 0 &&
      approval.changes.length <= RUNTIME_METADATA_KEYS[name].length, 'RUNTIME_ENVIRONMENT_APPROVAL');
    const seen = new Set();
    for (const change of approval.changes) {
      keys(change, ['key', 'before', 'after'], 'RUNTIME_ENVIRONMENT_APPROVAL');
      check(RUNTIME_METADATA_KEYS[name].includes(change.key) && !seen.has(change.key),
        'RUNTIME_ENVIRONMENT_APPROVAL');
      seen.add(change.key);
      for (const state of [change.before, change.after]) {
        check(state && typeof state.present === 'boolean', 'RUNTIME_ENVIRONMENT_APPROVAL');
        keys(state, state.present ? ['present', 'value'] : ['present'], 'RUNTIME_ENVIRONMENT_APPROVAL');
        if (state.present) check(typeof state.value === 'string' &&
          /^[0-9][0-9A-Za-z.+_-]{0,63}$/.test(state.value), 'RUNTIME_ENVIRONMENT_APPROVAL');
      }
      check(hash(change.before) !== hash(change.after), 'RUNTIME_ENVIRONMENT_APPROVAL');
    }
  }
}
function readEnvironment(values, code) {
  check(values == null || Array.isArray(values), code);
  const entries = new Map();
  for (const value of values || []) {
    check(typeof value === 'string' && value.indexOf('=') > 0, code);
    const at = value.indexOf('='), key = value.slice(0, at);
    check(!entries.has(key), code);
    entries.set(key, value.slice(at + 1));
  }
  return Object.fromEntries(entries);
}
function environmentState(env, key) {
  return Object.hasOwn(env, key) ? { present: true, value: env[key] } : { present: false };
}
function setEnvironmentState(env, key, state) {
  if (state.present) env[key] = state.value;
  else delete env[key];
}
function parseImageInspect(raw) {
  // Keep the original numeric token until the Config path is known. A Number
  // alone is insufficient: 1.0000000000000001 has already rounded to 1.
  class NumericToken {
    constructor(value, source) { this.value = value; this.source = source; }
  }
  function restore(value, protectedConfig) {
    if (value instanceof NumericToken) {
      if (!protectedConfig) return value.value; // Other inspect metadata is unchanged.
      const token = value.source;
      check(typeof token === 'string', 'IMAGE_CONFIG_NUMBER_SOURCE_REQUIRED');
      // Docker Config duration/count fields use decimal integers. Deliberately
      // refuse fractions, exponents and negative zero, including exact aliases.
      check(token.length <= 17 && /^(?:0|-?[1-9][0-9]*)$/.test(token),
        'IMAGE_CONFIG_NUMBER_UNSUPPORTED');
      const integer = BigInt(token);
      check(integer >= -9007199254740991n && integer <= 9007199254740991n,
        'IMAGE_CONFIG_NUMBER_UNSUPPORTED');
      return Number(integer); // This is the first Config conversion we trust.
    }
    if (Array.isArray(value)) return value.map((v) => restore(v, protectedConfig));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, restore(v, protectedConfig)]));
    return value;
  }
  try {
    check(typeof raw === 'string' && Buffer.byteLength(raw, 'utf8') <= 32 * 1024 * 1024,
      'IMAGE_CONFIG_JSON');
    const images = JSON.parse(raw, (_key, value, context) => typeof value === 'number' ?
      new NumericToken(value, context?.source) : value);
    check(Array.isArray(images), 'IMAGE_CONFIG_JSON');
    return images.map((image) => {
      check(image && typeof image === 'object' && !Array.isArray(image), 'IMAGE_CONFIG_JSON');
      return Object.fromEntries(Object.entries(image).map(([key, value]) =>
        [key, restore(value, key === 'Config')]));
    });
  } catch (error) {
    if (error instanceof ReleaseError) throw error;
    throw new ReleaseError('IMAGE_CONFIG_JSON'); // Never expose a raw JSON fragment.
  }
}
function verifyImageDefaults(m, name, originals, service) {
  const images = m.imageConfigEquivalence ? structuredClone(originals) : originals;
  if (m.imageConfigEquivalence) {
    const pair = EQUIVALENT_IMAGE_PAIRS[name];
    check(images[0].Id === pair[1] && images[1].Id === pair[0], 'IMAGE_CONFIG_EQUIVALENCE_APPROVAL');
    check(images.every((image) => image.Config && typeof image.Config === 'object' &&
      !Array.isArray(image.Config)), 'IMAGE_CONFIG_EQUIVALENCE_STATE');
    for (const [field, value] of Object.entries(EQUIVALENT_CONFIG_FIELDS[name])) {
      check(!Object.hasOwn(images[1].Config, field) && Object.hasOwn(images[0].Config, field) &&
        images[0].Config[field] === value, 'IMAGE_CONFIG_EQUIVALENCE_STATE');
      delete images[0].Config[field];
    }
  }
  const candidate = imageDefaults(images[0], service), previous = imageDefaults(images[1], service);
  const approval = m.runtimeEnvironmentChanges?.[name];
  if (approval) {
    const rawCandidate = imageDefaults(images[0], {}), rawPrevious = imageDefaults(images[1], {});
    const before = readEnvironment(images[1].Config?.Env, 'IMAGE_DEFAULT_ENVIRONMENT');
    const after = readEnvironment(images[0].Config?.Env, 'IMAGE_DEFAULT_ENVIRONMENT');
    for (const change of approval.changes) {
      check(!Object.hasOwn(service.environment || {}, change.key), 'RUNTIME_ENVIRONMENT_OVERRIDE');
      equal(environmentState(before, change.key), change.before, 'RUNTIME_ENVIRONMENT_CHANGE');
      equal(environmentState(after, change.key), change.after, 'RUNTIME_ENVIRONMENT_CHANGE');
      setEnvironmentState(candidate.Env, change.key, change.before);
      setEnvironmentState(rawCandidate.Env, change.key, change.before);
    }
    equal(rawCandidate, rawPrevious, 'IMAGE_DEFAULT_CONFIG_CHANGE');
  }
  if (m.imageConfigEquivalence) {
    // Preserve all other raw Config fields and presence semantics. The older
    // imageDefaults normalization must not hide another absent/null/empty change.
    const exact = images.map((image) => structuredClone(image.Config));
    for (const config of exact) {
      check(Array.isArray(config.Env), 'IMAGE_CONFIG_EQUIVALENCE_STATE');
      config.Env = readEnvironment(config.Env, 'IMAGE_DEFAULT_ENVIRONMENT');
    }
    for (const change of approval?.changes || [])
      setEnvironmentState(exact[0].Env, change.key, change.before);
    equal(exact[0], exact[1], 'IMAGE_DEFAULT_CONFIG_CHANGE');
  }
  equal(candidate, previous, 'IMAGE_DEFAULT_CONFIG_CHANGE');
}
// Only baseline comparison is projected. Receipts keep containerRecord's raw hash.
function baselineRuntimeContainer(m, name, container) {
  const approval = m.runtimeEnvironmentChanges?.[name];
  if (!approval) return container;
  const candidate = container.Image === approval.imageId;
  check(candidate || container.Image === approval.previousImageId, 'RUNTIME_IMAGE_DRIFT');
  const copy = structuredClone(container);
  const env = readEnvironment(copy.Config.Env, 'RUNTIME_ENVIRONMENT');
  for (const change of approval.changes) {
    equal(environmentState(env, change.key), candidate ? change.after : change.before,
      'RUNTIME_ENVIRONMENT_CHANGE');
    if (candidate) setEnvironmentState(env, change.key, change.before);
  }
  copy.Config.Env = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  return copy;
}
function baselineRuntimeFingerprint(m, name, container) {
  return containerFingerprint(baselineRuntimeContainer(m, name, container));
}
const EMPTY_DNS_FIELDS = ['Dns', 'DnsOptions', 'DnsSearch'];
const EMPTY_DNS_HASHES = [null, []].map((value) => hash({defined: true, value}));
function equivalentEmptyDnsField(field, before, after) {
  return EMPTY_DNS_FIELDS.some((key) => field === `host.${key}`) &&
    EMPTY_DNS_HASHES.includes(before) && EMPTY_DNS_HASHES.includes(after);
}
function matchesBaselineRuntimeFingerprint(m, name, container, expected) {
  const input = containerFingerprintInput(baselineRuntimeContainer(m, name, container));
  if (hash(input) === expected) return true;
  // Historical manifests contain raw fingerprints. Only representations of
  // present, empty DNS lists can vary when comparing to one of those hashes.
  const empty = EMPTY_DNS_FIELDS.filter((key) => {
    const value = input.host[key];
    return value === null || (Array.isArray(value) && value.length === 0);
  });
  for (let choice = 0; choice < 2 ** empty.length; choice++) {
    for (const [index, key] of empty.entries())
      input.host[key] = choice & (1 << index) ? [] : null;
    if (hash(input) === expected) return true;
  }
  return false;
}
function runtimeFieldHashes(m, name, container) {
  const input = containerFingerprintInput(baselineRuntimeContainer(m, name, container));
  const fields = Object.entries(input).flatMap(([section, value]) =>
    section === 'mounts'
      ? [[section, hash(value)]]
      : Object.entries(value).map(([key, field]) =>
        [`${section}.${key}`, hash({defined: field !== undefined, value: field})]),
  );
  return Object.fromEntries(fields);
}
function changedRuntimeFields(previous, current) {
  return [...new Set([...Object.keys(previous), ...Object.keys(current)])]
    .filter((field) => previous[field] !== current[field] &&
      !equivalentEmptyDnsField(field, previous[field], current[field]))
    .sort();
}
function runtimeFingerprintDifferences(m, name, before, after) {
  return changedRuntimeFields(runtimeFieldHashes(m, name, before), runtimeFieldHashes(m, name, after));
}
function loadManifest(file) {
  return validateManifest(
    JSON.parse(readProtected(file, true).toString('utf8')),
  );
}
function sanitizedEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^(HOI4_|POSTGRES_|PRIVATE_ALPHA_|ACME_EMAIL$|COMPOSE_|DATABASE_URL$|DOCKER_HOST$|DOCKER_CONTEXT$|DOCKER_TLS_VERIFY$|DOCKER_CERT_PATH$|DOCKER_API_VERSION$|DOCKER_DEFAULT_PLATFORM$)/i.test(
          k,
        ),
    ),
  );
}
let activeLockDescriptors = [];
function runDocker(m, args, timeout = 45_000, input, expectedBinding) {
  const bound = m.compatibilityProfile === compat.RECOVERY ? compat.attestRecovery(m.docker) : null;
  const environment = bound ? {PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C'} : sanitizedEnvironment();
  if (args[0] === 'compose' && args.at(-11) === 'up') {
    if (bound) check(expectedBinding?.policyFingerprint === bound.policyFingerprint &&
      expectedBinding.profileFingerprint === compat.ledger()[compat.RECOVERY], 'COMPOSE_CREATOR_EVIDENCE');
    return mutationProcess(m, args, timeout, undefined, undefined, undefined, expectedBinding);
  }
  if (bound && JSON.stringify(args) === JSON.stringify(['info', '--format', '{{json .}}']))
    return JSON.stringify(readDaemonEvidence(m, environment));
  if (bound && args[0] !== 'compose') compat.dockerBuiltinArgs(args);
  try {
    const compose = bound && args[0] === 'compose';
    const metadata = compose && JSON.stringify(args) === JSON.stringify(['compose', 'docker-cli-plugin-metadata']);
    const stdout = execFileSync(bound ? (compose ? bound.docker.composeExecutable : bound.docker.executable) : 'docker',
      metadata ? ['docker-cli-plugin-metadata'] : [...(bound ? ['--config', bound.docker.configDirectory] : []), '--context', m.docker.context, ...(compose ? args.slice(1) : args)], {
      env: environment,
      encoding: 'utf8',
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    if (bound && JSON.stringify(args) === JSON.stringify(['compose', 'version', '--short']))
      return compat.recoveryComposeVersionStdout(stdout);
    return stdout.trim();
  } catch {
    throw new ReleaseError('DOCKER_COMMAND_FAILED');
  }
}
function mutationProcess(
  m,
  args,
  timeout,
  runner = spawnSync,
  descriptors = activeLockDescriptors,
  platform = process.platform,
  expectedBinding,
  backendRollback,
) {
  check(
    platform === 'linux' && descriptors.length === 2,
    'MUTATION_LOCKS_REQUIRED',
  );
  // A detached supervisor, not the synchronous parent, owns the mutation's
  // deadline/process group. It inherits both flock open-file descriptions.
  let child;
  try {
    child = runner(
      process.execPath,
      [path.join(__dirname, 'release-docker-process.cjs')],
      {
        input: JSON.stringify({ context: m.docker.context, args, timeout, ...(backendRollback ? {backendRollback} : {}), ...(m.compatibilityProfile === compat.RECOVERY ? {compatibilityProfile: compat.RECOVERY, endpoint: m.docker.endpoint, daemonId: m.docker.daemonId,
          expectedPolicyFingerprint: expectedBinding?.policyFingerprint, expectedProfileFingerprint: expectedBinding?.profileFingerprint} : {}) }),
        env: sanitizedEnvironment(),
        encoding: 'utf8',
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe', ...descriptors],
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
    );
  } catch {
    throw new ReleaseError('DOCKER_OPERATION_INDETERMINATE');
  }
  let report;
  try {
    report = JSON.parse(child.stdout);
  } catch {
    /* fixed, fail-closed error below */
  }
  check(
    !child?.error &&
      !child?.signal &&
      child?.status === 0 &&
      report?.state === 'completed' &&
      Number.isInteger(report.exitCode) &&
      report.exitCode >= 0 &&
      report.exitCode <= 255,
    'DOCKER_OPERATION_INDETERMINATE',
  );
  check(report.exitCode === 0, 'DOCKER_COMMAND_FAILED');
  return '';
}
function composeArgs(m, files, args) {
  return [
    'compose',
    '--project-directory',
    m.compose.projectDirectory,
    '--project-name',
    m.compose.project,
    '--env-file',
    m.compose.envFile.path,
    ...files.flatMap((f) => ['-f', f.path]),
    ...args,
  ];
}
function containerFingerprintInput(c) {
  const config = structuredClone(c.Config);
  for (const k of ['Image', 'Hostname', 'Labels']) delete config[k];
  // Docker emits mount maps in non-deterministic order between inspect calls.
  if (config.Env) config.Env.sort();
  const host = structuredClone(c.HostConfig);
  if (host.Binds) host.Binds.sort();
  if (host.Mounts) host.Mounts.sort((a, b) => a.Target.localeCompare(b.Target));
  const mounts = [...c.Mounts].sort((a, b) =>
    a.Destination.localeCompare(b.Destination),
  );
  const security = {
    appArmor: c.AppArmorProfile,
    processLabel: c.ProcessLabel,
    mountLabel: c.MountLabel,
  };
  return { config, host, mounts, security };
}
function containerFingerprint(c) {
  return hash(containerFingerprintInput(c));
}
function containerRecord(c) {
  return {
    id: c.Id,
    imageId: c.Image,
    configurationSha256: containerFingerprint(c),
    startedAt: c.State.StartedAt,
    restartCount: c.RestartCount,
    status: c.State.Status,
    exitCode: c.State.ExitCode,
  };
}
function feedGuardRecord(c, network) {
  check(
    c?.Name === `/${FEEDGUARD_NAME}` &&
      c.State.Running &&
      c.State.Status === 'running' &&
      !c.State.Paused &&
      !c.State.Restarting,
    'FEEDGUARD_CONTAINER_DRIFT',
  );
  const networks = c.NetworkSettings.Networks;
  const attachment = networks[network.Name];
  const endpoint = network.Containers?.[c.Id];
  check(
    Object.keys(networks).length === 1 &&
      attachment?.NetworkID === network.Id &&
      HEX.test(attachment.EndpointID) &&
      endpoint?.EndpointID === attachment.EndpointID &&
      endpoint.Name === FEEDGUARD_NAME,
    'FEEDGUARD_ATTACHMENT_DRIFT',
  );
  check(
    !attachment.Aliases?.includes('backend-proxy') &&
      !attachment.DNSNames?.includes('backend-proxy'),
    'RUNTIME_PROXY_ALIAS',
  );
  return {
    container: containerRecord(c),
    attachmentSha256: hash({ attachment, endpoint }),
  };
}
function networkFingerprint(n) {
  return hash(
    Object.fromEntries(
      [
        'Id',
        'Name',
        'Driver',
        'Internal',
        'IPAM',
        'Options',
        'Labels',
        'EnableIPv6',
      ].map((k) => [k, n[k]]),
    ),
  );
}
function volumeFingerprint(v) {
  return hash(v);
}
function staticProxy(dial) {
  return { handler: 'reverse_proxy', upstreams: [{ dial }] };
}
function feedGuardRouteHandlers(config) {
  const approved = new Set();
  const code = 'CADDY_FEEDGUARD_ROUTE';
  // Follow Caddy's normal request route lists. Error routes, named routes,
  // response handlers, and arbitrary JSON nesting cannot establish the fence.
  function visitRoutes(routes = []) {
    check(Array.isArray(routes), code);
    for (const route of routes) {
      check(route && typeof route === 'object' && !Array.isArray(route) &&
        Object.keys(route).every((k) => ['match', 'handle', 'group', 'terminal'].includes(k)), code);
      const { match = [], handle = [] } = route;
      check(Array.isArray(match) && Array.isArray(handle), code);
      for (const matcher of match) {
        check(matcher && typeof matcher === 'object' && !Array.isArray(matcher) &&
          Object.keys(matcher).every((k) => k === 'host' || k === 'path'), code);
      }
      // Matcher sets are ORed. Require a single set with the literal path;
      // a host matcher in that same set can only narrow it.
      if (match.length !== 1 || hash(match[0].path ?? []) !== hash([FEEDGUARD_PATH])) {
        for (const h of handle)
          if (h?.handler === 'subroute') visitRoutes(h.routes);
        continue;
      }
      check(approved.size === 0, code);
      let chain = handle;
      if (handle.length === 1 && handle[0]?.handler === 'subroute') {
        const subroute = handle[0];
        keys(subroute, ['handler', 'routes'], code);
        check(Array.isArray(subroute.routes), code);
        chain = subroute.routes.flatMap((route) => {
          keys(route, ['handle'], code);
          check(Array.isArray(route.handle), code);
          return route.handle;
        });
      }
      check(chain.length === 1 || chain.length === 2, code);
      equal(chain.at(-1) ?? null, staticProxy(FEEDGUARD_UPSTREAM), code);
      if (chain.length === 2)
        equal(chain[0] ?? null, { handler: 'rewrite', strip_path_prefix: '/feedguard' }, code);
      for (const h of chain) approved.add(h);
    }
  }
  for (const server of Object.values(config?.apps?.http?.servers ?? {}))
    visitRoutes(server.routes);
  check(approved.size > 0, code);
  return approved;
}
function caddyPolicy(config, feedGuardApproved = false) {
  const allowFeedGuardRoute = feedGuardApproved === true;
  const upstreams = [];
  const handlers = [];
  function visit(v) {
    if (!v || typeof v !== 'object') return;
    if (!Array.isArray(v)) {
      check(
        v.handler !== 'authentication' && v.handler !== 'http_basic',
        'BASIC_AUTH_POLICY_CHANGE',
      );
      check(
        !Object.keys(v).some((k) => k.startsWith('trusted_prox')),
        'CADDY_PROXY_POLICY',
      );
      if (allowFeedGuardRoute && Object.hasOwn(v, 'handler')) handlers.push(v);
      if (v.handler === 'reverse_proxy') {
        check(!v.headers, 'CADDY_HEADER_POLICY');
        for (const u of v.upstreams || []) upstreams.push(u.dial);
      }
    }
    for (const x of Object.values(v)) visit(x);
  }
  visit(config);
  const expected = ['backend-proxy:3001', 'frontend:80'];
  if (allowFeedGuardRoute) expected.push(FEEDGUARD_UPSTREAM);
  equal(
    upstreams.sort(),
    expected.sort(),
    'CADDY_UPSTREAM',
  );
  if (!allowFeedGuardRoute) return;
  const approved = feedGuardRouteHandlers(config);
  for (const h of handlers) {
    // No other handler may rewrite a request into the approved path. Proxies
    // must use plain static dials, with no dynamic sources or custom transport.
    if (approved.has(h)) continue;
    if (h.handler === 'reverse_proxy')
      equal(h, staticProxy(h.upstreams?.[0]?.dial), 'CADDY_PROXY_POLICY');
    else if (h.handler === 'subroute')
      check(Object.keys(h).every((k) => ['handler', 'routes', 'errors'].includes(k)),
        'CADDY_FEEDGUARD_HANDLER');
    else
      check(['static_response', 'headers', 'encode'].includes(h.handler),
        'CADDY_FEEDGUARD_HANDLER');
  }
}
function imageDefaults(image, service) {
  const config = structuredClone(image.Config || {});
  config.Labels ||= {};
  const environment = readEnvironment(config.Env, 'IMAGE_DEFAULT_ENVIRONMENT');
  for (const [key, value] of Object.entries(service.environment || {})) {
    check(value !== null, 'AMBIENT_SERVICE_ENVIRONMENT');
    environment[key] = String(value);
  }
  config.Env = environment;
  for (const [field, override] of Object.entries({
    Cmd: 'command',
    Entrypoint: 'entrypoint',
    WorkingDir: 'working_dir',
    User: 'user',
    StopSignal: 'stop_signal',
    StopTimeout: 'stop_grace_period',
  }))
    if (service[override] != null) config[field] = service[override];
  if (service.entrypoint != null && service.command == null) config.Cmd = [];
  config.Healthcheck = effectiveHealth(image.Config || {}, service, check);
  const exposed = new Set(Object.keys(config.ExposedPorts || {}));
  for (const port of service.expose || [])
    exposed.add(String(port).includes('/') ? String(port) : `${port}/tcp`);
  config.ExposedPorts = [...exposed].sort();
  return config;
}
function validateConfigs(m, before, after) {
  try {
    validateProxy(before);
    validateProxy(after);
  } catch {
    throw new ReleaseError('PROXY_BOUNDARY');
  }
  equal(
    Object.keys(after.services).sort(),
    [...SERVICES].sort(),
    'UNEXPECTED_SERVICE',
  );
  equal(
    Object.keys(before.services).sort(),
    [...SERVICES].sort(),
    'UNEXPECTED_SERVICE',
  );
  check(
    before.name === m.compose.project && after.name === m.compose.project,
    'COMPOSE_PROJECT',
  );
  for (const c of [before, after]) {
    const b = c.services.backend;
    const edge = c.services.edge;
    check(
      edge.networks.proxy_link.ipv4_address === m.security.edgeIpv4 &&
        b.environment.HOI4_TRUSTED_PROXY_CIDRS === `${m.security.edgeIpv4}/32`,
      'PROXY_BOUNDARY',
    );
    const allocation = c.networks.proxy_link.ipam.config[0];
    check(
      allocation.subnet === m.security.subnet &&
        allocation.ip_range === m.security.dynamicRange,
      'PROXY_BOUNDARY',
    );
    check(c.networks.database.internal === true, 'DATABASE_ISOLATION');
    equal(
      Object.keys(c.networks).sort(),
      ['application', 'database', 'proxy_link'],
      'NETWORK_DEFINITION_CHANGE',
    );
    equal(
      Object.keys(c.services.frontend.networks),
      ['application'],
      'FRONTEND_NETWORK',
    );
    equal(
      Object.keys(c.services.postgres.networks),
      ['database'],
      'DATABASE_ISOLATION',
    );
    equal(
      Object.keys(c.services.migrate.networks),
      ['database'],
      'DATABASE_ISOLATION',
    );
    check(
      !b.ports?.length &&
        !c.services.frontend.ports?.length &&
        !c.services.postgres.ports?.length,
      'PUBLIC_PORT_CHANGE',
    );
    const mount = edge.volumes.find((v) => v.target === '/etc/caddy/Caddyfile');
    check(
      mount?.source === m.security.caddyFile.path && mount.read_only === true,
      'CADDY_MOUNT',
    );
  }
  equal(hash(before), m.compose.baselineConfigSha256, 'BASELINE_CONFIG_DRIFT');
  equal(hash(after), m.compose.candidateConfigSha256, 'CANDIDATE_CONFIG_DRIFT');
  const normalized = structuredClone(after);
  for (const name of ['backend', 'frontend']) {
    const spec = m.images[name];
    check(
      before.services[name].image === spec.previousReference &&
        after.services[name].image === spec.reference,
      'IMAGE_REFERENCE_MISMATCH',
    );
    check(
      m.baselineContainers[name].imageId === spec.previousImageId,
      'BASELINE_IMAGE_MISMATCH',
    );
    if (!m.services.includes(name))
      check(
        spec.reference === spec.previousReference &&
          spec.imageId === spec.previousImageId,
        'UNAUTHORIZED_IMAGE_CHANGE',
      );
    normalized.services[name].image = before.services[name].image;
  }
  equal(normalized, before, 'UNAUTHORIZED_CONFIG_CHANGE');
}
// A successful flock child leaves its lock on the shared open-file description
// held by this Node process. Closing the parent descriptor releases it (Linux).
function acquireLocks(m, operation) {
  const descriptors = [];
  const previous = activeLockDescriptors;
  try {
    for (const lock of [m.locks.deployment, m.locks.historyBackup]) {
      const expected = regular(lock, true); // Existing operator-provisioned files; never replace.
      const fd = fs.openSync(
        lock,
        fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
      );
      descriptors.push(fd);
      const opened = fs.fstatSync(fd);
      check(
        opened.ino === expected.ino && opened.dev === expected.dev,
        'LOCK_FILE_REPLACED',
      );
      try {
        execFileSync('flock', ['-n', '3'], {
          stdio: ['ignore', 'ignore', 'pipe', fd],
          windowsHide: true,
        });
      } catch {
        throw new ReleaseError('LOCK_BLOCKED');
      }
    }
    activeLockDescriptors = descriptors;
    return operation();
  } finally {
    activeLockDescriptors = previous;
    for (const fd of descriptors.reverse()) fs.closeSync(fd);
  }
}
function receiptPath(m) {
  return path.join(m.stateDirectory, `${m.releaseId}.json`);
}
function readReceipt(m) {
  privateDirectory(m.stateDirectory);
  const file = receiptPath(m);
  if (!exists(file)) return null;
  const receipt = JSON.parse(readProtected(file, true).toString('utf8'));
  check(receipt.manifestSha256 === hash(m), 'RECEIPT_MANIFEST_MISMATCH');
  check(
    [
      'prepared',
      'activating',
      'active',
      'rolling-back',
      'rolled-back',
      'rollback-failed',
      'indeterminate',
    ].includes(receipt.status) &&
      Array.isArray(receipt.touched) &&
      new Set(receipt.touched).size === receipt.touched.length &&
      receipt.touched.every((s) => m.services.includes(s)),
    'INVALID_RECEIPT',
  );
  keys(receipt.currentIds, SERVICES, 'INVALID_RECEIPT');
  check(
    Object.values(receipt.currentIds).every((id) => HEX.test(id)),
    'INVALID_RECEIPT',
  );
  return receipt;
}
function expectsScopedDependencyLabel(m, name, service, container, receipt) {
  if (!m.composeNoDeps) return false;
  if (container.Id === m.baselineContainers[name].id) {
    const approval = m.composeNoDeps.baseline[name];
    if (!approval) return false;
    // Compose's creator hash omits depends_on. Bind the reviewed graph separately.
    check(
      Object.keys(service.depends_on || {}).length > 0 &&
        hash(service.depends_on) === approval.dependsOnSha256,
      'COMPOSE_SCOPED_DEPENDENCIES_APPROVAL',
    );
    return true;
  }
  return receipt?.touched.includes(name) && receipt.currentIds[name] === container.Id &&
    receipt.currentRecords?.[name] &&
    hash(receipt.currentRecords[name]) === hash(containerRecord(container));
}
function verifyScopedAttempt(m, receipt, attempt, service, container) {
  const labels = container.Config.Labels;
  const side = attempt.side;
  const image = m.images[attempt.name];
  const graph = hash(service.depends_on || {});
  check(m.composeNoDeps && receipt.touched.includes(attempt.name) &&
    ['baseline', 'candidate'].includes(side) &&
    receipt.currentIds[attempt.name] === attempt.previousId &&
    attempt.record.id !== attempt.previousId &&
    hash(attempt.record) === hash(containerRecord(container)) &&
    container.Image === image[side === 'candidate' ? 'imageId' : 'previousImageId'] &&
    container.Config.Image === image[side === 'candidate' ? 'reference' : 'previousReference'] &&
    attempt.modelSha256 === m.compose[side + 'ConfigSha256'] &&
    labels['com.docker.compose.project.config_files'] === m.compose[side + 'Files'].map((file) => file.path).join(',') &&
    labels['com.docker.compose.version'] === m.composeNoDeps.version &&
    labels['com.docker.compose.depends_on'] === '' &&
    labels['com.docker.compose.config-hash'] === attempt.creatorConfigSha256 &&
    (!attempt.dependsOnSha256 || attempt.dependsOnSha256 === graph), 'ATTEMPT_PROVENANCE_DRIFT');
  return {...attempt, dependsOnSha256: graph};
}
function saveReceipt(m, receipt) {
  const file = receiptPath(m);
  writePrivateJson(file, receipt);
}
function writePrivateJson(file, value, exclusive = false) {
  const directoryPath = path.dirname(file);
  privateDirectory(directoryPath);
  const directory =
    process.platform === 'linux'
      ? fs.openSync(
          directoryPath,
          fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
        )
      : null;
  const expectedDirectory =
    directory === null ? fs.lstatSync(directoryPath) : fs.fstatSync(directory);
  try {
    if (exists(file)) regular(file, true);
    const temporary = exclusive
      ? file
      : path.join(directoryPath, `.release-${crypto.randomUUID()}.tmp`);
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    privateDirectory(directoryPath);
    const now = fs.lstatSync(directoryPath);
    check(
      now.ino === expectedDirectory.ino && now.dev === expectedDirectory.dev,
      'STATE_DIRECTORY_REPLACED',
    );
    if (!exclusive) {
      if (exists(file)) regular(file, true);
      fs.renameSync(temporary, file);
    }
    if (directory !== null) fs.fsyncSync(directory);
  } finally {
    if (directory !== null) fs.closeSync(directory);
  }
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
const fencePath = (m) => `${m.locks.deployment}.operation.json`;
function requireSettled(m) {
  // This gate is shared by releases using the same deployment lock, NOT a
  // per-release receipt. Neither flock release nor PID disappearance clears it.
  validateAncestors(fencePath(m));
  check(
    !exists(fencePath(m)),
    'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
  );
}
function createTool(options = {}) {
  const docker = options.docker || runDocker;
  const locks = options.locks || acquireLocks;
  const imageEvidence =
    options.imageEvidence ||
    ((m, id) => readImageEvidence(m, id, sanitizedEnvironment()));
  let operationFence = null;
  // Only the live invocation can use a failed attempt to authorize replacement.
  // The durable receipt copy is evidence for diagnosis, not a trusted runtime record.
  const repairableAttempts = new WeakMap();
  function fence(m) {
    if (operationFence) {
      const current = JSON.parse(readProtected(fencePath(m), true));
      check(current.token === operationFence.token, 'OPERATION_FENCE_REPLACED');
      return;
    }
    requireSettled(m);
    operationFence = {
      token: crypto.randomUUID(),
      releaseId: m.releaseId,
      manifestSha256: hash(m),
      state: 'in-progress',
    };
    writePrivateJson(fencePath(m), operationFence, true);
  }
  function markIndeterminate(m) {
    if (operationFence) {
      fence(m);
      operationFence.state = 'indeterminate';
      writePrivateJson(fencePath(m), operationFence);
    }
  }
  function finishFence(m) {
    if (!operationFence) return;
    fence(m);
    fs.unlinkSync(fencePath(m)); // Only this invocation's protected, token-verified journal.
    if (process.platform === 'linux') {
      const dir = fs.openSync(
        path.dirname(fencePath(m)),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
    }
    operationFence = null;
  }
  function validateFiles(m) {
    privateDirectory(m.stateDirectory);
    for (const f of [
      ...m.compose.baselineFiles,
      ...m.compose.candidateFiles,
      m.compose.envFile,
      m.security.caddyFile,
    ])
      check(
        fileHash(f.path, f === m.compose.envFile) === f.sha256,
        'FILE_DRIFT',
      );
  }
  const json = (m, args) => JSON.parse(docker(m, args));
  function collect(m, receipt, backendRollback, attempt) {
    validateFiles(m);
    const recovery = m.compatibilityProfile === compat.RECOVERY ? (options.composeAttestation || compat.attestRecovery)(m.docker) : null;
    if (recovery) check(recovery.profileId === compat.RECOVERY && recovery.plugin?.path === compat.profile(compat.RECOVERY).composePath &&
      recovery.plugin.sha256 === compat.profile(compat.RECOVERY).composeSha256 && /^[a-f0-9]{64}$/.test(recovery.policyFingerprint), 'COMPOSE_CREATOR_EVIDENCE');
    const compatibilityBinding = recovery ? {profileId: compat.RECOVERY, profileFingerprint: compat.ledger()[compat.RECOVERY],
      policyFingerprint: recovery.policyFingerprint, composeSha256: recovery.plugin.sha256} : undefined;
    if (recovery) {
      const v = json(m, ['version', '--format', '{{json .}}']), p = compat.profile(compat.RECOVERY);
      check(v.Client?.Version === p.clientVersion && v.Server?.Version === p.engineVersion &&
        v.Server.ApiVersion === p.maxApi && v.Server.MinAPIVersion === p.minApi, 'COMPOSE_CREATOR_EVIDENCE');
    }
    const context = json(m, ['context', 'inspect', m.docker.context]);
    check(
      context.length === 1 &&
        context[0].Endpoints.docker.Host === m.docker.endpoint,
      'DOCKER_TARGET_MISMATCH',
    );
    const info = json(m, ['info', '--format', '{{json .}}']);
    check(
      info.ID === m.docker.daemonId && info.OSType === 'linux',
      'DOCKER_TARGET_MISMATCH',
    );
    const before = json(
      m,
      composeArgs(m, m.compose.baselineFiles, ['config', '--format', 'json']),
    );
    const after = json(
      m,
      composeArgs(m, m.compose.candidateFiles, ['config', '--format', 'json']),
    );
    validateConfigs(m, before, after);
    const inspectedImages = {};
    for (const [name, spec] of Object.entries(m.images)) {
      const imagePair = [];
      for (const [reference, id] of [
        [spec.reference, spec.imageId],
        [spec.previousReference, spec.previousImageId],
      ]) {
        const images = parseImageInspect(docker(m, ['image', 'inspect', reference]));
        check(
          images.length === 1 &&
            images[0].Id === id &&
            images[0].Os === 'linux',
          'IMAGE_ID_MISMATCH',
        );
        check(
          images[0].Architecture === info.Architecture ||
            (info.Architecture === 'x86_64' &&
              images[0].Architecture === 'amd64') ||
            (info.Architecture === 'aarch64' &&
              images[0].Architecture === 'arm64'),
          'IMAGE_PLATFORM',
        );
        imagePair.push(images[0]);
        inspectedImages[id] = images[0];
      }
      verifyImageDefaults(m, name, imagePair, runtimeModel(after.services[name]));
    }
    const ids = docker(m, [
      'ps',
      '--all',
      '--quiet',
      '--no-trunc',
      '--filter',
      `label=com.docker.compose.project=${m.compose.project}`,
    ])
      .split(/\s+/)
      .filter(Boolean);
    check(ids.length === SERVICES.length || (backendRollback && ids.length === SERVICES.length - 1),
      'UNEXPECTED_CONTAINER');
    const containers = {};
    for (const c of json(m, ['inspect', ...ids])) {
      const labels = c.Config.Labels;
      const name = labels['com.docker.compose.service'];
      check(
        SERVICES.includes(name) &&
          !containers[name] &&
          labels['com.docker.compose.project'] === m.compose.project &&
          labels['com.docker.compose.oneoff']?.toLowerCase() !== 'true',
        'UNEXPECTED_CONTAINER',
      );
      containers[name] = c;
    }
    equal(
      Object.keys(containers).sort(),
      SERVICES.filter((name) => name !== 'backend' || containers.backend || !backendRollback).sort(),
      'UNEXPECTED_CONTAINER',
    );
    // Reconcile the independently captured runtime with effective image/Compose
    // properties BEFORE recreation, including rollback/no-op eligibility.
    const effectiveBefore = runtimeModel(before);
    const rawVersion = docker(m, ['compose', 'version', '--short']);
    if (m.composeNoDeps)
      check(rawVersion === m.composeNoDeps.version, 'COMPOSE_SCOPED_DEPENDENCIES_VERSION');
    let scopedAttempt;
    for (const name of m.services) {
      const c = containers[name];
      if (!c && backendRollback && name === 'backend') continue;
      if (backendRollback === 'protected' && name === 'backend') continue;
      check(inspectedImages[c.Image], 'RUNTIME_IMAGE_DRIFT');
      if (attempt?.name === name)
        scopedAttempt = verifyScopedAttempt(m, receipt, attempt, effectiveBefore.services[name], c);
      verifyRuntimeService(
        name,
        effectiveBefore.services[name],
        c,
        inspectedImages[c.Image],
        effectiveBefore,
        {
          check,
          equal,
          scopedDependencies: scopedAttempt?.name === name || Boolean(backendRollback && name === 'backend') ||
            expectsScopedDependencyLabel(m, name, effectiveBefore.services[name], c, receipt),
          verifyConfiguredAliases: Boolean(backendRollback && name === 'backend' &&
            c.State.Status === 'created'),
        },
      );
    }
    check(!attempt || scopedAttempt, 'ATTEMPT_PROVENANCE_DRIFT');
    if (recovery) { try { compat.composeMetadata(json(m, ['compose', 'docker-cli-plugin-metadata']), recovery.docker, compat.profile(compat.RECOVERY)); }
      catch { throw new ReleaseError('COMPOSE_CREATOR_EVIDENCE'); } }
    const creator = structuredClone(before);
    for (const name of m.services)
      if (containers[name]) creator.services[name].image = containers[name].Config.Image;
    // Re-hash Compose's escaped, resolved round-trip data without rereading env
    // files. Compose consumes its own doubled-dollar escaping exactly once.
    // This is config inspection only; every `up` still uses exactly five files.
    if (recovery) check(rawVersion === compat.profile(compat.RECOVERY).cliVersion, 'COMPOSE_CREATOR_EVIDENCE');
    const version = recovery ? rawVersion : rawVersion.replace(/^v/, '').replace(/-desktop\.\d+$/, '');
    const creatorVersion = recovery ? compat.profile(compat.RECOVERY).creatorVersion : version;
    const hashes = docker(
      m,
      [
        'compose',
        '--project-directory',
        m.compose.projectDirectory,
        '--project-name',
        m.compose.project,
        '-f',
        '-',
        'config',
        '--no-env-resolution',
        '--hash',
        '*',
      ],
      45_000,
      JSON.stringify(creator),
    );
    const creatorHashes = Object.fromEntries(
      hashes
        .split(/\r?\n/)
        .filter(Boolean)
        .map((row) => {
          const parts = row.trim().split(/\s+/);
          check(
            parts.length === 2 &&
              SERVICES.includes(parts[0]) &&
              HEX.test(parts[1]),
            'COMPOSE_CREATOR_EVIDENCE',
          );
          return parts;
        }),
    );
    for (const name of m.services) {
      const c = containers[name];
      if (!c && backendRollback && name === 'backend') continue;
      if (backendRollback === 'protected' && name === 'backend') continue;
      const labels = c.Config.Labels;
      check(
        labels['com.docker.compose.config-hash'] === creatorHashes[name] &&
          HEX.test(creatorHashes[name]),
        'BASELINE_COMPOSE_IDENTITY',
      );
      check(
        labels['com.docker.compose.version'] === creatorVersion &&
          labels['com.docker.compose.project.working_dir'] ===
            m.compose.projectDirectory,
        'COMPOSE_CREATOR_EVIDENCE',
      );
      try {
        verifyCreatorImage(
          {
            version,
            ...(recovery ? {compatibilityProfile: compat.RECOVERY, composeBinary: recovery.plugin} : {}),
            container: c,
            image: inspectedImages[c.Image],
            service: effectiveBefore.services[name],
            daemon: info,
          },
          () => imageEvidence(m, c.Image),
        );
      } catch {
        throw new ReleaseError('COMPOSE_CREATOR_EVIDENCE');
      }
    }
    const networks = {};
    for (const [name, spec] of Object.entries(m.infrastructure.networks)) {
      const [n] = json(m, ['network', 'inspect', spec.id]);
      check(
        n.Id === spec.id &&
          networkFingerprint(n) === spec.sha256 &&
          n.Name === before.networks[name].name,
        'NETWORK_DRIFT',
      );
      networks[name] = n;
    }
    for (const [name, c] of Object.entries(containers)) {
      if (backendRollback === 'protected' && name === 'backend') continue;
      const expected = Object.keys(before.services[name].networks)
        .map((n) => before.networks[n].name)
        .sort();
      equal(
        Object.keys(c.NetworkSettings.Networks).sort(),
        expected,
        'RUNTIME_NETWORK_MEMBERSHIP',
      );
      for (const [network, attachment] of Object.entries(
        c.NetworkSettings.Networks,
      )) {
        if (c.State.Running)
          check(
            attachment.NetworkID ===
              Object.values(networks).find((n) => n.Name === network)?.Id,
            'RUNTIME_NETWORK_ID',
          );
        if (attachment.Aliases?.includes('backend-proxy'))
          check(
            name === 'backend' && network === networks.proxy_link.Name,
            'RUNTIME_PROXY_ALIAS',
          );
      }
    }
    if (containers.backend?.State.Running && backendRollback !== 'protected')
      check(
        containers.backend.NetworkSettings.Networks[
          networks.proxy_link.Name
        ].Aliases?.includes('backend-proxy'),
        'RUNTIME_PROXY_ALIAS',
      );
    check(
      (!containers.backend || backendRollback === 'protected' || containers.backend.Config.Env.includes(
        `HOI4_TRUSTED_PROXY_CIDRS=${m.security.edgeIpv4}/32`,
      )) &&
        containers.edge.Config.Env.includes(
          'HOI4_BACKEND_UPSTREAM=backend-proxy:3001',
        ),
      'RUNTIME_PROXY_ENVIRONMENT',
    );
    equal(
      Object.keys(before.volumes || {}).sort(),
      Object.keys(m.infrastructure.volumes).sort(),
      'VOLUME_DRIFT',
    );
    for (const [name, spec] of Object.entries(m.infrastructure.volumes)) {
      check(before.volumes[name].name === spec.name, 'VOLUME_DRIFT');
      const [v] = json(m, ['volume', 'inspect', spec.name]);
      check(volumeFingerprint(v) === spec.sha256, 'VOLUME_DRIFT');
    }
    const edge = containers.edge;
    check(
      edge.NetworkSettings.Networks[networks.proxy_link.Name]?.IPAddress ===
        m.security.edgeIpv4,
      'EDGE_ADDRESS_DRIFT',
    );
    const proxy = networks.proxy_link;
    const feedGuard = m.infrastructure.feedGuard;
    const expectedMembers = [containers.backend, edge]
      .filter((c) => c?.State.Running)
      .map((c) => c.Id);
    if (feedGuard) expectedMembers.push(feedGuard.container.id);
    equal(
      Object.keys(proxy.Containers || {}).sort(),
      expectedMembers.sort(),
      'PROXY_MEMBERSHIP_DRIFT',
    );
    if (feedGuard) {
      // Resolve by the approved full ID, independently of the network member name.
      const members = json(m, ['inspect', '--type', 'container', feedGuard.container.id]);
      check(
        members.length === 1 && members[0]?.Id === feedGuard.container.id,
        'FEEDGUARD_CONTAINER_DRIFT',
      );
      const actual = feedGuardRecord(members[0], proxy);
      equal(actual.container, feedGuard.container, 'FEEDGUARD_CONTAINER_DRIFT');
      equal(
        actual.attachmentSha256,
        feedGuard.attachmentSha256,
        'FEEDGUARD_ATTACHMENT_DRIFT',
      );
    }
    const adapted = json(m, [
      'exec',
      edge.Id,
      'caddy',
      'adapt',
      '--config',
      '/etc/caddy/Caddyfile',
      '--adapter',
      'caddyfile',
    ]);
    const active = json(m, [
      'exec',
      edge.Id,
      'cat',
      '/config/caddy/autosave.json',
    ]);
    caddyPolicy(adapted, m.security.allowFeedGuardRoute);
    caddyPolicy(active, m.security.allowFeedGuardRoute);
    check(
      hash(adapted) === m.security.adaptedConfigSha256 &&
        hash(active) === m.security.activeConfigSha256,
      'CADDY_CONFIG_DRIFT',
    );
    return { before, after, containers, ...(scopedAttempt ? {scopedAttempt} : {}),
      ...(compatibilityBinding ? {compatibilityBinding} : {}) };
  }
  function verifyState(m, snapshot, receipt, rollback = false) {
    if (receipt && m.compatibilityProfile === compat.RECOVERY) check(hash(receipt.compatibilityBinding || null) === hash(snapshot.compatibilityBinding), 'RECEIPT_MANIFEST_MISMATCH');
    for (const name of SERVICES) {
      const c = snapshot.containers[name];
      const baseline = m.baselineContainers[name];
      const record = containerRecord(c);
      if (!m.services.includes(name))
        equal(record, baseline, 'PROTECTED_CONTAINER_DRIFT');
      else {
        // The independently checked attempt may be replaced, but cannot be
        // accepted as active. collect still verifies its full Compose runtime.
        if (rollback && snapshot.scopedAttempt?.name === name) continue;
        check(
          matchesBaselineRuntimeFingerprint(m, name, c, baseline.configurationSha256),
          'RUNTIME_CONFIG_DRIFT',
        );
        if (c.Id === baseline.id)
          equal(record, baseline, 'BASELINE_RUNTIME_DRIFT');
        else if (receipt?.currentRecords?.[name])
          equal(record, receipt.currentRecords[name], 'RELEASE_RUNTIME_DRIFT');
        const known = [baseline.id, receipt?.currentIds?.[name]].filter(
          Boolean,
        );
        check(known.includes(c.Id), 'CONTAINER_ID_DRIFT');
        const allowed = rollback
          ? [m.images[name].imageId, m.images[name].previousImageId]
          : [
              m.images[name].previousImageId,
              ...(receipt?.status === 'active' ? [m.images[name].imageId] : []),
            ];
        check(allowed.includes(c.Image), 'RUNTIME_IMAGE_DRIFT');
      }
    }
  }
  function plan(m) {
    validateManifest(m);
    requireSettled(m);
    const receipt = readReceipt(m);
    const snapshot = collect(m, receipt);
    requireSettled(m);
    equal(readReceipt(m), receipt, 'RECEIPT_CHANGED_DURING_PLAN');
    check(
      !receipt || ['active', 'rolled-back'].includes(receipt.status),
      'INCOMPLETE_RELEASE_USE_ROLLBACK',
    );
    verifyState(m, snapshot, receipt);
    for (const name of ['backend', 'frontend', 'edge', 'postgres']) {
      const c = snapshot.containers[name];
      check(
        c.State.Running &&
          (!c.State.Health || c.State.Health.Status === 'healthy'),
        'SERVICE_NOT_HEALTHY',
      );
    }
    const changes = m.services.filter(
      (name) => snapshot.containers[name].Image !== m.images[name].imageId,
    );
    const records = Object.fromEntries(
      SERVICES.map((s) => [s, containerRecord(snapshot.containers[s])]),
    );
    const token = hash({ manifest: hash(m), records, ...(snapshot.compatibilityBinding ? {compatibilityBinding: snapshot.compatibilityBinding} : {}) });
    return {
      outcome: 'PLAN',
      releaseId: m.releaseId,
      changes,
      token,
      snapshot,
      receipt,
    };
  }
  function up(m, files, name, expectedBinding, verifyFence = fence) {
    validateFiles(m);
    verifyFence(m); // Require the durable fence before spawning a mutating child.
    docker(
      m,
      composeArgs(m, files, [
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
        name,
      ]),
      120_000,
      undefined, expectedBinding,
    );
  }
  function recordAttempt(m, receipt, name, side, persist) {
    // Read just our service after Docker returns/fails. Never assume its ID survived.
    const ids = docker(m, [
      'ps',
      '--all',
      '--quiet',
      '--no-trunc',
      '--filter',
      `label=com.docker.compose.project=${m.compose.project}`,
      '--filter',
      `label=com.docker.compose.service=${name}`,
    ])
      .split(/\s+/)
      .filter(Boolean);
    check(ids.length === 1, 'ATTEMPT_CONTAINER_MISSING');
    const [c] = json(m, ['inspect', ids[0]]);
    check(
      c.Config.Labels['com.docker.compose.project'] === m.compose.project &&
        c.Config.Labels['com.docker.compose.service'] === name &&
        [m.images[name].imageId, m.images[name].previousImageId].includes(
          c.Image,
        ),
      'ATTEMPT_CONTAINER_UNSAFE',
    );
    const record = containerRecord(c);
    const previousId = receipt.currentIds[name];
    const labels = c.Config.Labels;
    const attempt = m.composeNoDeps && c.Id !== previousId ? {
      name, side, previousId, record, modelSha256: m.compose[side + 'ConfigSha256'],
      creatorConfigSha256: labels['com.docker.compose.config-hash'],
    } : null;
    if (attempt)
      check(labels['com.docker.compose.version'] === m.composeNoDeps.version &&
        labels['com.docker.compose.depends_on'] === '', 'ATTEMPT_CONTAINER_UNSAFE');
    const expected = m.baselineContainers[name].configurationSha256;
    if (!matchesBaselineRuntimeFingerprint(m, name, c, expected)) {
      const evidence = receipt.previousRuntimeFields?.[name];
      receipt.runtimeFingerprintFailure = {
        service: name, containerId: c.Id,
        expected, observed: baselineRuntimeFingerprint(m, name, c),
        fields: evidence ? changedRuntimeFields(evidence, runtimeFieldHashes(m, name, c)) : null,
      };
      if (attempt) {
        let proof;
        try {
          proof = collect(m, receipt, false, attempt).scopedAttempt;
        } catch (error) {
          receipt.scopedAttemptFailure = failureCode(error);
        }
        if (proof) {
          receipt.scopedAttempts = {...receipt.scopedAttempts, [name]: proof};
          persist(m, receipt);
          repairableAttempts.set(receipt, proof);
        }
      }
      throw new ReleaseError('ATTEMPT_RUNTIME_FINGERPRINT_DRIFT');
    }
    receipt.currentIds[name] = c.Id;
    receipt.currentRecords[name] = record;
    persist(m, receipt);
    repairableAttempts.delete(receipt);
  }
  function runAttempt(m, receipt, name, side, persist = saveReceipt, verifyFence = fence) {
    try {
      up(m, m.compose[side + 'Files'], name, receipt.compatibilityBinding, verifyFence);
    } catch (error) {
      if (error.code === 'DOCKER_COMMAND_FAILED') recordAttempt(m, receipt, name, side, persist);
      throw error;
    }
    recordAttempt(m, receipt, name, side, persist);
  }
  function verifyRollbackStart(m, receipt) {
    const attempt = repairableAttempts.get(receipt);
    verifyState(m, collect(m, receipt, false, attempt), receipt, true);
    return attempt;
  }
  function restore(m, receipt) {
    check(
      receipt &&
        receipt.manifestSha256 === hash(m) &&
        receipt.touched.every((s) => m.services.includes(s)),
      'ROLLBACK_RECEIPT_REQUIRED',
    );
    verifyRollbackStart(m, receipt);
    receipt.status = 'rolling-back';
    saveReceipt(m, receipt);
    for (const name of [...receipt.touched].reverse()) {
      runAttempt(m, receipt, name, 'baseline');
      const snapshot = collect(m, receipt);
      verifyState(m, snapshot, receipt, true);
      check(
        snapshot.containers[name].Image === m.images[name].previousImageId &&
          snapshot.containers[name].State.Running &&
          (!snapshot.containers[name].State.Health ||
            snapshot.containers[name].State.Health.Status === 'healthy'),
        'ROLLBACK_HEALTH_FAILED',
      );
    }
    receipt.status = 'rolled-back';
    saveReceipt(m, receipt);
    finishFence(m);
    return {
      outcome: 'ROLLED_BACK',
      releaseId: m.releaseId,
      services: receipt.touched,
    };
  }
  function activate(m, approval) {
    validateManifest(m);
    return locks(m, () => {
      const p = plan(m);
      check(
        HEX.test(approval) && approval === p.token,
        'PLAN_APPROVAL_MISMATCH',
      );
      if (!p.changes.length)
        return { outcome: 'NO_OP', releaseId: m.releaseId, services: [] };
      const receipt = {
        ...(p.snapshot.compatibilityBinding ? {compatibilityBinding: p.snapshot.compatibilityBinding} : {}),
        manifestSha256: hash(m),
        previousReleaseId: m.rollback.releaseId,
        approval,
        status: 'prepared',
        touched: [],
        currentIds: Object.fromEntries(
          SERVICES.map((s) => [s, p.snapshot.containers[s].Id]),
        ),
        currentRecords: {},
        previousContainers: Object.fromEntries(
          SERVICES.map((s) => [s, containerRecord(p.snapshot.containers[s])]),
        ),
        previousRuntimeFields: Object.fromEntries(m.services.map((name) =>
          [name, runtimeFieldHashes(m, name, p.snapshot.containers[name])])),
        previousConfigurationSha256: hash(p.snapshot.before),
        previousContext: {
          project: m.compose.project,
          projectDirectory: m.compose.projectDirectory,
          envFile: m.compose.envFile,
          files: m.compose.baselineFiles,
        },
        infrastructure: m.infrastructure,
        previousImages: Object.fromEntries(
          Object.entries(m.images).map(([s, i]) => [
            s,
            { reference: i.previousReference, imageId: i.previousImageId },
          ]),
        ),
      };
      saveReceipt(m, receipt);
      // Repeat every input/runtime check after writing recovery metadata, before up.
      try {
        verifyState(m, collect(m, receipt), receipt);
        for (const name of ['backend', 'frontend'].filter((s) =>
          p.changes.includes(s),
        )) {
          receipt.status = 'activating';
          receipt.touched.push(name);
          saveReceipt(m, receipt);
          runAttempt(m, receipt, name, 'candidate');
          const snapshot = collect(m, receipt);
          verifyState(m, snapshot, receipt, true);
          check(
            snapshot.containers[name].Image === m.images[name].imageId &&
              snapshot.containers[name].State.Running &&
              (!snapshot.containers[name].State.Health ||
                snapshot.containers[name].State.Health.Status === 'healthy'),
            'ACTIVATION_HEALTH_FAILED',
          );
        }
        receipt.status = 'active';
        saveReceipt(m, receipt);
        finishFence(m);
        return {
          outcome: 'ACTIVATED',
          releaseId: m.releaseId,
          services: p.changes,
        };
      } catch (error) {
        receipt.activationFailure = failureCode(error);
        if (error.code === 'DOCKER_OPERATION_INDETERMINATE') {
          receipt.status = 'indeterminate';
          saveReceipt(m, receipt);
          markIndeterminate(m);
          throw new ReleaseError(
            'INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED',
          );
        }
        try {
          return { ...restore(m, receipt), activationFailed: true };
        } catch (rollbackError) {
          receipt.rollbackFailure = failureCode(rollbackError);
          receipt.status =
            rollbackError.code === 'DOCKER_OPERATION_INDETERMINATE'
              ? 'indeterminate'
              : 'rollback-failed';
          saveReceipt(m, receipt);
          markIndeterminate(m);
          throw new ReleaseError('ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED');
        }
      }
    });
  }
  function rollback(m) {
    validateManifest(m);
    return locks(m, () => {
      requireSettled(m);
      const receipt = readReceipt(m);
      check(receipt, 'ROLLBACK_RECEIPT_REQUIRED');
      if (receipt.status === 'rolled-back') {
        verifyState(m, collect(m, receipt), receipt, true);
        return { outcome: 'NO_OP', releaseId: m.releaseId, services: [] };
      }
      try {
        return restore(m, receipt);
      } catch (error) {
        receipt.rollbackFailure = failureCode(error);
        receipt.status =
          error.code === 'DOCKER_OPERATION_INDETERMINATE'
            ? 'indeterminate'
            : 'rollback-failed';
        saveReceipt(m, receipt);
        markIndeterminate(m);
        throw new ReleaseError('ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED');
      }
    });
  }
  function recoveryJournal(m) {
    return path.join(m.stateDirectory, `${m.releaseId}.recovery.json`);
  }
  function recoveryEvidence(m, recovery) {
    validateManifest(m);
    keys(recovery, ['schemaVersion', 'manifestSha256', 'receiptSha256', 'fenceSha256',
      'backend', 'settledEvidence'], 'RECOVERY_EVIDENCE');
    validateContainerRecord(recovery.backend);
    check(
      recovery.schemaVersion === 1 && m.composeNoDeps && !m.compatibilityProfile &&
        m.services.length === 2 && recovery.manifestSha256 === hash(m) &&
        typeof recovery.settledEvidence === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{2,127}$/.test(recovery.settledEvidence) &&
        recovery.backend.id !== m.baselineContainers.backend.id &&
        recovery.backend.imageId === m.images.backend.imageId &&
        recovery.backend.status === 'running' && recovery.backend.exitCode === 0,
      'RECOVERY_EVIDENCE',
    );
    privateDirectory(m.stateDirectory);
    const receiptBytes = readProtected(receiptPath(m), true);
    const fenceBytes = readProtected(fencePath(m), true);
    check(hash(receiptBytes) === recovery.receiptSha256 &&
      hash(fenceBytes) === recovery.fenceSha256, 'RECOVERY_ORIGINAL_JOURNAL_DRIFT');
    const receipt = JSON.parse(receiptBytes);
    const originalFence = JSON.parse(fenceBytes);
    keys(originalFence, ['token', 'releaseId', 'manifestSha256', 'state'], 'RECOVERY_ORIGINAL_FENCE');
    check(originalFence.releaseId === m.releaseId && originalFence.manifestSha256 === hash(m) &&
      originalFence.state === 'indeterminate' &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(originalFence.token),
    'RECOVERY_ORIGINAL_FENCE');
    check(receipt.status === 'rollback-failed' && receipt.manifestSha256 === hash(m) &&
      receipt.previousReleaseId === m.rollback.releaseId &&
      receipt.previousConfigurationSha256 === m.compose.baselineConfigSha256 &&
      receipt.approval === hash({manifest: hash(m), records: m.baselineContainers}),
    'RECOVERY_ORIGINAL_RECEIPT');
    equal(receipt.touched, ['backend'], 'RECOVERY_ORIGINAL_RECEIPT');
    keys(receipt.currentRecords, [], 'RECOVERY_ORIGINAL_RECEIPT');
    equal(receipt.previousContainers, m.baselineContainers, 'RECOVERY_ORIGINAL_RECEIPT');
    equal(receipt.currentIds, Object.fromEntries(SERVICES.map((name) =>
      [name, m.baselineContainers[name].id])), 'RECOVERY_ORIGINAL_RECEIPT');
    equal(receipt.previousContext, {
      project: m.compose.project, projectDirectory: m.compose.projectDirectory,
      envFile: m.compose.envFile, files: m.compose.baselineFiles,
    }, 'RECOVERY_ORIGINAL_RECEIPT');
    equal(receipt.previousImages, Object.fromEntries(m.services.map((name) => [name, {
      reference: m.images[name].previousReference, imageId: m.images[name].previousImageId,
    }])), 'RECOVERY_ORIGINAL_RECEIPT');
    equal(receipt.infrastructure, m.infrastructure, 'RECOVERY_ORIGINAL_RECEIPT');
    return receipt;
  }
  function planRecovery(m, recovery) {
    const receipt = recoveryEvidence(m, recovery);
    check(!exists(recoveryJournal(m)), 'RECOVERY_JOURNAL_ALREADY_EXISTS');
    // This is a provisional view of ownership for verification only. The original
    // receipt and fence remain byte-for-byte unchanged.
    receipt.currentIds.backend = recovery.backend.id;
    receipt.currentRecords.backend = recovery.backend;
    const snapshot = collect(m, receipt);
    verifyState(m, snapshot, receipt, true);
    const {backend, frontend} = snapshot.containers;
    equal(containerRecord(backend), recovery.backend, 'RECOVERY_BACKEND_DRIFT');
    equal(containerRecord(frontend), m.baselineContainers.frontend, 'RECOVERY_FRONTEND_DRIFT');
    verifyRecoveryHealth(snapshot);
    recoveryEvidence(m, recovery);
    check(!exists(recoveryJournal(m)), 'RECOVERY_JOURNAL_ALREADY_EXISTS');
    return {outcome: 'RECOVERY_PLAN', releaseId: m.releaseId, changes: ['frontend'],
      token: hash({action: 'recover-frontend-v1', recovery: hash(recovery)}), receipt};
  }
  function verifyRecoveryHealth(snapshot) {
    for (const name of ['backend', 'frontend', 'edge', 'postgres']) {
      const state = snapshot.containers[name].State;
      check(state.Running && (!state.Health || state.Health.Status === 'healthy'),
        'RECOVERY_SERVICE_NOT_HEALTHY');
    }
  }
  function recover(m, recovery, approval) {
    return locks(m, () => {
      const p = planRecovery(m, recovery);
      check(HEX.test(approval) && approval === p.token, 'RECOVERY_APPROVAL_MISMATCH');
      const file = recoveryJournal(m);
      const receipt = {...p.receipt, recoveryApproval: p.token, recoveryEvidence: hash(recovery), status: 'prepared'};
      const persist = (_m, record) => writePrivateJson(file, record);
      const originalFence = () => recoveryEvidence(m, recovery);
      writePrivateJson(file, receipt, true);

      function change(name, candidate) {
        runAttempt(m, receipt, name, candidate ? 'candidate' : 'baseline', persist, originalFence);
        const snapshot = collect(m, receipt);
        verifyState(m, snapshot, receipt, true);
        const c = snapshot.containers[name];
        check(c.Image === m.images[name][candidate ? 'imageId' : 'previousImageId'] &&
          c.State.Running && (!c.State.Health || c.State.Health.Status === 'healthy'),
        'RECOVERY_HEALTH_FAILED');
        return snapshot;
      }

      const starting = collect(m, receipt);
      verifyState(m, starting, receipt, true);
      verifyRecoveryHealth(starting);
      receipt.previousRuntimeFields = Object.fromEntries(m.services.map((name) =>
        [name, runtimeFieldHashes(m, name, starting.containers[name])]));
      receipt.status = 'activating';
      receipt.touched.push('frontend');
      persist(m, receipt);
      try {
        verifyRecoveryHealth(change('frontend', true));
        originalFence();
        receipt.status = 'active';
        persist(m, receipt);
        return {outcome: 'RECOVERED', releaseId: m.releaseId, services: ['frontend']};
      } catch (error) {
        receipt.recoveryFailure = failureCode(error);
        if (error.code === 'DOCKER_OPERATION_INDETERMINATE') {
          receipt.status = 'indeterminate';
          persist(m, receipt);
          throw new ReleaseError('RECOVERY_OPERATION_INDETERMINATE');
        }
        try {
          originalFence();
          const attempt = verifyRollbackStart(m, receipt);
          const restoreNames = ['frontend', 'backend'].filter((name) =>
            receipt.currentIds[name] !== m.baselineContainers[name].id || name === attempt?.name);
          receipt.status = 'rolling-back';
          persist(m, receipt);
          for (const name of restoreNames) change(name, false);
          const restored = collect(m, receipt);
          verifyState(m, restored, receipt, true);
          verifyRecoveryHealth(restored);
          for (const name of m.services)
            check(restored.containers[name].Image === m.images[name].previousImageId,
              'RECOVERY_BASELINE_IMAGE_MISMATCH');
          originalFence();
          receipt.status = 'rolled-back';
          persist(m, receipt);
          return {outcome: 'RECOVERY_ROLLED_BACK', releaseId: m.releaseId,
            services: restoreNames, activationFailed: true};
        } catch (rollbackError) {
          receipt.rollbackFailure = failureCode(rollbackError);
          receipt.status = rollbackError.code === 'DOCKER_OPERATION_INDETERMINATE'
            ? 'indeterminate' : 'rollback-failed';
          persist(m, receipt);
          throw new ReleaseError('RECOVERY_ROLLBACK_BLOCKED');
        }
      }
    });
  }
  function inspectBackendRollback(m, incident, protectedOnly = false) {
    recoveryEvidence(m, incident);
    const snapshot = collect(m, null, protectedOnly ? 'protected' : true);
    for (const name of SERVICES.filter((service) => service !== 'backend'))
      equal(containerRecord(snapshot.containers[name]), m.baselineContainers[name], 'PROTECTED_CONTAINER_DRIFT');
    return snapshot;
  }
  function inspectFinalization(m, originalReceipt, records) {
    const {backend, frontend} = records;
    const receipt = {...originalReceipt, status: 'active',
      currentIds: {...originalReceipt.currentIds, backend: backend.id, frontend: frontend.id},
      currentRecords: {backend, frontend}};
    const snapshot = collect(m, receipt);
    verifyState(m, snapshot, receipt);
    verifyRecoveryHealth(snapshot);
    for (const name of ['backend', 'frontend']) {
      const c = snapshot.containers[name];
      const labels = c.Config.Labels;
      check(c.Image === m.images[name].imageId && c.State.Health?.Status === 'healthy' &&
        !c.State.OOMKilled && !c.State.Paused && !c.State.Restarting &&
        labels['com.docker.compose.depends_on'] === '' &&
        labels['com.docker.compose.project.config_files'] === m.compose.candidateFiles.map(({path}) => path).join(','),
      'FINALIZATION_CONTAINER_PROVENANCE');
    }
    return snapshot;
  }
  return { plan, activate, rollback, planRecovery, recover, inspectBackendRollback, inspectFinalization,
    checkBackendRollbackIncident: recoveryEvidence };
}
function main(argv) {
  check(argv.length >= 2, 'USAGE_plan_OR_activate_OR_rollback_MANIFEST');
  const [command, file, flag, approval] = argv;
  check(['plan', 'activate', 'rollback', 'recovery-plan', 'recover'].includes(command), 'USAGE');
  check(
    command === 'recover'
      ? argv.length === 5 && approval === '--approve'
      : command === 'recovery-plan'
        ? argv.length === 3
        : command === 'activate'
      ? argv.length === 4 && flag === '--approve'
      : argv.length === 2,
    'USAGE',
  );
  if (!['plan', 'recovery-plan'].includes(command))
    check(process.platform === 'linux', 'ACTIVATION_REQUIRES_LINUX');
  const m = loadManifest(file);
  const tool = createTool();
  let result;
  if (command === 'recover' || command === 'recovery-plan') {
    const evidence = JSON.parse(readProtected(flag, true));
    result = command === 'recover' ? tool.recover(m, evidence, argv[4]) : tool.planRecovery(m, evidence);
  } else {
    result = command === 'activate' ? tool.activate(m, approval) : tool[command](m);
  }
  const report = {
    outcome: result.outcome,
    releaseId: result.releaseId,
    services: result.changes || result.services,
    ...(result.token ? { approvalToken: result.token } : {}),
  };
  console.log(JSON.stringify(report));
  if (result.activationFailed) process.exitCode = 1;
}
module.exports = {
  createTool,
  validateManifest,
  validateConfigs,
  hash,
  containerRecord,
  feedGuardRecord,
  containerFingerprint,
  baselineRuntimeFingerprint,
  matchesBaselineRuntimeFingerprint,
  equivalentEmptyDnsField,
  runtimeFieldHashes,
  runtimeFingerprintDifferences,
  networkFingerprint,
  volumeFingerprint,
  caddyPolicy,
  acquireLocks,
  loadManifest,
  composeArgs,
  sanitizedEnvironment,
  runtimeModel,
  mutationProcess,
  writePrivateJson,
  runDocker,
  validateAncestors,
  regular,
  readProtected,
  privateDirectory,
  fencePath,
  ReleaseError,
};
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(
      JSON.stringify({
        outcome: 'BLOCKED',
        code: failureCode(error),
        detail:
          'No raw Docker output or configuration is logged. Inspect protected release receipt before recovery.',
      }),
    );
    process.exitCode = 1;
  }
}
