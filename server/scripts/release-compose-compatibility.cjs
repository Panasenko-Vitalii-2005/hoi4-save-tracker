'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const CONFIG = '/home/tester/acceptance-inputs/docker-config';
const BINARY = '/usr/libexec/docker/cli-plugins/docker-compose';
const BASELINE = 'engine-29.9.1-compose-5.6.0';
const RECOVERY = 'ubuntu-engine-29.1.3-compose-2.40.3';
const profiles = Object.freeze({
  [BASELINE]: Object.freeze({id: BASELINE, engineVersion: '29.9.1', clientVersion: '29.9.1',
    minApi: '1.44', maxApi: '1.56', directApi: '1.56', composeSdkApi: '1.56',
    cliVersion: '5.6.0', creatorVersion: '5.6.0', algorithm: 'native-manifest',
    composePath: BINARY, storageDriver: null, composeSha256: null, provenance: 'ROOT_OWNED_HOST_POLICY'}),
  [RECOVERY]: Object.freeze({id: RECOVERY, engineVersion: '29.1.3', clientVersion: '29.1.3',
    minApi: '1.44', maxApi: '1.52', directApi: '1.52', composeSdkApi: '1.51',
    cliVersion: '2.40.3+ds1-0ubuntu1', creatorVersion: '2.40.3', algorithm: 'image-inspect-id',
    composePath: BINARY, storageDriver: 'overlayfs', composeSha256: '93226cc2ea191353641921350ad87d96cb942e29a21c7c68c430adfd9954af34',
    packageSha256: 'fb8bbea5614c65cbdf426a7fd13bfeaf0f777a8f4d62758fbbfa4f051be330da',
    origSha256: 'f1292806d4c00cc831c6236b35410801b9adf3209d448f7db228d5df2197d4b2',
    packagingSha256: 'bc1ff00e2d88f83edd877a71920068133aef33ab3416615ee1666cbc29524a0b',
    provenance: 'ubuntu:docker-compose-v2=2.40.3+ds1-0ubuntu1;amd64;360dfc5204f9b6dc06ca322c563e7d3ff6dbf3ee'})
});
function requireProfile(ok) { if (!ok) throw new Error('DOCKER_COMPATIBILITY_PROFILE'); }
function profile(id) { requireProfile(Object.hasOwn(profiles, id)); return profiles[id]; }
function validated(p) { requireProfile(Object.values(profiles).includes(p)); return p; }
function forDocker(d) {
  // Schema-2 historical policy has exactly one meaning; never infer recovery
  // support from a daemon's maximum API or an unrecognized version suffix.
  const p = profile(Object.hasOwn(d, 'compatibilityProfile') ? d.compatibilityProfile : BASELINE);
  requireProfile(d.engineVersion === p.engineVersion && d.composeExecutable === p.composePath &&
    /^[a-f0-9]{64}$/.test(d.composeSha256) && (!p.composeSha256 || d.composeSha256 === p.composeSha256));
  return p;
}
function route(p, suffix) {
  validated(p); requireProfile(typeof suffix === 'string' && suffix.startsWith('/') && !/[\0\r\n]/.test(suffix));
  return `/v${p.directApi}${suffix}`;
}
function fingerprint(value) {
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ?
    Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  return crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
function ledger() { return Object.fromEntries(Object.values(profiles).map(p => [p.id,
  crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex')])); }
function recoveryComposeVersionStdout(stdout) {
  // The approved Linux command emits exactly the version followed by one LF.
  // Remove only that framing byte; all other characters remain significant.
  requireProfile(typeof stdout === 'string' && stdout.endsWith('\n'));
  const version = stdout.slice(0, -1);
  requireProfile(version === profiles[RECOVERY].cliVersion);
  return version;
}
function composeMetadata(metadata, d, p) {
  validated(p);
  requireProfile(d.composeExecutable === p.composePath && metadata && !Array.isArray(metadata) &&
    metadata.SchemaVersion === '0.1.0' && metadata.Vendor === 'Docker Inc.' &&
    typeof metadata.Version === 'string' && metadata.Version.replace(/^v/, '') === p.cliVersion &&
    typeof metadata.ShortDescription === 'string' && metadata.ShortDescription.length > 0 &&
    !metadata.Err && !metadata.Error);
  return {path: d.composeExecutable, sha256: d.composeSha256, version: p.cliVersion};
}
// Only these built-ins may reach the pinned Docker CLI. No help, completion,
// plugin command, `info` (which runs ALL plugin metadata), or arbitrary argv.
// Captured non-TTY stdio and the empty fixed config exclude aliases and
// interactive hooks. Exact argv excludes help/completion/plugin discovery.
function dockerBuiltinArgs(args) {
  const same = expected => JSON.stringify(args) === JSON.stringify(expected);
  const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && value.length === 64;
  const image = value => typeof value === 'string' && /^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[a-f0-9]{64})$/.test(value);
  requireProfile(Array.isArray(args) && args.every(a => typeof a === 'string' && !/[\0\r\n]/.test(a)));
  const ps = args.slice(0, 5).join('\0') === ['ps','--all','--quiet','--no-trunc','--filter'].join('\0') &&
    /^label=com\.docker\.compose\.project=[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(args[5] || '') &&
    (args.length === 6 || args.length === 8 && args[6] === '--filter' && /^label=com\.docker\.compose\.service=(backend|frontend)$/.test(args[7]));
  requireProfile(same(['version','--format','{{json .}}']) || same(['context','show']) || same(['context','inspect','default']) || ps ||
    args.length === 3 && args[0] === 'image' && args[1] === 'inspect' && image(args[2]) ||
    args[0] === 'inspect' && args.length >= 2 && args.length <= 6 && args.slice(1).every(id) ||
    args.length === 3 && args[0] === 'network' && args[1] === 'inspect' && id(args[2]) ||
    args.length === 3 && args[0] === 'volume' && args[1] === 'inspect' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(args[2]) ||
    args[0] === 'exec' && id(args[1]) && (same(['exec',args[1],'caddy','adapt','--config','/etc/caddy/Caddyfile','--adapter','caddyfile']) ||
      same(['exec',args[1],'cat','/config/caddy/autosave.json'])));
  return args;
}
// Filesystem resolution is checked before executing any Compose command, not
// just an unrelated binary at the policy path. Never execute a candidate to
// discover its identity. Missing/invalid higher-priority candidates block.
function resolvePlugin(d, p, {io = fs, read} = {}) {
  validated(p); requireProfile(d.configDirectory === CONFIG && d.composeExecutable === p.composePath);
  requireProfile(typeof read === 'function');
  const config = JSON.parse(read(`${CONFIG}/config.json`, false).toString('utf8'));
  requireProfile(JSON.stringify(config) === '{}' || JSON.stringify(config) === '{"auths":{}}');
  const directories = [`${CONFIG}/cli-plugins`, '/usr/local/lib/docker/cli-plugins',
    '/usr/local/libexec/docker/cli-plugins', '/usr/lib/docker/cli-plugins', '/usr/libexec/docker/cli-plugins'];
  let selected;
  for (const dir of directories) {
    const candidate = `${dir}/docker-compose`;
    try { io.lstatSync(candidate); selected = candidate; break; }
    catch (e) { requireProfile(e.code === 'ENOENT'); }
  }
  requireProfile(selected === d.composeExecutable);
  const bytes = read(selected, true);
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  requireProfile(digest === d.composeSha256 && (!p.composeSha256 || digest === p.composeSha256));
  return {path: selected, sha256: digest, version: p.cliVersion};
}
function rootBinary(file, io = fs, {uid = 0, privatePath = false, maxBytes = 128 * 1024 * 1024} = {}) {
  requireProfile(path.posix.isAbsolute(file) && path.posix.normalize(file) === file && !file.includes('\\'));
  let current = '/', checked;
  for (const part of file.slice(1).split('/')) {
    current = path.posix.join(current, part); const s = io.lstatSync(current);
    requireProfile([0, uid].includes(s.uid) && !(s.mode & 0o022) && !s.isSymbolicLink() && io.realpathSync(current) === current);
    requireProfile(current === file ? s.isFile() && s.nlink === 1 && s.size <= maxBytes : s.isDirectory());
    if (current === file && privatePath) requireProfile(!(s.mode & 0o077));
    if (current === file) checked = s;
  }
  const fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = io.fstatSync(fd);
    requireProfile(before.dev === checked.dev && before.ino === checked.ino && before.size === checked.size && before.nlink === 1);
    const bytes = io.readFileSync(fd), after = io.fstatSync(fd), named = io.lstatSync(file);
    requireProfile(bytes.length === before.size && before.dev === named.dev && before.ino === named.ino &&
      before.size <= maxBytes && named.size === before.size && after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs &&
      named.nlink === 1 && after.nlink === 1 && named.isFile() && !named.isSymbolicLink() &&
      [0, uid].includes(named.uid) && !(named.mode & 0o022) && (!privatePath || !(named.mode & 0o077)) && io.realpathSync(file) === file);
    return bytes;
  } finally { io.closeSync(fd); }
}
function attestRecovery(target, {io = fs, platform = process.platform, uid = process.getuid?.(), env = process.env} = {}) {
  const p = profile(RECOVERY);
  requireProfile(!Object.keys(env).some(k => /^(DOCKER_|COMPOSE_|NODE_OPTIONS$|NODE_PATH$|LD_|DYLD_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$)/i.test(k)));
  requireProfile(platform === 'linux' && Number.isInteger(uid) && uid > 0);
  const policyBytes = rootBinary('/etc/hoi4-release-acceptance/host.json', io, {maxBytes: 1024 * 1024});
  const policy = JSON.parse(policyBytes.toString('utf8'));
  const d = policy.docker;
  requireProfile(policy.schemaVersion === 3 && policy.disposable === true && policy.identity?.uid === uid && policy.identity.user === 'tester' && policy.identity.platform === 'linux' &&
    policy.identity.architecture === 'x64' && /^v22\./.test(process.version) && process.execPath === d?.nodeExecutable &&
    d?.compatibilityProfile === RECOVERY && forDocker(d) === p && target.context === 'default' && d.context === target.context &&
    target.endpoint === 'unix:///var/run/docker.sock' && d.endpoint === target.endpoint && d.daemonId === target.daemonId &&
    d.executable === '/usr/bin/docker');
  requireProfile(crypto.createHash('sha256').update(rootBinary(d.executable, io)).digest('hex') === d.executableSha256);
  requireProfile(crypto.createHash('sha256').update(rootBinary(d.nodeExecutable, io)).digest('hex') === d.nodeSha256);
  for (const dir of ['/', '/var', '/run']) { const s = io.lstatSync(dir);
    requireProfile(s.uid === 0 && s.isDirectory() && !s.isSymbolicLink() && !(s.mode & 0o022) && io.realpathSync(dir) === dir); }
  const alias = io.lstatSync('/var/run'), socket = io.lstatSync('/run/docker.sock');
  requireProfile(alias.isSymbolicLink() && alias.uid === 0 && io.realpathSync('/var/run') === '/run' &&
    socket.isSocket() && !socket.isSymbolicLink() && socket.uid === 0 && !(socket.mode & 7) &&
    d.socket?.path === '/run/docker.sock' && String(socket.dev) === d.socket.dev && String(socket.ino) === d.socket.ino &&
    socket.uid === d.socket.uid && socket.gid === d.socket.gid && (socket.mode & 0o777) === d.socket.mode);
  const plugin = resolvePlugin(d, p, {io, read: (file, binary) => rootBinary(file, io,
    binary ? {} : {uid, privatePath: true, maxBytes: 1024 * 1024})});
  return {profileId: p.id, policyFingerprint: fingerprint(policy), docker: d, plugin};
}
module.exports = {BASELINE, RECOVERY, CONFIG, profile, validated, forDocker, route, ledger, recoveryComposeVersionStdout, composeMetadata, dockerBuiltinArgs, resolvePlugin, rootBinary, attestRecovery, fingerprint};
