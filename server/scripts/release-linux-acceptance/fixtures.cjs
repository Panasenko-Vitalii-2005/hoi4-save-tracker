'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { check, SafetyError, sha } = require('./safety.cjs');

const ACCEPTANCE_ROOT = '/home/tester/hoi4-release-acceptance';
const INPUT_ROOT = '/home/tester/acceptance-inputs';
const namespaces = new WeakMap();
const safeRoles = Object.freeze({
  container: ['backend', 'frontend', 'edge', 'postgres', 'migrate'],
  network: ['application', 'database', 'proxy_link'],
  volume: ['history', 'db', 'caddy-config'],
});
function canonicalPath(file, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  check(typeof file === 'string' && file.length < 4096 && !/[\0\r\n]/.test(file) &&
    p.isAbsolute(file) && p.resolve(file) === file, 'UNSAFE_PATH');
  check(platform === 'win32' ? /^[A-Za-z]:\\/.test(file) && !file.slice(2).includes(':') : !file.includes('\\'), 'UNSAFE_PATH');
  return p;
}
function confined(file, root, platform = process.platform) {
  const p = canonicalPath(file, platform);
  canonicalPath(root, platform);
  const relative = p.relative(root, file);
  check(relative !== '' && !p.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${p.sep}`), 'UNSAFE_PATH');
  return file;
}
function inspectPath(file, { io = fs, platform = process.platform, uid = process.getuid?.(),
  kind = 'file', privatePath = true } = {}) {
  const p = canonicalPath(file, platform);
  const components = [];
  let current = p.parse(file).root;
  components.push(current);
  for (const part of p.relative(current, file).split(p.sep).filter(Boolean)) {
    current = p.join(current, part); components.push(current);
  }
  let result;
  for (const [index, component] of components.entries()) {
    const info = io.lstatSync(component);
    const last = index === components.length - 1;
    check(!info.isSymbolicLink() && io.realpathSync(component) === component, 'UNSAFE_PATH');
    check(last && kind === 'file' ? info.isFile() && info.nlink === 1 : info.isDirectory(), 'UNSAFE_PATH');
    if (platform !== 'win32') {
      check([0, uid].includes(info.uid) && (info.mode & 0o022) === 0, 'UNSAFE_PATH');
      if (last && privatePath) check((info.mode & 0o077) === 0, 'UNSAFE_PATH');
    }
    result = info;
  }
  return result;
}
function readProtected(file, { io = fs, maxBytes = 1024 * 1024, ...options } = {}) {
  try {
    const before = inspectPath(file, { io, ...options, kind: 'file' });
    check(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 128 * 1024 * 1024 && before.size <= maxBytes, 'UNSAFE_PATH');
    const fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const opened = io.fstatSync(fd);
      check(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size, 'FILE_CHANGED');
      const bytes = io.readFileSync(fd);
      const after = inspectPath(file, { io, ...options, kind: 'file' });
      const final = io.fstatSync(fd);
      check(bytes.length === before.size && after.dev === opened.dev && after.ino === opened.ino &&
        final.size === opened.size && final.mtimeMs === opened.mtimeMs && final.ctimeMs === opened.ctimeMs,
      'FILE_CHANGED');
      return bytes;
    } finally { io.closeSync(fd); }
  } catch (error) {
    if (error instanceof SafetyError) throw error;
    throw new SafetyError('UNSAFE_PATH');
  }
}
function makeNamespace(root = ACCEPTANCE_ROOT) {
  check(root === ACCEPTANCE_ROOT, 'UNSAFE_PATH');
  const runId = crypto.randomBytes(16).toString('hex');
  const project = `hoi4-p2b-${runId}`;
  const names = Object.fromEntries(Object.entries(safeRoles).map(([kind, roles]) => [kind,
    roles.map(role => `${project}_${role}`),
  ]));
  const handle = Object.freeze({});
  namespaces.set(handle, Object.freeze({ runId, project, root: `${root}/${runId}`, names }));
  return handle;
}
function describeNamespace(handle) {
  check(namespaces.has(handle), 'RESOURCE_UNOWNED');
  return structuredClone(namespaces.get(handle));
}
function validateInventory(inventory) {
  check(Array.isArray(inventory) && inventory.length <= 4096, 'INVENTORY_INVALID');
  const keys = new Set();
  for (const resource of inventory) {
    check(resource && Object.hasOwn(safeRoles, resource.kind) && typeof resource.id === 'string' &&
      !/[\0\r\n]/.test(resource.id) &&
      (resource.kind === 'volume' ? /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}$/.test(resource.id) : sha(resource.id)) &&
      Array.isArray(resource.names) && resource.names.length > 0 && resource.names.every(n =>
        typeof n === 'string' && n.length > 0 && !/[\0\r\n]/.test(n)) &&
      typeof resource.project === 'string' && !/[\0\r\n]/.test(resource.project), 'INVENTORY_INVALID');
    const key = `${resource.kind}:${resource.id}`;
    check(!keys.has(key), 'INVENTORY_INVALID'); keys.add(key);
  }
}
function requireUnused(handle, inventory) {
  const namespace = describeNamespace(handle);
  validateInventory(inventory);
  for (const resource of inventory) check(resource.project !== namespace.project &&
    resource.names.every(name => !name.startsWith(namespace.project)), 'PROJECT_COLLISION');
  return namespace;
}
// Stage 2A can validate intents, but cannot admit resources as newly created:
// no creation executor/receipt authority exists yet. Prefix/label claims are not ownership.
function resourceGate(handle, initialInventory) {
  const namespace = requireUnused(handle, initialInventory);
  return Object.freeze({
    validateCreationIntent(kind, name) {
      check(Object.hasOwn(safeRoles, kind) && namespace.names[kind].includes(name), 'RESOURCE_UNOWNED');
      return Object.freeze({ kind, name, project: namespace.project, executionEnabled: false });
    },
    cleanup(intent, state) {
      check(intent?.allowDestructiveCleanup === true, 'CLEANUP_APPROVAL');
      check(state && state.fencePresent === false && state.receiptResolved === true &&
        state.descendantsSettled === true && state.daemonSettled === true, 'UNRESOLVED_STATE');
      // Even an exact-looking name/ID cannot be adopted from an external claim.
      check(false, 'RESOURCE_UNOWNED');
    },
    deleteFence() { throw new SafetyError('UNRESOLVED_STATE'); },
  });
}
module.exports = { ACCEPTANCE_ROOT, INPUT_ROOT, canonicalPath, confined, inspectPath, readProtected,
  makeNamespace, describeNamespace, validateInventory, requireUnused, resourceGate };
