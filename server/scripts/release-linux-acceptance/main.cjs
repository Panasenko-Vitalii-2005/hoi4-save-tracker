#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check } = require('./safety.cjs');
const { selectScenarios } = require('./scenarios.cjs');
const { runPreflight, runHostCheck } = require('./preflight.cjs');
const { result, failure, humanSummary, selfTestResult } = require('./report.cjs');

const USAGE = 'Commands: help | discover [--select all|P2B-01,...] | self-test | host-check --host-approval PATH --expect-host SHA256 --expect-policy SHA256 [--approve-scratch-probes SHA256] | preflight --host-approval PATH --image-approval PATH --expect-host SHA256 --expect-policy SHA256 --expect-fixtures SHA256 --expect-daemon ID --expect-endpoint unix:///var/run/docker.sock | run --select all|P2B-01,... (disabled)';
function parse(argv) {
  check(Array.isArray(argv) && argv.every(v => typeof v === 'string' && !/[\0\r\n]/.test(v)) && argv.length > 0, 'USAGE');
  const [command, ...args] = argv;
  check(['help', 'discover', 'self-test', 'host-check', 'preflight', 'run'].includes(command), 'USAGE');
  const options = {};
  const names = command === 'preflight' ? ['host-approval', 'image-approval', 'expect-host', 'expect-policy', 'expect-fixtures', 'expect-daemon', 'expect-endpoint'] :
    command === 'host-check' ? ['host-approval', 'expect-host', 'expect-policy', 'approve-scratch-probes'] :
    ['discover', 'run'].includes(command) ? ['select'] : [];
  check(args.length % 2 === 0, 'USAGE');
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, '');
    check(args[i] === `--${key}` && names.includes(key) && !Object.hasOwn(options, key) && args[i + 1] && !args[i + 1].startsWith('--'), 'USAGE');
    options[key] = args[i + 1];
  }
  if (command === 'preflight') check(names.every(n => Object.hasOwn(options, n)), 'USAGE');
  if (command === 'host-check') check(names.slice(0, 3).every(n => Object.hasOwn(options, n)), 'USAGE');
  if (command === 'run') check(Object.hasOwn(options, 'select'), 'USAGE');
  const selected = ['discover', 'run'].includes(command) ? selectScenarios(options.select || 'all') : [];
  return {command, options, selected};
}
async function main(argv) {
  try {
    const {command, options, selected} = parse(argv);
    if (command === 'help') return {report: result({scope: 'CLI', status: 'NOT EXECUTED', code: 'DISCOVERY_ONLY'}), help: USAGE};
    if (command === 'discover') return {report: result({scope: 'DISCOVERY', status: 'NOT EXECUTED', code: 'DISCOVERY_ONLY', selected})};
    if (command === 'run') return {report: result({scope: 'SCENARIO', status: 'NOT EXECUTED', code: 'EXECUTION_DISABLED', selected})};
    if (command === 'self-test') {
      const childEnv = {LANG: 'C'};
      for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
        if (process.env[key]) childEnv[key] = process.env[key];
      }
      const completion = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(__dirname, 'self.test.cjs'), path.join(__dirname, 'attestation.test.cjs'), path.join(__dirname,'fixture-provision.test.cjs'), path.join(__dirname,'compatibility.test.cjs')], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
        env: childEnv,
      });
      return {report: selfTestResult(completion)};
    }
    const request = Object.fromEntries(Object.entries(options).map(([key, value]) => [
      key.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), value,
    ]));
    if (command === 'host-check') return {report: result(await runHostCheck({...request, approveScratchProbes: request.approveScratchProbes}))};
    const observed = await runPreflight(request);
    return {report: {...result(observed), checked: [...observed.checked], pending: [...observed.pending]}};
  } catch (error) { return {report: failure(error, argv?.[0] === 'host-check' ? 'LINUX_HOST' : argv?.[0] === 'preflight' ? 'PREFLIGHT' : 'CLI')}; }
}
function exitCode(report) {
  if (report.scope === 'DISCOVERY' || (report.scope === 'CLI' && report.code === 'DISCOVERY_ONLY')) return 0;
  return report.status === 'PASS' ? 0 : report.status === 'FAIL' ? 1 : 2;
}
if (require.main === module) {
  // Controller interruption does not signal descendants, clean resources, or
  // clear product fences. Scenario execution is absent through Stage 2B-1.
  let interrupted = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { interrupted = true; });
  main(process.argv.slice(2)).then(({report, help}) => {
    const final = interrupted ? result({scope: 'CLI', status: 'BLOCKED', code: 'INCOMPLETE'}) : report;
    process.stdout.write(JSON.stringify(final) + '\n');
    process.stderr.write(help ? USAGE + '\n' : humanSummary(final));
    process.exitCode = exitCode(final);
  }).catch(() => {
    const report = failure(null); process.stdout.write(JSON.stringify(report) + '\n'); process.exitCode = 2;
  });
}
module.exports = { parse, main, exitCode, USAGE };
