# Stage 2B-1: native Linux and read-only Docker attestation

> Current local compatibility implementation: read [COMPATIBILITY-PROFILES.md](COMPATIBILITY-PROFILES.md).
> Its exact profiles, schema-3 recovery policy, source-package/receipt schema 2,
> provenance boundaries and E4 BLOCKED status supersede historical examples below.
> No new source export or native approval has been produced. Do not run the old
> provisioning/probe commands using old fingerprints against changed source.


Stage 2B-2 update: follow [FIXTURE-PROVISIONING.md](FIXTURE-PROVISIONING.md) before
Docker preflight. Approved artifacts now also require a verified source package
and live, completed image-compatibility evidence. The operator reported a real
Linux host-check PASS in the Stage 2B-2 request; the Windows implementation agent
has not independently connected to that VM. The historical implementation record
below is preserved; it is not a statement that Docker preflight has completed.

Source baseline: `main / 5884dd645a80f1c76ed652bff698296cc8253f6e`.
[Stage 1](../../../docs/release-phase-2b-linux-acceptance.md) remains unchanged.
No connection to the VM or production was made during implementation. The
historical hostname `hoi4-release-test`, daemon ID and installed versions are
targets to reverify, not proof or automatic authorization.

## Independent stages

| Command/result | Evidence | Authority granted |
|---|---|---|
| `self-test` PASS | MOCKED | Controlled tests only |
| `host-check` without scratch approval | REAL_LINUX_READ_ONLY; capabilities NOT EXECUTED | Passive properties only; overall BLOCKED |
| `host-check` with explicit scratch approval, all capabilities supported | REAL_LINUX_READ_ONLY | Infrastructure capability observation only |
| `preflight` PASS | REAL_DOCKER_READ_ONLY, separate host evidence REAL_LINUX_READ_ONLY | Read-only infrastructure snapshot only |
| `run --select ...` | NONE | Always disabled, exit 2 |

Each invocation starts independently: an earlier PASS is neither imported nor
converted into an authorization token. The report's `authorization` separates
self-tests, Linux capabilities, Docker preflight, fixture execution and scenario
completion. Fixture execution is always DISABLED. All 25 scenarios remain NOT
EXECUTED / NOT VERIFIED. Mock infrastructure results project to NOT EXECUTED /
MODEL_ONLY, never a real infrastructure PASS; injected observers cannot label
themselves as native. REAL_OPERATOR_CLI evidence is reserved for future stages.

## Approval and local prerequisites

An operator must prepare inputs through the trusted VM console/out-of-band
channel. This harness never creates its own approval from whatever it observes.
Use a trusted minimal launcher environment: a process cannot undo a Node/native
loader hook that already ran before its entry point. Docker/Compose/application,
Node/shell loader and proxy overrides are rejected; subprocess environments are
minimal. No prerequisites or packages are installed automatically.

Existing Stage 2A paths remain fixed:

- Root-owned `/etc/hoi4-release-acceptance/host.json`, readable 0644 with exclusively
  root-owned nonwritable ancestors. Host schema is now **2**; no legacy fallback.
- Private `/home/tester/acceptance-inputs/images.json`, image schema **1**, unchanged.
- Repository `/home/tester/save-tracker`, canonical, trusted ownership/parents.
- Private 0700 directories `/home/tester/acceptance-inputs`,
  `/home/tester/hoi4-release-acceptance`, `/home/tester/hoi4-release-evidence`,
  `/home/tester/hoi4-release-scratch`. Root or tester ownership is accepted, except
  functional scratch probes require the scratch root to belong to tester.

Private files stay 0600, without symlinks/hardlinks. Repository/config/helper and
executable ancestors cannot be group/world writable. Canonical executable paths
must be beneath `/usr/`; resolve any distribution symlinks before approving
paths. No automatic chmod, mount, security-policy change or directory cleanup.
Any existing entry in the acceptance fixture root blocks a fresh check with
HOST_STATE_PRESENT; retained locks, receipts and fences are preserved for review.
Existing scratch probe directories and evidence are retained and never adopted.

