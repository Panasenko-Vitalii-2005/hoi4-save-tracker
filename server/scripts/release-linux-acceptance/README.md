# Linux acceptance harness

> Current local compatibility implementation: read [COMPATIBILITY-PROFILES.md](COMPATIBILITY-PROFILES.md).
> Its exact profiles, schema-3 recovery policy, source-package/receipt schema 2,
> provenance boundaries and E4 BLOCKED status supersede historical examples below.
> No new source export or native approval has been produced. Do not run the old
> provisioning/probe commands using old fingerprints against changed source.


Current stage: **2B-2 reproducible artifact preparation**. Start with
[FIXTURE-PROVISIONING.md](FIXTURE-PROVISIONING.md) for the source package, explicit
file installation, candidate inspection, isolated image probes and operator approval.
`host-check` and `preflight` never provision anything; `run` stays disabled.

Stage 2B-1 host verification is documented in
[LINUX-PREFLIGHT.md](LINUX-PREFLIGHT.md): commands, schema-version-2
host approval, scratch-probe authorization, expected results and remaining limits.
Acceptance scenario execution, full five-service provisioning, fault injection
and cleanup stay disabled. Only the separate fixture CLI can prepare input files
and, with its own explicit approval, create/start three new image-probe containers.

The Stage 2A material below is preserved as a historical implementation record.
Its preflight schema/flags and pending-infrastructure list are superseded by the
current guide; schema-version-1 host approvals are rejected.

## Historical Stage 2A foundation

Baseline reviewed: `main` at `5884dd645a80f1c76ed652bff698296cc8253f6e`.
The authoritative scenario/threat model is
[`docs/release-phase-2b-linux-acceptance.md`](../../../docs/release-phase-2b-linux-acceptance.md).
That Stage 1 document is preserved, including its 25 scenario IDs. This directory
adds no dependencies and changes no production release implementation.

**Stage 2A foundation implemented; real Linux CLI acceptance remains pending.**

## Local commands (no Docker required)

Run from the repository root with Node 22:

```text
node server/scripts/release-linux-acceptance/main.cjs help
node server/scripts/release-linux-acceptance/main.cjs discover
node server/scripts/release-linux-acceptance/main.cjs discover --select P2B-20,P2B-25
node server/scripts/release-linux-acceptance/main.cjs self-test
node --test server/scripts/release-linux-acceptance/self.test.cjs
```

The `self-test` command runs only this directory's controlled tests in a bounded
child Node process. Its stdout is a sanitized JSON report; raw TAP diagnostics
are suppressed. Its environment omits inherited Docker/Node loader overrides.
Use the last command for assertion diagnostics (synthetic data
only). Tests never provision Docker resources or send real process signals.
Registry synchronization requires the preserved Stage 1 document to be present.

`run --select all` and `run --select P2B-01` return `EXECUTION_DISABLED` and exit 2
before preflight or provisioning. There is no enabling flag, native signal
backend, fault executor, cleanup executor, fence-clear or recovery command.
Missing commands and unknown/duplicate flags are errors. Stage 1's proposed
`--preflight-only`/`--run` syntax is replaced by explicit subcommands; old flags
are rejected, not treated as aliases.

## Read-only preflight (Linux only; not run on the VM in Stage 2A)

Example argument shape for a later locally approved disposable Linux host:

```sh
node server/scripts/release-linux-acceptance/main.cjs preflight \
  --host-approval /etc/hoi4-release-acceptance/host.json \
  --image-approval /home/tester/acceptance-inputs/images.json \
  --expect-host '<approved 64-hex identity fingerprint>' \
  --expect-fixtures '<approved 64-hex complete fixture fingerprint>' \
  --expect-daemon '<independently approved full daemon ID>' \
  --expect-endpoint unix:///var/run/docker.sock
```

