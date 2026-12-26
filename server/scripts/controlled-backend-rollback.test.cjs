'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {backendRollbackArgs} = require('./release-docker-process.cjs');

const id = 'b'.repeat(64);
const policy = {
  action: 'create', project: 'example-alpha', projectDirectory: '/fixture', envFile: '/fixture/env',
  files: ['/fixture/docker-compose.yml', '/fixture/private.yml', '/fixture/release.yml',
    '/fixture/images.yml', '/fixture/proxy.yml'],
};
const args = [
  'compose', '--project-directory', '/fixture', '--project-name', 'example-alpha',
  '--env-file', '/fixture/env', ...policy.files.flatMap((file) => ['-f', file]),
  'up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', 'backend',
];
test('controlled supervisor accepts only an exact backend-only no-start creation', () => {
  assert.equal(backendRollbackArgs({args, backendRollback: policy}), true);
  for (const changed of [
    [...args.slice(0, -1), 'frontend'],
    args.filter((arg) => arg !== '--no-start'),
    args.filter((arg) => arg !== '--no-deps'),
    args.map((arg) => arg === 'never' ? 'always' : arg),
    args.map((arg) => arg === '/fixture/images.yml' ? '/foreign/images.yml' : arg),
    [...args, 'migrate'],
  ]) assert.equal(backendRollbackArgs({args: changed, backendRollback: policy}), false);
  assert.equal(backendRollbackArgs({args, backendRollback: policy, compatibilityProfile: 'anything'}), false);
});
test('stop and start are bound to a full observed container ID', () => {
  for (const [action, command] of [
    ['stop', ['container', 'stop', '--time', '75', id]],
    ['start', ['container', 'start', id]],
  ]) {
    assert.equal(backendRollbackArgs({args: command, backendRollback: {action, containerId: id}}), true);
    assert.equal(backendRollbackArgs({args: command, backendRollback: {action, containerId: id.slice(0, 12)}}), false);
    assert.equal(backendRollbackArgs({args: [...command.slice(0,-1), 'a'.repeat(64)],
      backendRollback: {action, containerId: id}}), false);
  }
});
