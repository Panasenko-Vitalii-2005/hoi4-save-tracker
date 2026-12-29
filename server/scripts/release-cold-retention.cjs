'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {hash, volumeFingerprint, ReleaseError} = require('./verify-release-plan.cjs');

const HASH = /^[a-f0-9]{64}$/;
const ARTIFACT = /^([a-f0-9]{64})\.json\.gz$/;
const TEMPORARY = /^[a-f0-9]{64}\.json\.gz\.[a-f0-9-]{36}\.tmp$/;
const PG = 'exec psql -v ON_ERROR_STOP=1 -XwAtq -U "$POSTGRES_USER" -d "$POSTGRES_DB"';
const SQL = `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT jsonb_build_object(
  'readOnly', current_setting('transaction_read_only'),
  'clients', (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
    AND backend_type='client backend' AND pid<>pg_backend_pid()),
  'owners', coalesce((SELECT jsonb_agg(r ORDER BY r->>'user_id',r->>'analysis_hash')
    FROM (SELECT to_jsonb(o)-'history_metadata' AS r FROM analysis_ownership o LIMIT 10001) a),'[]'::jsonb)
);
ROLLBACK;
`;

function check(value, code) {
  if (!value) throw new ReleaseError(code);
}
function fileIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(':');
}
function withHistoryFile(file, optional, read) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ENOENT' && optional) return null;
    throw e;
  }
  try {
    return read(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function bytes(file, limit, optional = false) {
  return withHistoryFile(file, optional, (fd) => {
    const before = fs.fstatSync(fd, {bigint: true});
    check(before.isFile() && before.size <= BigInt(limit), 'COLD_AUDIT_FILE_UNSAFE');
    const content = fs.readFileSync(fd);
    const after = fs.lstatSync(file, {bigint: true});
    check(after.isFile() && fileIdentity(before) === fileIdentity(after), 'COLD_AUDIT_FILE_MOVED');
    return content;
  });
}
function integer(env, name, fallback) {
  const value = Number(env[name] ?? fallback);
  check(Number.isSafeInteger(value) && value > 0, 'COLD_AUDIT_LIMIT');
  return value;
}
function readRecent(folder, env) {
  const raw = bytes(path.join(folder, 'recent-analyses.json'), 8 * 1024 * 1024);
  const rows = JSON.parse(raw)?.items;
  check(Array.isArray(rows) && rows.length <= integer(env, 'HOI4_RECENT_ANALYSES_LIMIT', 200),
    'COLD_AUDIT_RECENT_LIMIT');
  const result = new Map();
  for (const r of rows) {
    check(r && typeof r.hash === 'string' && HASH.test(r.hash) && typeof r.fileName === 'string' &&
      typeof r.analyzedAt === 'string' && Number.isFinite(Date.parse(r.analyzedAt)) && !result.has(r.hash),
    'COLD_AUDIT_RECENT_INVALID');
    result.set(r.hash, {hash: r.hash, fileName: r.fileName, analyzedAt: new Date(r.analyzedAt).toISOString(),
      pinned: r.pinned === true, saved: r.hasPersistedResult === true});
  }
  return result;
}
function readShared(folder) {
  const raw = bytes(path.join(folder, 'shared-analyses.json'), 8 * 1024 * 1024, true);
  if (!raw) return [];
  const store = JSON.parse(raw);
  check(store?.formatVersion === 1 && Array.isArray(store.items) && store.items.length <= 10_000,
    'COLD_AUDIT_SHARED_INVALID');
  const ids = new Set(), keys = new Set();
  return store.items.map((r) => {
    check(r && typeof r.id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(r.id) && typeof r.hash === 'string' &&
      /^[a-fA-F0-9]{64}$/.test(r.hash) && typeof r.createdAt === 'string' &&
      Number.isFinite(Date.parse(r.createdAt)) && !ids.has(r.id) && !keys.has(r.hash.toLowerCase()),
    'COLD_AUDIT_SHARED_INVALID');
    ids.add(r.id);
    keys.add(r.hash.toLowerCase());
    return {id: r.id, hash: r.hash.toLowerCase(), createdAt: new Date(r.createdAt).toISOString()};
  });
}

function historyVolume(m, docker) {
  const specification = m.infrastructure.volumes['analysis-history'];
  check(specification, 'COLD_AUDIT_HISTORY_VOLUME');
  const [volume] = JSON.parse(docker(['volume', 'inspect', specification.name]));
  check(volumeFingerprint(volume) === specification.sha256 && volume.Driver === 'local' &&
    !Object.keys(volume.Options || {}).length && path.isAbsolute(volume.Mountpoint),
  'COLD_AUDIT_HISTORY_VOLUME');
  const folder = volume.Mountpoint;
  check(fs.realpathSync(folder) === folder && fs.lstatSync(folder).isDirectory(), 'COLD_AUDIT_HISTORY_PATH');
  return {specification, folder};
}

function resultsDirectory(folder) {
  const results = path.join(folder, 'analysis-results');
  check(fs.realpathSync(results) === results && fs.lstatSync(results).isDirectory(), 'COLD_AUDIT_RESULTS_PATH');
  return results;
}

function resultEntries(results) {
  const entries = fs.readdirSync(results, {withFileTypes: true});
  check(entries.length <= 20_000, 'COLD_AUDIT_SIZE');
  return entries;
}

function checkHistoryAccess(m, docker) {
  const readable = (file, optional = false) => withHistoryFile(file, optional, (fd) => {
    check(fs.fstatSync(fd).isFile(), 'COLD_AUDIT_FILE_UNSAFE');
  });
  try {
    const {folder} = historyVolume(m, docker);
    readable(path.join(folder, 'recent-analyses.json'));
    readable(path.join(folder, 'shared-analyses.json'), true);
    const results = resultsDirectory(folder);
    for (const entry of resultEntries(results)) {
      if (ARTIFACT.test(entry.name)) {
        check(entry.isFile(), 'COLD_AUDIT_FILE_UNSAFE');
        readable(path.join(results, entry.name));
      }
    }
  } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM')
      throw new ReleaseError('ANALYSIS_HISTORY_ACCESS_DENIED');
    throw error;
  }
}

function audit(m, snapshot, docker, runningBackendId = null) {
  const {specification, folder} = historyVolume(m, docker);
  const env = snapshot.before.services.backend.environment;
  check(env.HOI4_RECENT_ANALYSES_FILE === '/app/data/recent-analyses.json' &&
    env.HOI4_SHARED_ANALYSES_FILE === '/app/data/shared-analyses.json' &&
    env.HOI4_ANALYSIS_RESULTS_DIR === '/app/data/analysis-results', 'COLD_AUDIT_STORAGE_PROFILE');

  function observeWriters() {
    const running = docker(['ps', '--quiet', '--no-trunc'])
      .split(/\s+/).filter(Boolean);
    if (running.length) {
      const containers = JSON.parse(docker(['inspect', '--type', 'container', ...running]));
      for (const other of containers)
        check(other.Id === runningBackendId || !other.Mounts.some((mount) => mount.RW && (
          mount.Name === specification.name || mount.Source === folder ||
          (mount.Type === 'bind' && typeof mount.Source === 'string' &&
            (mount.Source === '/' || folder.startsWith(mount.Source + '/') || mount.Source.startsWith(folder + '/')))
        )), 'COLD_AUDIT_OTHER_HISTORY_WRITER');
    }
    const state = JSON.parse(docker(['exec', '-i', snapshot.containers.postgres.Id, '/bin/sh', '-ceu', PG], SQL));
    check(state.readOnly === 'on' && (runningBackendId || state.clients === 0),
      'COLD_AUDIT_DATABASE_WRITER');
    check(Array.isArray(state.owners) && state.owners.length <= 10_000 && state.owners.every((row) =>
      typeof row.user_id === 'string' && typeof row.analysis_hash === 'string' && HASH.test(row.analysis_hash)),
    'COLD_AUDIT_OWNERSHIP_INVALID');
    return {rows: state.owners, digest: hash(state.owners)};
  }
  const owners = observeWriters();
  const owned = new Set(owners.rows.map((r) => r.analysis_hash));
  const recent = readRecent(folder, env);
  const shared = readShared(folder);
  const sharedHashes = new Set(shared.map((row) => row.hash));
  const results = resultsDirectory(folder);
  const directoryIdentity = fileIdentity(fs.lstatSync(results, {bigint: true}));
  const entries = resultEntries(results);
  const observed = new Map();
  let total = 0;
  let possibleEviction = false;
  for (const entry of entries) {
    const matched = ARTIFACT.exec(entry.name);
    check(!TEMPORARY.test(entry.name), 'COLD_AUDIT_TEMPORARY_ARTIFACT');
    if (!matched) continue;
    const key = matched[1];
    check(entry.isFile(), 'COLD_AUDIT_FILE_UNSAFE');
    const artifact = bytes(path.join(results, entry.name), 128 * 1024 * 1024);
    const envelope = JSON.parse(gunzipSync(artifact, {maxOutputLength: 512 * 1024 * 1024}));
    check([1, 2].includes(envelope?.formatVersion) && envelope.hash === key &&
      typeof envelope.savedAt === 'string' && Number.isFinite(Date.parse(envelope.savedAt)) &&
      envelope.result && typeof envelope.result === 'object' &&
      (envelope.formatVersion === 1 || (envelope.comparisonContext && typeof envelope.comparisonContext === 'object')),
    'COLD_AUDIT_INVALID_ARTIFACT');
    const protectedResult = owned.has(key) || sharedHashes.has(key) || recent.get(key)?.pinned === true;
    check(protectedResult || recent.has(key), 'COLD_AUDIT_OLD_STARTUP_WOULD_PRUNE');
    possibleEviction ||= !protectedResult;
    total += artifact.length;
    observed.set(key, hash(artifact));
  }
  const budget = integer(env, 'HOI4_ANALYSIS_RESULTS_MAX_BYTES', 128 * 1024 * 1024);
  check(total <= budget || !possibleEviction, 'COLD_AUDIT_OLD_STARTUP_WOULD_EVICT');
  const referenced = [...owned, ...sharedHashes, ...[...recent.values()].filter((a) => a.saved).map((a) => a.hash)];
  check(referenced.every((key) => observed.has(key)), 'COLD_AUDIT_MISSING_ARTIFACT');
  check(owners.digest === observeWriters().digest, 'COLD_AUDIT_OWNERSHIP_DRIFT');
  check(directoryIdentity === fileIdentity(fs.lstatSync(results, {bigint: true})), 'COLD_AUDIT_RESULTS_MOVED');
  check(hash([...recent]) === hash([...readRecent(folder, env)]) && hash(shared) === hash(readShared(folder)),
    'COLD_AUDIT_INDEX_DRIFT');
  // Retain only content digests and counts. Derived history metadata may be populated on startup.
  return {
    ownershipSha256: owners.digest,
    recentSha256: hash([...recent]),
    sharesSha256: hash(shared),
    artifactsSha256: hash([...observed].sort(([a], [b]) => a.localeCompare(b))),
    artifactCount: observed.size,
  };
}

module.exports = {audit, checkHistoryAccess};