Placeholders deliberately fail validation. Do not copy historical daemon/host
values as current authorization. Prepare and approve inputs outside this harness
through the Stage 1 trusted console/out-of-band process; it never creates an
approval from observed state. No SSH, remote Docker transport or discovery is
implemented. Do not run this against production or the retained rehearsal.

Preflight rejects Windows before opening approval files or Docker connections.
On Linux it checks Node 22, explicit approval hashes, machine/UID/architecture
and root device identity, protected files, executable hashes, exact socket
identity, default context, Engine 29.9.1/API 1.56, immutable fixture images and
all existing resource names/project labels, including stopped containers. Host,
socket and daemon identities are rechecked after observation. The 60-second
observation budget uses a monotonic clock; individual API reads are bounded by
4 seconds and 8 MiB. Protected text inputs are limited to 1 MiB; executable
hashing to 128 MiB. Oversized or ambiguous evidence blocks observation.

Only these native Docker interactions exist:

- Approved hashed Docker executable: `--config <fixed-private-dir> context inspect default`,
  with a minimal environment, captured output and a maximum 10-second timeout.
- Local Unix-socket HTTP GETs: `/version`, `/v1.56/info`, all containers,
  networks, volumes and the three approved immutable image IDs. There are no
  redirects, remote URLs, POST/DELETE requests or Docker provisioning commands.

Ambient Docker/Compose, application, Node loader, shell loader and proxy
overrides cause rejection. The private Docker config directory may contain only
`config.json`, with `{}` or `{"auths":{}}`; no credentials, context stores or
plugins. Compose is hashed but not executed by this preflight. Fixture paths
cannot contain symlinks, hardlinks, traversal or writable foreign ancestors.
Only the fixed root-owned `/var/run` -> `/run` socket alias is allowed.

### Approval schemas

Schemas are strict: extra/missing properties fail. Values below describe types;
they are not usable approvals. The host JSON has this shape:

```text
{
  schemaVersion: 1, disposable: true,
  identity: {
    platform: "linux", architecture: "x64", user: "tester", uid: positive integer,
    machineIdSha256: lowercase SHA256 of trimmed /etc/machine-id bytes,
    dmiProductUuid: lowercase UUID, rootDevice: decimal string of stat("/").dev
  },
  acceptanceRoot: "/home/tester/hoi4-release-acceptance",
  inputRoot: "/home/tester/acceptance-inputs",
  docker: {
    context: "default", endpoint: "unix:///var/run/docker.sock",
    socket: {path: "/run/docker.sock", dev: decimal string, ino: decimal string,
             uid: 0, gid: nonnegative integer, mode: permission bits as integer},
    executable: canonical absolute path below /usr/, executableSha256: SHA256,
    composeExecutable: canonical absolute path below /usr/, composeSha256: SHA256,
    nodeExecutable: canonical absolute path below /usr/, nodeSha256: SHA256,
    configDirectory: "/home/tester/acceptance-inputs/docker-config",
    engineVersion: "29.9.1"
  }
}
```

The host record and every ancestor must be root-owned and not group/world
writable (the final record may be 0644). Input/run/config directories are private
0700 and files 0600, owned by root or tester, with trusted nonwritable ancestors.
The configured Node executable must equal `process.execPath`. Socket owner is
root, its group is explicitly approved, and world access is forbidden.
Native DMI UUID observation must already be readable by tester; inaccessible
sysfs identity blocks preflight. This harness does not change permissions or
escalate privileges to make a check pass.

The image JSON has this shape:

```text
{
  schemaVersion: 1, sourceRevision: full 40-hex reviewed fixture source commit,
  artifactFiles: [{path: canonical file below /home/tester/acceptance-inputs/fixtures/,
                   sha256: SHA256}],
  images: {
    baseline:  {id: "sha256:<64 lowercase hex>", configSha256: SHA256,
                os: "linux", architecture: "amd64"},
    candidate: {id: "sha256:<64 lowercase hex>", configSha256: SHA256,
                os: "linux", architecture: "amd64"},
    edge:      {id: "sha256:<64 lowercase hex>", configSha256: SHA256,
                os: "linux", architecture: "amd64"}
  }
}
```