The host record retains Stage 2A `identity`, `acceptanceRoot`, `inputRoot`, `docker`
objects and `disposable: true`. Change `schemaVersion` to 2 and add this strict
`linux` object (type notation, not a usable approval):

```text
linux: {
  repository: "/home/tester/save-tracker",
  evidenceRoot: "/home/tester/hoi4-release-evidence",
  scratchRoot: "/home/tester/hoi4-release-scratch",
  os: {id: "ubuntu", versionId: "<actual /usr/lib/os-release VERSION_ID, e.g. 26.04>",
       kernelRelease: "<exact independently reviewed uname release>"},
  mounts: [{point: "<canonical mountpoint>", id: "<mountinfo ID as decimal string>",
            device: "<mountinfo major:minor>", root: "/", fsType: "ext4|xfs|btrfs",
            sourceSha256: "<SHA256 of decoded mountinfo source bytes>",
            statDevice: "<Node stat(mountpoint).dev as decimal string>"}],
  tools: {
    python: {path: "<canonical /usr/... python3 executable>", sha256: "<raw bytes SHA256>"},
    ip: {path: "<canonical /usr/... ip executable>", sha256: "<raw bytes SHA256>"},
    flock: {path: "<canonical /usr/... flock executable>", sha256: "<raw bytes SHA256>"},
    helperSha256: "<raw bytes SHA256 of capabilities.py in this reviewed source>"
  },
  networkPool: "<canonical, reviewed RFC1918 IPv4 pool CIDR>",
  proposedSubnets: ["<application /24../28>", "<database /24../28>", "<proxy /24../28>"],
  disposableAttestation: {asserted: true, recordSha256: "<digest of independently supplied operator attestation>"}
}
```

Approve every effective mount of the five working roots. Live mount ID,
major/minor, source hash, filesystem type, root and `stat.dev` must match; working
mounts must be writable local ext4/xfs/btrfs. Unexpected nested/stacked mounts,
bind roots and network/overlay filesystems block. The complete mountinfo snapshot
is fingerprinted and rechecked. This verifies live filesystem identity and
boundaries, not dedicated physical-disk ownership or Hyper-V identity.

`--expect-host` hashes `host.identity`; **`--expect-policy` hashes the complete
schema-2 host object**, including tools, mounts, subnet plan and operator
assertion. `--expect-fixtures` hashes the complete unchanged image approval.
Object digests use compact recursively key-sorted JSON, preserving array order,
from `safety.cjs:hash`; raw file/source digests use bytes. Do not substitute
pretty-printed JSON byte hashes. Approval digests must come from the reviewed
out-of-band inputs, not automatically from a potentially wrong live target.

Host identity still compares actual user/UID, Linux/x64, machine-ID hash,
root-device number and DMI UUID. If DMI is unreadable/absent, the actual value is
`null`; the reviewed identity must explicitly approve `dmiProductUuid: null`.
An available UUID cannot silently fall back to null. The report labels DMI
OBSERVED or UNAVAILABLE. **Disposable status is always OPERATOR_ATTESTATION**;
neither a UUID nor a matching hostname independently proves disposability.
No historical IP, copied marker, SSH session or privilege escalation is used.

## Later Ubuntu validation commands (operator only)

These commands were **not run on Linux** during implementation. First prepare
the reviewed files/private roots above and copy the exact reviewed harness
sources through the approved operator procedure. Use the actual approved Node
path; examples assume `/usr/bin/node`, which must equal `process.execPath`.

