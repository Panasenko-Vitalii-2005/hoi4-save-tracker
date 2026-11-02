'use strict';
const { spawnSync } = require('node:child_process');
const { check, SafetyError } = require('./safety.cjs');
const {canonicalPath} = require('./fixtures.cjs');

// Callers supply fixed argv arrays; this is never exposed as a shell/CLI API.
function readCommand(executable, args, {remainingMs = 10000, maxBytes = 1024 * 1024,
  cwd, input, executor = spawnSync} = {}) {
  check(executor !== spawnSync || process.platform === 'linux', 'HOST_REQUIRES_LINUX');
  check(typeof executable === 'string' && executable.startsWith('/usr/') && Array.isArray(args) &&
    args.every(a => typeof a === 'string' && !/[\0\r\n]/.test(a)) && remainingMs > 0, 'READ_NOT_ALLOWED');
  canonicalPath(executable, 'linux');
  try {
    const completion = executor(executable, args, {cwd, input, encoding: 'utf8', shell: false,
      env: {PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C'},
      timeout: Math.max(1, Math.floor(Math.min(10000, remainingMs))), maxBuffer: maxBytes,
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
    check(completion.error?.code !== 'ETIMEDOUT', 'COMMAND_TIMEOUT');
    check(completion.error?.code !== 'ENOBUFS', 'COMMAND_OUTPUT');
    check(!completion.error && !completion.signal && completion.status === 0, 'COMMAND_FAILED');
    check(typeof completion.stdout === 'string' && typeof completion.stderr === 'string', 'INSPECTION_INVALID');
    check(Buffer.byteLength(completion.stdout) <= maxBytes && Buffer.byteLength(completion.stderr) <= maxBytes, 'COMMAND_OUTPUT');
    check(completion.stderr.length === 0, 'COMMAND_FAILED');
    return completion.stdout;
  } catch (error) {
    if (error instanceof SafetyError) throw error;
    throw new SafetyError('COMMAND_FAILED');
  }
}
function jsonRead(text) {
  try { return JSON.parse(text); } catch { throw new SafetyError('INSPECTION_INVALID'); }
}
module.exports = {readCommand, jsonRead};
