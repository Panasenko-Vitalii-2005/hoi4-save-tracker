'use strict';
const http = require('node:http');
const { readCommand, jsonRead } = require('./read-command.cjs');
const { check, SafetyError, imageId, hash, sha } = require('./safety.cjs');
const { INPUT_ROOT, readProtected, inspectPath } = require('./fixtures.cjs');
const compat = require('../release-compose-compatibility.cjs');
const baseline = compat.profile(compat.BASELINE);

function requireNoOverrides(env) {
  for (const key of Object.keys(env)) check(!/^(DOCKER_|COMPOSE_|HOI4_|POSTGRES_|PRIVATE_ALPHA_|DATABASE_URL$|ACME_EMAIL$|NODE_OPTIONS$|NODE_PATH$|BASH_ENV$|ENV$|LD_|DYLD_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$)/i.test(key), 'ENVIRONMENT_OVERRIDE');
}
function approvedEndpoint(endpoint) {
  check(endpoint === 'unix:///var/run/docker.sock', 'UNSAFE_SOCKET');
  return '/var/run/docker.sock';
}
function requireRead(method, route, profile = baseline) {
  compat.validated(profile);
  const prefix = `/v${profile.directApi}`;
  const relative = typeof route === 'string' && route.startsWith(prefix + '/') ? route.slice(prefix.length) : '';
  check(method === 'GET' && typeof route === 'string' && !/[\0\r\n]/.test(route) &&
    (route === '/version' || ['/info', '/containers/json?all=true', '/networks', '/volumes'].includes(relative) ||
    /^\/images\/sha256:[a-f0-9]{64}\/json\?manifests=true$/.test(relative) || /^\/networks\/[a-f0-9]{64}$/.test(relative)), 'READ_NOT_ALLOWED');
}
function localGet(endpoint, route, remainingMs = 4000, profile = baseline) {
  const socketPath = approvedEndpoint(endpoint);
  requireRead('GET', route, profile);
  check(remainingMs > 0, 'READ_FAILED');
  return new Promise((resolve, reject) => {
    const fail = () => reject(new SafetyError('READ_FAILED'));
    const request = http.get({ socketPath, path: route, agent: false, method: 'GET' }, response => {
      let size = 0; const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) { request.destroy(); fail(); } else chunks.push(chunk);
      });
      response.on('error', fail);
      response.on('end', () => {
        try { check(response.statusCode === 200, 'READ_FAILED'); resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { fail(); }
      });
      response.on('aborted', fail);
    });
    const timer = setTimeout(() => { request.destroy(); fail(); }, Math.min(4000, remainingMs));
    request.on('close', () => clearTimeout(timer)); request.on('error', fail);
  });
}
function inspectDefaultContext({ executable, executableSha256, configDirectory, context }, remainingMs = 10000) {
  check(context === 'default', 'CONTEXT_REJECTED');
  check(process.platform === 'linux', 'HOST_REQUIRES_LINUX');
  check(typeof executable === 'string' && executable.startsWith('/usr/') && sha(executableSha256) &&
    configDirectory === `${INPUT_ROOT}/docker-config`, 'MISSING_PREREQUISITE');
  try {
    check(hash(readProtected(executable, {uid: 0, privatePath: false, maxBytes: 128 * 1024 * 1024})) === executableSha256, 'MISSING_PREREQUISITE');
    inspectPath(configDirectory, {kind: 'directory'});
    const config = JSON.parse(readProtected(`${configDirectory}/config.json`).toString('utf8'));
    check(hash(config) === hash({}) || hash(config) === hash({auths: {}}), 'CONTEXT_REJECTED');
    const shown = readCommand(executable, ['--config', configDirectory, ...compat.dockerBuiltinArgs(['context', 'show'])], {remainingMs}).trim();
    check(shown === 'default', 'CONTEXT_REJECTED');
    const data = jsonRead(readCommand(executable, ['--config', configDirectory, ...compat.dockerBuiltinArgs(['context', 'inspect', 'default'])], {remainingMs}));
    check(Array.isArray(data) && data.length === 1 && data[0].Name === context &&
      data[0].Endpoints?.docker?.SkipTLSVerify !== true, 'CONTEXT_REJECTED');
    return { name: data[0].Name, endpoint: data[0].Endpoints?.docker?.Host };
  } catch (error) {
    if (error instanceof SafetyError) throw error;
    throw new SafetyError('READ_FAILED');
  }
}
async function readDockerCLI(d, remaining, {io, read = readProtected, execute = readCommand, get = localGet} = {}) {
  const profile = compat.forDocker(d);
  const resolve = () => compat.resolvePlugin(d, profile, {io, read: (file, binary) => read(file,
    binary ? {uid: 0, privatePath: false, maxBytes: 128 * 1024 * 1024} : {})});
  resolve();
  const metadata = jsonRead(execute(d.composeExecutable, ['docker-cli-plugin-metadata'], {remainingMs: remaining()}));
  const plugin = compat.composeMetadata(metadata, d, profile);
  resolve();
  const args = ['--config', d.configDirectory, '--context', 'default'];
  const version = jsonRead(execute(d.executable, [...args, ...compat.dockerBuiltinArgs(['version', '--format', '{{json .}}'])], {remainingMs: remaining()}));
  const info = await get(d.endpoint, compat.route(profile, '/info'), remaining(), profile);
  check(d.daemonId === undefined || info?.ID === d.daemonId, 'DAEMON_IDENTITY');
  resolve();
  const stdout = execute(d.composeExecutable, ['version', '--short'], {remainingMs: remaining()});
  const compose = profile.id === compat.RECOVERY ? compat.recoveryComposeVersionStdout(stdout) : stdout.trim();
  resolve();
  return {clientVersion: version?.Client?.Version, serverVersion: version?.Server?.Version,
    composeVersion: compose, plugin, daemon: {ID: info?.ID, OSType: info?.OSType, Architecture: info?.Architecture}};
}
function imageRoute(id, profile = baseline) { check(imageId(id), 'FIXTURE_IDENTITY'); return compat.route(profile, `/images/${id}/json?manifests=true`); }
function executeScenario() { throw new SafetyError('EXECUTION_DISABLED'); }
function mutate() { throw new SafetyError('EXECUTION_DISABLED'); }
function cleanup() { throw new SafetyError('CLEANUP_DISABLED'); }
module.exports = { requireNoOverrides, approvedEndpoint, requireRead, localGet, inspectDefaultContext, readDockerCLI,
  imageRoute, executeScenario, mutate, cleanup };