```bash
cd -- /home/tester/save-tracker
P2B_HOST_HASH='<approved 64 lowercase hex identity digest>'
P2B_POLICY_HASH='<approved 64 lowercase hex complete host-policy digest>'
P2B_FIXTURE_HASH='<approved 64 lowercase hex image-approval digest>'
P2B_DAEMON_ID='<independently confirmed current full daemon ID>'
P2B_HOST_ARGS=(--host-approval /etc/hoi4-release-acceptance/host.json \
  --expect-host "$P2B_HOST_HASH" --expect-policy "$P2B_POLICY_HASH")

/usr/bin/node server/scripts/release-linux-acceptance/main.cjs self-test

# Passive only: expected exit 2 / CAPABILITY_PENDING; creates no scratch files.
/usr/bin/node server/scripts/release-linux-acceptance/main.cjs host-check "${P2B_HOST_ARGS[@]}"

# Explicitly authorize only fresh local scratch files and bounded own children.
/usr/bin/node server/scripts/release-linux-acceptance/main.cjs host-check \
  "${P2B_HOST_ARGS[@]}" --approve-scratch-probes "$P2B_POLICY_HASH"

# Independent read-only Docker check; it does not run scratch capability probes.
/usr/bin/node server/scripts/release-linux-acceptance/main.cjs preflight \
  "${P2B_HOST_ARGS[@]}" --image-approval /home/tester/acceptance-inputs/images.json \
  --expect-fixtures "$P2B_FIXTURE_HASH" --expect-daemon "$P2B_DAEMON_ID" \
  --expect-endpoint unix:///var/run/docker.sock

# Expected refusal even after all preceding checks pass.
/usr/bin/node server/scripts/release-linux-acceptance/main.cjs run --select all
```

The historical daemon ID `a925cc02-3bbc-46e1-937e-77de46c180a2` is not embedded as
authorization. The operator must confirm its current full value. Do not use the
production VPS or retained rehearsal project/root as a target or fixture.

## Native behavior and expected evidence

The native host observer checks actual Ubuntu release/kernel, execution user,
repository/cwd, protected roots, mountinfo, self `/proc/stat`, boot ID and own
FD/fdinfo visibility. It rehashes approved tools/Node/helper. Missing prerequisites
or inaccessible identity/proc data produce BLOCKED, not an inferred capability.

The opt-in Python standard-library helper independently reopens and validates
the root-owned approval/fingerprint. It creates one exclusive 0700
`p2b-probe-*` directory beneath the approved scratch root, with a new 0600 lock
and private bounded output files. It checks nonblocking util-linux `flock`,
same-OFD inheritance vs independent contention, a fresh child session/group,
start ticks and own/owned-parent FD visibility, then reopens the same original probe inode
after its owners finish. Child calls have 2-second limits and 16-KiB output-file
limits; the Node wrapper bounds the helper to at most 10 seconds. Timeout may
terminate only a freshly launched own probe child. It never accepts a PID/PGID,
signals a release process, opens product locks or removes anything.

pidfd support means **open a pidfd for self and close it**. It is not proof of
`pidfd_send_signal` permission, authenticated target ownership or safe signaling.
Missing/restricted pidfd or incomplete flock semantics yield BLOCKED capability
checks. This helper is not the future `owned-process.py` signal authority.

