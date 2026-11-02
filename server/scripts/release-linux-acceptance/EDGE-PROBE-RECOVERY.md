# Edge compatibility failure: diagnosis and evidence-preserving recovery

> Current local compatibility implementation: read [COMPATIBILITY-PROFILES.md](COMPATIBILITY-PROFILES.md).
> Its exact profiles, schema-3 recovery policy, source-package/receipt schema 2,
> provenance boundaries and E4 BLOCKED status supersede historical examples below.
> No new source export or native approval has been produced. Do not run the old
> provisioning/probe commands using old fingerprints against changed source.


Implemented and tested locally on Windows, 2026-10-27. No connection to Ubuntu
or production, image acquisition, Docker daemon mutation, cleanup, or deployment
was performed. `main.cjs run` remains disabled; **Phase 2B: 0/25 VERIFIED**.

## Likely cause, and limits of the inference

The supplied observation is: baseline/candidate VERIFIED; edge started, exited
255, OOMKilled=false, empty Docker logs. This does not prove a defective image,
an invalid Caddyfile, DNS failure, or an out-of-memory termination.

The official Caddy 2.10 Alpine build sets
`cap_net_bind_service=+ep` on `/usr/bin/caddy`:
[official image layers](https://hub.docker.com/layers/library/caddy/2.10-alpine/).
Executing a file with effective/permitted file capabilities outside the process
bounding set can fail with EPERM before the application starts. The Linux
[capability implementation](https://github.com/torvalds/linux/blob/master/security/commoncap.c)
calculates file capabilities and may reject them before its later no-new-privs
handling. Do not assume `no-new-privileges` alone makes this binary executable
on every kernel/runtime combination. Host LSM, runtime setup, mount permissions
and other execution failures remain alternatives until State.Error is inspected.
The supplied immutable image ID has not been inspected by this implementation
agent, so its exact file xattrs and the VM root cause remain unverified.

`caddy adapt` translates configuration to JSON and does not start the proxy or
contact these upstreams: [Caddy CLI documentation](https://caddyserver.com/docs/command-line#caddy-adapt).
The names backend-proxy and frontend do not themselves require Docker networking
for adaptation. No network, root privileges, or low-port capability is needed.

The previous controller checked ExitCode before fetching logs and discarded
State.Error. Non-2xx Engine bodies were also collapsed into a generic error.
Consequently an exec/setup failure could be reported only as incompatible image.

## Corrected probe and diagnostic contract

The fixed edge command starts `/bin/sh -eu`, uses absolute BusyBox commands to
copy **only bytes**, without file xattrs, from the immutable image's Caddy binary
to `/probe-bin/caddy`, changes its mode to 0500, and execs the same adapt command.
The destination is a new container-private 64 MiB tmpfs with
`exec,nosuid,nodev,mode=0700,uid=1000,gid=1000`. Storage overflow or a missing shell/
BusyBox/binary remains a failure, not a fallback. The tmpfs disappears only with
the eventual manual lifecycle of that new container; the harness removes nothing.

Non-root identity, CapDrop=ALL, no CapAdd, no-new-privileges, network=none,
read-only rootfs, approved read-only fixture bind, bounded CPU/memory/PIDs/logs
and noexec data/config/tmp mounts are retained. The command neither modifies
the image inode nor strips capabilities from any preexisting resource.

Every terminal outcome now captures logs before success is checked. Only
State.Status=exited, ExitCode=0, OOMKilled=false, empty State.Error and valid
output can produce a role verification or compatibility receipt. Empty logs,
malformed frames/JSON, nonzero exit, runtime error, and missing observations
never become success.

New private 0600 exclusive/fsynced files under the **new** attempt directory:

- `<role>.observation.json`: terminal fields, bounded State.Error and raw Docker
  log frames as base64, captured even on exit 255 with no output.
- `<role>.failure.json`: latest verified inspection/log observations and bounded
  non-2xx Engine response when available. A create/start failure triggers only
  bounded GETs for IDs returned by this attempt's own create calls.

Existing intent, created/start-intent/verified files and the permanent reservation
are preserved. If diagnostic reads/writes fail, observations are marked unavailable
or `evidenceRecorded=false`; the failure and reservation remain. Lost create
responses and controller death still leave uncertain state, never retry permission.

Public JSON and terminal diagnostics contain only allowlisted role, phase,
terminal status, exit/OOM fields, fixed State.Error category, log sizes/hash,
evidence-written flag and Engine operation/status/error category/body hash.
Raw daemon errors/logs, environment values and paths are not printed. An empty
log response is distinguishable from an unavailable log request. Private files
are sensitive, bounded forensic data and must not be pasted into public reports.
New diagnostics cannot retrospectively recreate data from the old failed attempt.

## Supported recovery design: preserve the failed environment, prepare a fresh one

Recovery is an explicit operator workflow, not an automatic retry or cleanup.
This correction changes the generator fingerprint. It cannot be dropped into
an installed old package: source verification must reject that mismatch. The
current schema has one fixed input root, one immutable provenance file and one
permanent probe reservation. Reusing the original VM by deleting/replacing those
records would break the existing safety contract.

The supported recovery design therefore uses a **separately approved fresh
disposable environment**, preserving the old environment and all artifacts:

1. Keep the original reservation, intent, created/start-intent/verified files,
   input package/candidate, images, containers and Docker logs unchanged. Use
   read-only inspection of the exact IDs recorded by the old attempt to retain
   State.Error, actual terminal state, image/config/security identity, timestamps
   and logs. Names/labels alone never admit a resource as owned. If any create
   result is missing, identity mismatches, or quiescence cannot be established,
   stop and investigate; PID absence or ExitCode alone is insufficient.
2. The operator records an independently reviewed recovery decision binding the
   failed attempt/evidence hashes, reason for recovery, corrected source-package
   fingerprint and intended scope (file preparation and three compatibility
   probes only). Preserve that decision as new private evidence; it never
   authorizes stop/remove/prune, rollback, or acceptance execution.
3. Independently approve a fresh disposable VM, its host policy, endpoint and
   daemon identity. Do not reuse the original VM's expected host/policy/daemon
   tokens, edit its root-owned policy, or assume that copied VM identity proves
   a distinct target. A preexisting or uncertain target is BLOCKED. No VM creation
   or host-policy setup is performed by this harness.
4. Export/review the corrected code on the trusted source using a new output
   directory, transfer it through the approved operator channel, and verify its
   object proof, copied source bytes and independently pinned digest. Existing
   export archives remain historical evidence and are never overwritten.
5. On the fresh approved target, use the existing explicit `install`, `inspect`
   and `probe --authorize-probes <reviewed candidate fingerprint>` sequence from
   FIXTURE-PROVISIONING.md, with newly reviewed package/host/policy/daemon values.
   All destinations must be absent and protected. There is no automatic image
   pull/build/load or approval from live inventory. Image transfer/acquisition,
   if needed, requires its own operator authorization.
6. Re-run **all three roles**. Do not reuse VERIFIED baseline/candidate evidence
   from the failed package as evidence for the corrected runner. Review the new
   compatibility fingerprint before the separate `approve` command. Only then
   may read-only preflight run. Its PASS still cannot enable any scenario.

Known Windows source baseline remains
`5884dd645a80f1c76ed652bff698296cc8253f6e`; the corrected harness is uncommitted.
For example, explicitly export to a new local directory (file creation only):

```powershell
Set-Location -LiteralPath D:\custom-projects\save-tracker
node server/scripts/release-linux-acceptance/fixture-cli.cjs export --source-revision 5884dd645a80f1c76ed652bff698296cc8253f6e --output D:\custom-projects\save-tracker\server\.npm\stage2b2-edge-operator-export-20261027 --authorize-export 5884dd645a80f1c76ed652bff698296cc8253f6e
```

Do not substitute old delivery hashes. Fresh VM identity/policy/daemon values
are unknown until separately approved and must not be invented. This document
does not authorize any VM operation in the current local implementation task.

Same-VM append-only retry would require a separately reviewed contract for
versioned input roots, linked runner/fixture provenance, one-use recovery permits,
atomic allocation and complete old-attempt settlement. No such executor or
`retry`, `force`, `clear`, `reset` or cleanup command is introduced here. Ordinary
probe calls continue to reject retained reservations/directories/receipts even
with otherwise valid authorization. That denial is covered by regression tests.

## Local regression coverage

The controlled Engine/filesystem tests execute the complete probe controller:
exit 255 plus empty logs; Engine start rejection and private/raw versus public
diagnostics; OOM; nonempty State.Error; malformed adapt output; inventory drift;
complete three-role success; and refusal to reuse retained or unauthorized state.
They also verify the bounded edge mount/command and refusal of added capabilities.
These mocks are not Linux file-capability or Docker runtime validation. Native
Caddy execution and the actual VM diagnosis remain pending operator validation.

Local results: **237/237 harness tests** (13 added), **116/116 release
regressions**, **353/353 total**, no failures/skips/cancellations/TODO. The public
`main.cjs self-test` also reports 237/237 PASS with MOCKED evidence. Existing
hardlink and own localhost HTTP tests ran with permitted local access; TEMP/TMP
remained inside this checkout. Compose regression checks were config-only and
did not mutate Docker. CJS syntax and tracked/untracked whitespace checks pass.

Commands executed from `D:\custom-projects\save-tracker`:

```powershell
node --test server/scripts/release-linux-acceptance/self.test.cjs server/scripts/release-linux-acceptance/attestation.test.cjs server/scripts/release-linux-acceptance/fixture-provision.test.cjs server/scripts/verify-release-plan.test.cjs server/scripts/release-hardening.test.cjs server/scripts/release-image-identity.test.cjs server/scripts/release-compose-identity.test.cjs
node server/scripts/release-linux-acceptance/main.cjs self-test
git diff --check
```

Changed in this task: `fixture-probe.cjs`, `report.cjs`, `safety.cjs`,
`fixture-provision.test.cjs`, `FIXTURE-PROVISIONING.md`; added this document.
Stage 1, native capability helper, tracked release implementation, earlier export
archives and all VM artifacts remain unchanged. Changes are uncommitted.