Approve 1-20 unique fixture artifacts. Baseline and candidate image IDs must be
distinct, with identical full Config hashes. `configSha256` hashes the complete
Engine image `Config` object, not a selected subset. File/binary hashes use raw
bytes. Object fingerprints use SHA256 of compact JSON with recursively sorted
object keys and preserved array order, as implemented by `safety.cjs:hash`.
`--expect-host` hashes `host.identity`; `--expect-fixtures` hashes the entire image
approval. Approved root-owned host data binds executable/socket policy; the host
fingerprint itself does not hash that whole file. This assumes trusted operator
and root, and is not protection against malicious administrators or forged
image-build provenance.

## Results and safety boundaries

Stdout contains one schema-versioned JSON object; stderr contains a fixed-text
human summary. Only allowlisted reason codes/messages, scenario metadata,
validated counts and provenance fingerprints can enter the public report.
No raw Docker output, argv, paths, stack traces, tokens or config values are
copied. Optional redirection is the operator's responsibility; use private files.
The harness creates no run directories, journals or report files in this stage.

Statuses are `PASS`, `FAIL`, `BLOCKED`, `NOT EXECUTED`. Evidence kinds are
`SIMULATED`, `MOCKED`, `LOCAL_OBSERVATION`, `REAL_DOCKER`, `REAL_OPERATOR_CLI`, `NONE`.
Controlled self-tests are `MOCKED`; native read-only preflight is
`LOCAL_OBSERVATION`. Pure inventory comparison is `SIMULATED`. Every scenario
remains `NOT EXECUTED` / `NOT VERIFIED`, even if a caller claims real evidence.
Stage 1's 22 partial/3 unexecuted historical evidence entries are retained as a
separate field. No report can mark Phase 2B complete.

Exit 0 means completed help/discovery or PASS scoped only to self-tests/preflight;
exit 1 means completed self-test assertion failure; exit 2 means blocked,
incomplete, disabled execution or bad arguments. A self-test timeout, signal,
partial/missing TAP footer/plan, skipped/cancelled/TODO tests cannot become PASS.
Controller interruption records incomplete status without forwarding signals,
cleanup or fence removal. The synchronous self-test child is bounded by 60 s;
interruption cannot create acceptance authority.

The ownership registry issues opaque in-memory handles from a model launcher's
nonce/child identity. Boot ID, start ticks, PID/PPID, UID, executable hash,
session/group and cgroup are compared before every mock signal. A mock
process-bound pidfd capability is mandatory; no numeric PID fallback exists.
Injected MOCKED/SIMULATED backends are trusted test models, not a kernel security
boundary. Native launch/signaling is unavailable; group signaling is always
denied. Group validation requires an owned live leader and exact owned members.

Resource intents use opaque random namespaces and exact role/name allowlists;
project labels/prefixes alone never confer ownership. Existing names and labels
cause collision rejection, not adoption. Cleanup requires explicit opt-in and
settled state, then still refuses all resources because Stage 2A has no creation
receipt authority. Unresolved/malformed state preserves receipts and fences.
There is no global prune, `compose down`, external resource action or retry path.

## Stage 1 architecture mapping and Stage 2B prerequisites