Docker commands use fixed argument arrays and minimal environments: private
`context show/inspect`, explicit-context `version/info --format`, and the approved
Compose binary's `version --short`. CLI and Engine daemon IDs/OS/architecture
must agree before and after. Engine/client 29.9.1, Compose 5.6.0 and compatible
API 1.56 are required; changes need review. Local Engine HTTP permits fixed GET
routes only, including all resources and approved immutable images. Docker reads
are capped at 4 seconds/8 MiB; subprocess reads at 10 seconds/1 MiB within a
60-second monotonic observation budget checked before/after each observer call.
Synchronous filesystem reads cannot interrupt a blocked kernel I/O operation;
this is not a hard wall-clock guarantee against host storage failure.
Output, warnings, malformed data, remote
endpoints and unexpected socket identity cause sanitized BLOCKED results.
The direct Compose binary invocation follows its
[v5.6.0 standalone entry point](https://github.com/docker/compose/blob/v5.6.0/cmd/main.go).
Source inspection does not replace the pending native invocation test.

`ip -j -4/-6 route show table all` and all Docker network IPAM data are inspected.
Specific routes, host-address routes and allocated subnets may not overlap the
three approved private subnets. Default catch-all routes are not treated as
allocated conflicts. Missing IPv6 inventory or unsupported network drivers block.
Containers (including stopped), networks and volumes are checked for generated
project labels/names twice; input/host/socket identities and network/route
fingerprints are rechecked. Enumeration order alone does not count as drift.

**Reservation remains NOT RESERVED.** Read-only snapshots cannot close the race
between inspection and later allocation. Before any future mutation, implement
an allocation mutex/atomic private ledger, reserve names/subnets, recheck host
routes and all resource identities at action boundaries, then verify actual
created IDs/memberships. A preflight PASS never grants creation/cleanup authority.

Reports use schema 2 / stage 2B-1. Stdout is sanitized JSON; stderr is a fixed
summary. Host properties/canonical roots, policy/mount/proc hashes, operator
assertion provenance, capability states, exact approved Docker endpoint/daemon
ID/versions, proposed project/subnets and inventory hashes are allowlisted.
Raw inspect/config, loader environment, errors/stacks and credentials are not
copied. Exit 0 is scoped command PASS, 1 is completed self-test assertion failure,
2 is BLOCKED/incomplete/disabled. Truncated or interrupted probes never pass.

Successful capability checks require every capability SUPPORTED and
`authorization.linuxCapabilities: PASS`. A separate Docker PASS requires
`authorization.dockerPreflight: PASS`, namespace `NOT RESERVED`, and unchanged
before/after snapshots. It leaves capabilities NOT EXECUTED in that invocation.
Every result retains `executionEnabled: false`, `phase2bComplete: false`, fixture
execution DISABLED and 0 VERIFIED scenarios.

## Still unverified / outside this stage

- All native observer/helper behavior remains pending on the isolated VM;
  deterministic Windows mocks and Python syntax checks are not Linux evidence.
- Real Docker/Compose descendant FD retention, OFD lifetime after parent loss,
  actual supervised release CLI execution, daemon-side quiescence and signaling
  ownership remain unverified. PID absence never proves Docker completion.
- Physical dedicated-disk/VM disposability, SSH identity and full capacity budgets
  need independent operator review; current mount attestation does not prove them.
- Atomic reservations, durable process/resource/event ledgers, rendered fixture
  policies, creator-manifest equivalence, provisioning and all 25 scenario bodies
  remain disabled/unimplemented. No activation, rollback, acquisition, Docker
  resource mutation, fault injection, cleanup or fence reconciliation is added.

## Windows validation record and changed files

Run from `D:\custom-projects\save-tracker`:

```text
node --test server/scripts/release-linux-acceptance/self.test.cjs server/scripts/release-linux-acceptance/attestation.test.cjs
node server/scripts/release-linux-acceptance/main.cjs self-test
node --test server/scripts/verify-release-plan.test.cjs server/scripts/release-hardening.test.cjs server/scripts/release-image-identity.test.cjs server/scripts/release-compose-identity.test.cjs
git diff --check
```

Recorded on 2026-10-22: **181/181 harness tests**, **116/116 release regressions**,
no failures/skips/cancellations/TODO. The regression run used permitted local
file access for its existing hardlink fixture, with TEMP/TMP inside this checkout.
Compose ran config-only synthetic tests, without daemon access. CJS syntax and
Python helper/fixed-child AST syntax pass; Python code was parsed, not executed.
CLI self-test reports MOCKED PASS; run stays disabled; Windows host-check and
preflight block before Linux/Docker I/O. Tracked/untracked diff whitespace checks
are separate because the harness is untracked. These are Windows observations,
not real Linux capability or acceptance evidence.

Relative to Stage 2A, changed files in this directory: `README.md`,
`docker-gate.cjs`, `main.cjs`, `preflight.cjs`, `report.cjs`, `safety.cjs`,
`self.test.cjs`. Added: `LINUX-PREFLIGHT.md`, `linux-host.cjs`, `network.cjs`,
`read-command.cjs`, `capabilities.py`, `attestation-fixture.cjs`,
`attestation.test.cjs`. The controlled fixture was extracted from the existing
tests so both suites exercise the same model without duplicate registration.
Stage 1 and all tracked production/release files are unchanged. Local diagnostic
logs/baseline copies remain gitignored under `server/.npm/stage2b1-*`.

Native checks are pending until the Ubuntu commands above actually run with
retained evidence. No VM/production session, Docker mutation or acceptance
scenario was performed during implementation.
