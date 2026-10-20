/* Config-only compatibility test: Docker Compose parses synthetic files/stdin.
 * No daemon queries, container operations, image acquisition or credentials. */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { fixture } = require('./release-test-fixture.cjs');
const {
  composeArgs,
  sanitizedEnvironment,
} = require('./verify-release-plan.cjs');
test('Compose creator hash survives resolved stdin, dependency labels and literal secret-like dollar values', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const config = structuredClone(f.before);
  config.services.backend.environment.SYNTHETIC_LITERAL =
    '$${NOT_AN_OPERATOR_SECRET}-$${value}-$$$$';
  config.services.backend.depends_on = {
    migrate: { condition: 'service_completed_successfully', required: true },
  };
  fs.writeFileSync(
    f.manifest.compose.baselineFiles[0].path,
    JSON.stringify(config),
  );
  const run = (args, input) =>
    execFileSync('docker', args, {
      input,
      env: sanitizedEnvironment(),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30000,
      windowsHide: true,
    }).trim();
  const args = (tail) =>
    composeArgs(f.manifest, f.manifest.compose.baselineFiles, tail);
  {
    const rendered = run(args(['config', '--format', 'json']));
    const fromFiles = run(args(['config', '--hash', '*']));
    const fromInput = run(
      [
        'compose',
        '--project-directory',
        f.root,
        '--project-name',
        f.manifest.compose.project,
        '-f',
        '-',
        'config',
        '--no-env-resolution',
        '--hash',
        '*',
      ],
      rendered,
    );
    assert.equal(fromFiles, fromInput);
    assert.equal(fromFiles.split(/\r?\n/).length, 5);
  }
});