| File | Implemented foundation | Deliberately pending |
|---|---|---|
| `main.cjs` | Strict subcommands, selection, disabled run, bounded self-tests | Detached campaign orchestration and action approvals |
| `preflight.cjs` | Read-only identity/image/path/context/collision checks | Full execution readiness gates below |
| `fixtures.cjs` | Protected reads, opaque namespaces, deny-only resource gate | Atomic private fixture creation, durable resource ledger and provisioning |
| `ownership.cjs` | Model ownership/ready/pidfd/group checks | Native child lineage, cgroup/proc/FD/flock observation |
| `docker-gate.cjs` | Fixed local read allowlist; all mutations disabled | Reviewed per-scenario argv shim, no-forward faults, inherited FDs |
| `observe.cjs` | Global inventory comparison; incomplete-session/fence guards | Independent inspect/events/routes/canaries and durable observations |
| `scenarios.cjs` | All 25 stable IDs, historical evidence and strict selection | Variants, phase barriers and executable bodies |
| `report.cjs` | Sanitized JSON/terminal projection, scoped counts/evidence | Private fsynced JSONL/atomic artifacts and independently verified case merging |
| `self.test.cjs` | Controlled positive/negative gate and CLI tests | Confined native Linux file/process tests and real acceptance |
| `safety.cjs` | Shared fixed reason codes, strict schema and hashing | Support module added to keep boundary policy consistent |

`owned-process.py` and the optional Bash wrapper are deferred: a native helper
would expose process execution/signaling that this stage deliberately disables.
No native pidfd claim is made from the fake backend. The read-only adapter is
intentionally smaller than the future fault shim. Default help/discovery exit 0
is a command-level completion, never the Stage 1 acceptance-suite exit 0.

A preflight PASS is **foundation observation only**, not permission to execute.
Its `pending` list is always nonempty and `executionEnabled` always false.
Before Stage 2B, implement/review and validate on the approved disposable Linux VM:

1. Full host/DMI/VM mapping, Ubuntu/kernel and dedicated disk/filesystem topology,
   SSH identity out of band, approved budgets for memory/disk/inodes/processes.
   Confirm nonroot DMI/proc access without weakening host security.
2. Docker CLI/Engine cross-checks, actual Compose 5.6.0 version and manifest/creator
   identities, complete rendered synthetic model and mount/secret/resource policy.
3. Atomic namespace allocation/mutex, host routes and complete IPAM/IPv6 inventory,
   disjoint subnet reservation and rechecks at every action boundary.
4. Native peer-authenticated pidfd helper, ready barriers, wait/reaping/group
   accounting, inherited original lock FDs/OFD semantics and independent flock
   probes; there is no start-time-only kill fallback.
5. Durable intent/resource/process ledgers, fsync/reopen, bounded independent
   global events/snapshots and canaries, partial-artifact/controller-loss handling.
6. Separately authorized fixture provisioning and scoped faults/actions, positive
   healthy checkpoints, all required scenario variants and preservation behavior.
   Missing-image deletion and VM power actions remain manual under Stage 1.

No Linux VM or production access, Docker mutations, fault injection, cleanup or
real release acceptance is part of this stage. All 25 scenarios remain pending.

## Recorded Stage 2A validation (Windows, 2026-10-22)

```text
node --test server/scripts/release-linux-acceptance/self.test.cjs
node server/scripts/release-linux-acceptance/main.cjs self-test
node --test server/scripts/verify-release-plan.test.cjs server/scripts/release-hardening.test.cjs server/scripts/release-image-identity.test.cjs server/scripts/release-compose-identity.test.cjs
git diff --check
```

- Controlled harness suite: 119 passed, 0 failed/skipped/cancelled/TODO.
- Existing release regressions: 116 passed, 0 failed/skipped/cancelled/TODO.
  Compose coverage ran only `config` against synthetic files/stdin, without
  daemon access. The sandbox initially denied the existing hardlink fixture
  (`EPERM`, 115/116); the same unchanged tests passed with permitted local file
  access. No test assertion or security check was disabled.
- Native Windows preflight: exit 2, `BLOCKED / HOST_REQUIRES_LINUX`, before I/O.
  Discovery: exit 0 with 25 entries; attempted run: exit 2,
  `NOT EXECUTED / EXECUTION_DISABLED`; both have 0 verified scenarios.
- All new CJS files pass `node --check`. Tracked `git diff --check` is clean;
  new untracked files also receive separate whitespace/diff checks.
- No VM/production connection or Docker daemon mutation was performed. Native
  Linux preflight/process/filesystem checks and all real scenarios are pending.
