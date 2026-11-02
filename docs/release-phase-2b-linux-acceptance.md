# Phase 2B: real Linux operator CLI acceptance design

Status: **Stage 1 design only; Phase 2B is not accepted.** No harness is implemented by this document. Commands below are specifications for a later, separately approved Stage 2, not commands executed during this review.

Authoritative checkout: `D:\custom-projects\save-tracker`, branch `main`, HEAD `5884dd645a80f1c76ed652bff698296cc8253f6e` (`5884dd6`). The operator confirmed this baseline on 2026-10-22 after the initial task named an older baseline. Git confirms `0b35c1c` (`feat(deploy): add guarded image-only release workflow`) and the tracked release files. Initial working tree: clean. Do not reset to `dbb2dfe`, reconstruct historical uncommitted changes, or touch another worktree.

## 1. Verified implementation inventory

Paths are repository-relative. Function names identify the inspected interfaces; none of the proposed harness interfaces in section 6 exist yet.

| Source | Verified behavior and limits |
|---|---|
| `deploy/private-alpha/deploy-release.sh` | `exec node .../verify-release-plan.cjs "$@"`; the Bash PID becomes the operator Node process. No shell deployment workflow is hidden here. |
| `server/scripts/verify-release-plan.cjs`: `main`, `loadManifest`, `validateManifest` | Exactly `plan MANIFEST`, `activate MANIFEST --approve TOKEN`, `rollback MANIFEST`. Unsupported argument forms are sanitized `BLOCKED`, exit 1. Mutation CLI requires Linux. **Rollback has no approval-token argument**; operator authorization must be supplied by the future harness's approval boundary, not an invented production flag. |
| Same: `absolute`, `validateAncestors`, `regular`, `readProtected`, `privateDirectory` | Canonical paths, trusted owners/ancestor permissions, no symlink/hard-linked files; protected reads use `O_NOFOLLOW`, descriptor identity and post-read checks. Private files/directories enforce private modes on Linux. These do not defend against a cooperating trusted operator/root changing inputs concurrently. |
| Same: `validateConfigs`, `imageDefaults`, `collect` | Five ordered Compose files per baseline/candidate; roles `base`, `privateAlpha`, `releaseBase`, `releaseImages`, `proxy`. Only slot 4 may differ, only explicitly authorized backend/frontend images may change. Immutable references and both retained/candidate local images are required. Image effective defaults must agree. Schema decision is `compatible-no-migrations`, rollback compatible, with evidence ID; this is attestation, not cryptographic schema/source proof. |
| Same: `collect`, `verifyState`, `containerRecord`, `networkFingerprint`, `volumeFingerprint`, `caddyPolicy` | Exactly five containers, protected identities/lifecycle records, actual runtime equivalence, network membership/alias allocation, volume metadata and Caddy adapted/active policy. Authorized services still require known container IDs and unchanged runtime configuration. A fresh fingerprint cannot replace independent creator verification. Network fingerprints omit endpoint membership; membership is checked separately. Volume metadata hashes do not prove volume-content integrity. |
| `server/scripts/release-runtime.cjs`: `verifyRuntimeService`, `effectiveHealth`, `environment`, `duration` | Conservative inspectable runtime subset, effective environment/commands/health/mounts/ports/networks/security/restart/logging/dependency labels. Unsupported critical fields/defaults fail closed. Compose dependency intent is not evidence of historical dependency execution. |
| `server/scripts/release-image-identity.cjs`: `verifyCreatorImage`, `queryEngine`, `readImageEvidence`, `socketPath` | Legacy creator identity through Compose 2.40.2 and explicitly supported 5.6.0 behavior. For 5.6.0, independent local Engine evidence identifies the runnable native manifest, not a tag/index or label alone. GET-only local adapter checks daemon before/after, bounds response/time, negotiates through API 1.56. Missing/ambiguous/unsupported evidence blocks. Native amd64/arm64 subset; no explicit service platform. |
| `verify-release-plan.cjs`: `plan`, `activate`, `restore`, `rollback`, `recordAttempt`, `up` inside `createTool` | Plan verifies a settled checkpoint without acquiring locks or writing receipts. Activate acquires locks, re-plans, verifies the exact token, writes recovery metadata, then applies backend before frontend. Each `up` targets exactly one service with `--no-deps --no-build --pull never --force-recreate --wait --wait-timeout 90`. Known completed command failure can trigger reverse-order recovery of **attempted** services. Uncertain completion cannot. |
| Same: `acquireLocks`, `mutationProcess`, `runDocker`, `sanitizedEnvironment` | Existing deployment/history-backup files opened without replacement; deployment then backup `flock -n`. A successful flock helper leaves the shared open-file description held by Node. Mutations use a detached synchronous Node supervisor with inherited FD 3/4 and **no outer spawn timeout**. Ambient application/Compose/Docker targeting overrides are stripped, but this is not a complete executable/PATH/Node-loader security boundary. |
| `server/scripts/release-docker-process.cjs`: `main`, `supervise` | Production mutation argument validation; detached Docker child group, inherited FD 3/4; 120-second command deadline from `up`, TERM then KILL after default 5 seconds. `close` plus absence of the original group is required; sending a signal is not exit evidence. After the leader is reaped, a remaining group is polled every 100 ms without signaling a potentially reused group ID. This may wait indefinitely. |
| `verify-release-plan.cjs`: `fence`, `markIndeterminate`, `finishFence`, `requireSettled`, `writePrivateJson`, `readReceipt` | Exclusive private, fsynced `DEPLOYMENT_LOCK.operation.json` before any mutation. Shared across release IDs using that lock. Final receipt and fence removal are durable, token-checked operations. Any existing fence blocks plan/activate/rollback; no fence-clear CLI exists. Parent loss can leave `in-progress`, not necessarily `indeterminate`. |
| `deploy/private-alpha/backup-analysis-history.sh` | Installed backup convention is `exec 9>"$BACKUP_DIR/.backup.lock"` plus `flock -n 9`. The acceptance fixture uses its own actual common inode for a synthetic backup holder; it never invokes this script or a real backup. An actual installed backup does not interpret a release fence after OS lock loss. |
| `server/scripts/test-release-docker.cjs`: `main`, `docker`, `compose` | Opt-in isolated real Docker fixture, immutable IDs, fresh project/network checks, generic Node services and Caddy. It invokes `createTool({ docker, locks: (_m, op) => op() })`. Its Docker adapter calls `execFileSync` directly, including `up`: it bypasses the public CLI **and the production mutation supervisor**, as well as doubling host locks. A separate container probe exercises real flock primitives only. |
| `server/scripts/release-test-fixture.cjs` | Synthetic model fixtures/doubled Docker responses for unit tests. Do not use its fake containers/locks as Linux CLI acceptance evidence. Pure hash helpers may be reused for manifest construction, with independent assertions as below. |
| `docs/application-release-workflow.md`; `docs/private-alpha-operations-runbook.md` | Existing image-only boundaries, private state, retained inputs, detached supervisor/fence recovery rules, and prohibition on stack-wide recovery. Runbook production paths are reference material, never acceptance defaults. |

Important state distinctions, required in every assertion:

- `PLAN`, `ACTIVATED`, `NO_OP`, `ROLLED_BACK` are public JSON outcomes. Successful automatic rollback after activation failure emits `ROLLED_BACK` on stdout **with exit 1**; the public report does not expose `activationFailed`.
- A validation/lock/authorization rejection is exit 1 with fixed JSON `BLOCKED` on stderr; unexpected I/O is sanitized as `VALIDATION_OR_IO_FAILED`.
- Normal receipt transitions include `prepared`, `activating`, `active`, `rolling-back`, `rolled-back`; failures include `rollback-failed` and `indeterminate`.
- An ordinary failure before `up` need not create a fence. In particular an explicit rollback rejected during `collect` can save `rollback-failed` **without a fence**. Do not assert a fabricated universal fence-on-error policy.
- A killed parent cannot save the supervisor result. Its receipt may remain `activating`, and the existing fence `in-progress`, even after the supervisor drains. Missing final JSON is inconclusive, never successful activation.
- A completed Docker client or free flock does not establish that all daemon-side work completed. Durable fences are not optional merely because a process disappeared.

## 2. Existing evidence and the 115/116 discrepancy

These are distinct evidence layers; none is full real Linux public-CLI lifecycle acceptance:

| Code | Evidence | What it can establish |
|---|---|---|
| U | Pure/helper tests, including runtime/creator identity, protected readers and supervisor dependencies doubled in `release-hardening.test.cjs` | Logic and configured stdio/timer/signal policy, not kernel FD inheritance or real process termination. Test bodies were inspected, not run in Stage 1. |
| M | `createTool` model integration in `verify-release-plan.test.cjs`, `release-hardening.test.cjs`, `release-image-identity.test.cjs` | Scoped intent, receipts/fence decisions, failure branches and synthetic identity. Most Docker/locks are doubled. A real Node CLI subprocess is used for one sanitized invalid-manifest test, without real Docker lifecycle. |
| C | `release-compose-identity.test.cjs` | Real Compose **config-only** compatibility, not daemon/lock/mutation acceptance. |
| R | Operator-reported successful `test-release-docker.cjs` run on the isolated VM; source reviewed | Real service replacement/routing/retained infrastructure under the adapter described above; container flock probe. Reported results/retained artifacts were not independently accessed during Stage 1. |
| L | Future production entry-point execution on approved native Linux, actual host locks and production supervisor, independently observed | The only layer that can finish these acceptance scenarios. Instrumented fault cases must also disclose precisely what was injected. No L evidence supplied or executed here. |

Read-only registration enumeration, with test callbacks and all fixture/I/O/subprocess execution disabled, found:

| File | Registered tests |
|---|---:|
| `server/scripts/verify-release-plan.test.cjs` | 32 |
| `server/scripts/release-hardening.test.cjs` | 37 |
| `server/scripts/release-image-identity.test.cjs` | 46 |
| `server/scripts/release-compose-identity.test.cjs` | 1 |

`deploy/private-alpha/tests/deploy-release.test.sh` names exactly the first three: **115**. Adding the separately documented config-only file yields **116**. There is no OS-conditional test-registration branch explaining a platform-dependent count in these files. This is an expected **command-set difference if** the Windows run included the fourth file. The historical Windows command/raw report is unavailable: numerical agreement is not proof of its actual invocation. The reported 115 Ubuntu passes and 116 Windows passes are historical operator reports, not test runs performed in Stage 1.

Retained rehearsal project `hoi4-release-test-fe1fbc24` and `/tmp/hoi4-release-docker-ywGzVA` are a **denylist**, not reusable fixtures. Never adopt, stop, remove or reconcile them automatically.

Evidence status below is evaluated against the complete acceptance obligation, not against whether some unit test passed:

- **VERIFIED:** complete L artifacts for that exact scenario, source/environment/input hashes included.
- **PARTIALLY COVERED:** relevant behavior has U/M/C/R evidence, but required Linux CLI evidence is missing.
- **NOT EXECUTED:** no evidence of the scenario's defining behavior; background source/wiring evidence alone does not qualify.

Current totals: **0 VERIFIED, 22 PARTIALLY COVERED, 3 NOT EXECUTED (12, 16, 17)**. All 25 remain incomplete for Phase 2B. Nothing in this design upgrades reported rehearsal success to acceptance.

## 3. Common fixture, commands and independent evidence

### 3.1 Isolation contract and notation

Every independent scenario/negative variant receives a newly generated full-random run ID and project, not an operator-supplied arbitrary name. Proposed project form: `hoi4-p2b-<128-bit-random-hex>`; case/variant IDs are separate ledger fields. Generate/atomically reserve the name, then independently require no containers (including stopped/one-off), networks or volumes bearing its project label or derived names. Recheck immediately before provisioning. A collision is BLOCKED, never adoption or cleanup.

`R` is a newly created canonical private scenario directory under the separately approved acceptance root `/home/tester/hoi4-release-acceptance/`; it is not the repository, a historical `/tmp` directory, or any production directory. All generated Compose/env/Caddy/receipt/lock/control/artifact paths must remain beneath `R`; all ancestors are trusted and symlink-free, modes 0700/0600, no hard links. No mounts of the host Docker socket, home directory, arbitrary source paths or external secrets into fixtures. Production source is read from the separately verified `/home/tester/save-tracker`; generated fixtures remain outside it. This Stage 1 creates no such Linux directories.

`F-B`, `F-F`, `F-BF` mean a complete five-service fixture with respectively `services=[backend]`, `[frontend]`, `[backend,frontend]` and candidate image changes only for those services. All have:

- Actual Compose-created, healthy generic Node HTTP backend:3001/frontend:80; Caddy edge routes `/api/*` to `backend-proxy:3001` and `/` to frontend. No application server, campaign saves, database engine, real migration, published host ports, registry access, builds or pulls.
- The approved generic HTTP fixture serves a fixed synthetic body and health endpoint; health returns 503 only while its own `R/control/<service>.not-ready` marker exists. Mount this control directory read-only into that service. Use identical command/env/mount/health configuration for baseline/candidate (health interval 1 s, timeout 2 s, retries 2), and keep markers absent at every positive plan. Edge, inert postgres and migrate have no access to readiness controls. A readiness controller is a harness process, not a release API.
- `postgres` is an inert Node sleeper on only the internal database network; `migrate` is an inert exited-zero Node job. Do not include the exited job in `--wait`'s running-service contract. All five initial IDs/lifecycle records are recorded.
- Private, explicit non-overlapping application/database/proxy-link subnets from an operator-approved private pool. Proxy link is internal; edge fixed outside the backend dynamic range; backend trusted `/32`/alias; volumes have only unique project-derived names and synthetic canaries. No external Compose resources or explicit global container names.
- Exactly five ordered files as the production validator requires, correct basenames, separate previous/candidate slot-4 paths, a private synthetic env, customized synthetic Caddyfile, approved canonical config hashes, actual local immutable image IDs and independent creator evidence. Both previous/candidate image configurations agree, including image labels and inherited health defaults; content IDs differ. A healthy baseline plan is a prerequisite to fault injection, except intentionally invalid-input cases.
- `R/locks/deployment.lock`, `R/locks/history/.backup.lock`, `R/receipts/<releaseId>.json`; files are pre-created once and their device/inode recorded. `F=R/locks/deployment.lock.operation.json`. No initial receipt or fence. A synthetic backup holder uses exactly the history lock inode. No real backup timers/scripts are touched.

`A-B`, `A-F`, `A-BF` mean that fixture after one independently verified successful activation, with an `active` receipt and no fence. These are per-case setup actions, not reliance on resources left by another case. A dependent two-case group is explicitly identified for cases 22/23; all other runs are fresh.

Exact production command notation, with trusted absolute paths assigned by the fixture driver:

```bash
CLI=(bash "$SRC/deploy/private-alpha/deploy-release.sh")
"${CLI[@]}" plan "$M"
"${CLI[@]}" activate "$M" --approve "$T"
"${CLI[@]}" rollback "$M"
```

`M` is the 0600 generated manifest; `T` is parsed only from a successful, reviewed plan's `approvalToken`, never a guessed token. No `createTool` adapters, function monkeypatches, reduced production deadlines, hidden production flags, or edited release sources may substitute for these commands. Rollback is separately authorized by the future run approval; `--approve` on rollback is an unsupported invocation to test, not a feature to add.

### 3.2 Evidence bundles required for every matrix row

| Bundle | Required independent observations |
|---|---|
| E0: provenance | Source tree/critical executable/plugin/helper SHA-256s, exact argv and environment allowlist, manifest/input hashes, immutable fixture image allowlist, host/daemon/socket identity before/after, case/run/project IDs, wall and monotonic timestamps. Record whether a fault shim was present. |
| E1: CLI and journal | stdout/stderr separately, exit code or explicit missing result, one parsed public JSON report, private receipt/fence snapshots at barriers and final state, file modes/device/inodes, timing/event journal. Never infer public outcome from an internal library return. |
| E2: Docker | Independent local Engine/CLI inspect snapshots and bounded lifecycle-event capture: IDs, image IDs, creator labels/manifest descriptors, lifecycle records, effective runtime fingerprints, health, all network memberships/endpoints, volume metadata, adapted/active Caddy hashes, synthetic route/canary checks. Explicit expected action sequence and attempted service list. Use the production hash helpers only to construct manifests; assert identities, fields and action ordering independently. |
| E3: processes/locks | Ownership registry with boot ID, PID/start ticks, parent lineage, pidfds where available, executable, UID, session/PGID and cgroup. `/proc/<pid>/fd`/`fdinfo` for original lock device/inodes (FD numbers may differ in descendants), bounded independent nonblocking flock probes, child wait/exit observations and live-group evidence. `/proc/locks` alone is not a complete PID-owner oracle for inherited flock open-file descriptions. |
| E4: isolation/output | Global before/after ID inventory, secure hashes of unrelated container runtime/lifecycle metadata, network configuration **and endpoint memberships**, volume metadata, relevant Docker events; all differences must map to the owned-resource/action ledger. Scan CLI/public reports/receipts for synthetic secret canaries and raw diagnostic markers. Preserve private raw synthetic evidence separately; sanitized reports expose no full inspect/env output. |

Observe Docker events before provisioning, not after a race has already happened; bound reader buffers and save event gaps as inconclusive. Sample state at deterministic gates and after bounded stabilization, not arbitrary sleeps. Docker health and a route response are both required where applicable. PID absence alone, timeout expiry alone, or a CLI exit code alone is never sufficient.

For plan, "read-only" means no persistent application/infrastructure lifecycle change and no receipt/fence writes. Its existing `docker exec caddy adapt` / `cat /config/caddy/autosave.json` diagnostics create transient exec activity: allow only those exact observed commands on the owned edge, rather than claiming there can be no Engine POST/exec events whatsoever.

### 3.3 Faults and preservation policies

**Gates, not sleeps:** a proposed per-run Docker executable shim may be placed first in the **scenario-only** PATH for fault cases. It validates exact argument arrays, approved project/file/service identities and real Docker binary hash, then forwards unchanged to the actual local Docker/Compose. It preserves inherited lock descriptors explicitly. It can gate before/after forwarding, control synthetic readiness via a fixture-only file, or start a registered cooperative test descendant. It must not fabricate successful Docker JSON/exit results, replace locks, approve a manifest, suppress validation, or forward an unexpected mutation. Uninstrumented runs are required for cases 01/03/04/05/06/07 and native FD observation in 17.

Some durable receipt transitions may be too brief to capture reliably by polling an uninstrumented positive run. Preserve that run's actual final/lifecycle evidence, then use a separately labeled companion CLI run with a gate on the next read-only Docker collection after a prepared/rolling-back receipt is written. Observe the receipt while gated, forward the real read unchanged, and continue. Do not edit production code, fabricate a missed receipt snapshot, or present this instrumented companion as native FD/plugin evidence. The before-mutation fence observation remains mandatory.

Known candidate failure uses the actual generic service readiness gate: healthy at plan, fail only during the selected candidate `up`, real Docker returns a known nonzero result before the 120-second supervisor deadline, reopen the fixture readiness gate before baseline recovery. Effective Compose/runtime **configuration stays identical**. This tests known failure, not a fake adapter exception. A shim's process-only descendant controls prove the corresponding Linux safety branch, not undocumented behavior of the genuine Compose plugin; report both evidence classes honestly.

Policies referenced in every row:

- **P0:** record unchanged resources; no cleanup needed beyond stopping owned observation helpers after they have exited/released only their own probe FDs.
- **P1:** after settled, fully verified `active`/`rolled-back` state, no fence and no outstanding child/group/daemon uncertainty, stop only exact ledger-owned currently inspected container IDs. Keep files, stopped containers, networks, volumes and images. Never `compose down`, `rm -v`, global prune, wildcard deletion, image force removal, or cleanup based solely on a label/prefix. ID and ownership must both match.
- **P2:** preserve receipt, fence, inputs and entire fixture; do not stop/recreate anything or close another process's FDs. Let a predeclared cooperative test helper reach its bounded self-exit, but no automatic recovery follows. Stop the run's further mutations, return promptly with evidence location and require separately authorized reconciliation. Remaining cases are NOT EXECUTED, except case 23's bounded denial probes.
- **P3:** a settled pre-mutation rollback rejection with `rollback-failed` receipt is retained for review even if no fence exists. Do not silently fix inputs/images and retry. Scope cannot be widened by cleanup.

## 4. Exactly 25 acceptance scenarios

The provisional coverage is retained with two deliberate refinements: retained-image loss and retained-configuration loss are independent scenarios **11 and 12**; sanitization/post-run isolation (provisional 25) is promoted to **mandatory E4 for all 25 scenarios**, rather than another composite failure mode. Thus later numbers shift by one and stale receipt/replacement is final 25. No materially different supervisor signals or lock types are merged to make the count fit. Parameterized rejection/identity variants below have separate evidence/sub-verdicts; a parent scenario cannot pass if any required variant is inconclusive.

| # / ID | Scenario | Current evidence | Execution class / risk |
|---|---|---|---|
| 01 / P2B-01 | Read-only plan | PARTIALLY COVERED | AUTO / LOW |
| 02 / P2B-02 | Manifest/authorization rejection | PARTIALLY COVERED | AUTO / LOW |
| 03 / P2B-03 | Backend-only activation | PARTIALLY COVERED | AUTO / MEDIUM |
| 04 / P2B-04 | Frontend-only activation | PARTIALLY COVERED | AUTO / MEDIUM |
| 05 / P2B-05 | Backend + frontend activation | PARTIALLY COVERED | AUTO / MEDIUM |
| 06 / P2B-06 | Verified repeated no-op | PARTIALLY COVERED | AUTO / LOW |
| 07 / P2B-07 | Explicit authorized rollback | PARTIALLY COVERED | AUTO / MEDIUM |
| 08 / P2B-08 | Known candidate failure, scoped recovery | PARTIALLY COVERED | AUTO WITH FAULT APPROVAL / MEDIUM |
| 09 / P2B-09 | Late second-service failure, reverse recovery | PARTIALLY COVERED | AUTO WITH FAULT APPROVAL / MEDIUM |
| 10 / P2B-10 | Protected infrastructure drift rejection | PARTIALLY COVERED | AUTO WITH FAULT APPROVAL / MEDIUM |
| 11 / P2B-11 | Retained baseline image unavailable | PARTIALLY COVERED | MANUAL / HIGH |
| 12 / P2B-12 | Retained baseline config unavailable | NOT EXECUTED | AUTO WITH FAULT APPROVAL / MEDIUM |
| 13 / P2B-13 | Deployment lock contention | PARTIALLY COVERED | AUTO / LOW |
| 14 / P2B-14 | History-backup lock contention | PARTIALLY COVERED | AUTO / LOW |
| 15 / P2B-15 | Competing real operator processes | PARTIALLY COVERED | AUTO WITH GATE APPROVAL / MEDIUM |
| 16 / P2B-16 | Operator parent termination | NOT EXECUTED | CONTROLLED SIGNAL / HIGH |
| 17 / P2B-17 | Native and inherited lock-FD lifetime | NOT EXECUTED | CONTROLLED SIGNAL / HIGH |
| 18 / P2B-18 | Supervisor SIGINT | PARTIALLY COVERED | CONTROLLED SIGNAL / HIGH |
| 19 / P2B-19 | Supervisor SIGTERM | PARTIALLY COVERED | CONTROLLED SIGNAL / HIGH |
| 20 / P2B-20 | Real supervisor deadline/escalation | PARTIALLY COVERED | CONTROLLED DEADLINE / HIGH |
| 21 / P2B-21 | Reaped leader with surviving plugin-style group | PARTIALLY COVERED | CONTROLLED DESCENDANT / HIGH |
| 22 / P2B-22 | Interrupted mutation's durable fence | PARTIALLY COVERED | CONTROLLED SIGNAL; reboot MANUAL / HIGH |
| 23 / P2B-23 | Fence denies new CLI operations | PARTIALLY COVERED | AUTO DENIAL PROBES / LOW |
| 24 / P2B-24 | Runtime/image/creator identity drift | PARTIALLY COVERED | AUTO WITH FAULT APPROVAL / MEDIUM |
| 25 / P2B-25 | Stale receipt cannot adopt replacement | PARTIALLY COVERED | AUTO WITH FAULT APPROVAL / MEDIUM |

### 01 — P2B-01: read-only plan

| Required field | Specification |
|---|---|
| Threat | Planning starts services, writes recovery state, accepts an unsafe target, or hides missing baseline evidence. |
| Implementation | `verify-release-plan.cjs`: `main`, `plan`, `collect`, `verifyState`, `requireSettled`. |
| Initial fixture | Fresh healthy F-B; no receipt/fence; snapshot all five containers, three networks, volumes and prepared files. No fault shim. |
| CLI/action | `"${CLI[@]}" plan "$M"`, twice; parse both reports. |
| Fault injection | None; required authorization/target negatives are in 02 and harness self-tests. |
| Expected outcome | Exit 0, `PLAN`, changes exactly `[backend]`, identical 64-hex approval token when observations are unchanged. |
| Receipt/fence | Neither created; existing file hashes/modes/inodes unchanged. |
| Docker | No service creation/replacement/start/stop/update or image/network/volume change; only specified read/config/edge-diagnostic exec activity. Routes/health unchanged. |
| Locks/processes | Plan does not acquire deployment/backup locks. Both independent flock probes succeed; no supervisor or mutating child is launched. |
| Independent evidence | E0–E4, positive creator manifest evidence and exact allowed command/event ledger, two matching checkpoints. |
| Cleanup/preservation | P1 after observations; preserve reports and immutable input hashes. |
| Unattended | YES after preflight/provisioning approval. |
| Risk | LOW. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M `read-only plan validates five ordered files and emits no receipt`; R library plan. Neither runs the full public Linux CLI with independent state observation. |

### 02 — P2B-02: manifest and authorization rejection

| Required field | Specification |
|---|---|
| Threat | Malformed inputs, schema bypass, protected-service authorization, stale/wrong token, unsupported CLI invocation or diagnostic disclosure. |
| Implementation | `main`, `validateManifest`, `validateConfigs`, `activate` approval check; `readProtected`; top-level sanitized error reporter. |
| Initial fixture | Separate private F-B inputs for each required variant; valid positive plan/token first where parsing permits. No active receipt/fence. |
| CLI/action | Plan malformed JSON/unknown-field/wrong-five-file-order/mutable-image/schema-required variants; activate valid M with missing, all-zero or stale token; plan/activate manifests authorizing edge/migrate or omitting changed frontend; invoke `status M` and `rollback M --approve T`. A stale-token variant changes a valid source-revision attestation before obtaining the activation check, not live runtime. |
| Fault injection | Only copied owned manifests/argv; synthetic secret canaries in rejected values. Each variant starts fresh and must reach its intended gate, not a prior unrelated error. |
| Expected outcome | Exit 1, sanitized `BLOCKED`; exact fixed code for schema/usage/immutable/auth variant (`USAGE`, `MANIFEST_SCHEMA`, `COMPOSE_FILE_ORDER`, `IMMUTABLE_IMAGE_REQUIRED`, `SCHEMA_COMPATIBILITY_REQUIRED`, `AUTHORIZED_SERVICES`, `UNAUTHORIZED_IMAGE_CHANGE`, `PLAN_APPROVAL_MISMATCH`, or malformed JSON `VALIDATION_OR_IO_FAILED`). Missing activation args are usage rejection. |
| Receipt/fence | No new receipt/fence. Wrong token is checked before preparing a receipt. |
| Docker | No deployment mutation; schema/argv failures may precede all Docker access; valid-manifest wrong-token checks may perform read-only collection. |
| Locks/processes | Failed activate releases any acquired original locks; no mutating supervisor/descendant. Plan does not take locks. |
| Independent evidence | E0–E4 per variant; exact source gate/code mapping, no canary in public output and no mutation attempt in command/event ledger. |
| Cleanup/preservation | P1/P0; keep invalid synthetic input copies. Never mutate the approved positive manifest in place during another operation. |
| Unattended | YES. |
| Risk | LOW. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U/M schema, unauthorized changes, target/approval and sanitized CLI tests. Unsupported-argv variants need real CLI evidence; their outcome is source-derived, not predeclared PASS. |

### 03 — P2B-03: approved backend-only activation

| Required field | Specification |
|---|---|
| Threat | Authorized backend replacement starts dependencies, changes frontend/protected services, or changes configuration. |
| Implementation | `activate`, `up`, `recordAttempt`, `verifyState`, `acquireLocks`, `mutationProcess`; `supervise`. |
| Initial fixture | F-B, both immutable images locally approved, fresh token; no fault shim. |
| CLI/action | Plan M; review token/service list; `"${CLI[@]}" activate "$M" --approve "$T"`. |
| Fault injection | None. |
| Expected outcome | Exit 0, `ACTIVATED`, services `[backend]`. |
| Receipt/fence | Observe prepared → activating/touched backend → active; in-progress fence before mutation, absent only after durable final receipt. |
| Docker | Exactly one backend replacement to approved candidate ID, healthy and routable. Frontend/edge/postgres/migrate lifecycle records, networks/volumes/Caddy unchanged. |
| Locks/processes | Both locks held during the mutating interval, inherited by supervisor/Docker; original locks reusable only after all relevant processes/groups exit. Native short-lived observations are evidence only if captured, not guessed. |
| Independent evidence | E0–E4; real public CLI, original host flock contention, observed single-service argv, images/creator identity and route checks. |
| Cleanup/preservation | P1; any missing lifecycle observation makes the relevant assertion inconclusive, not inferred from success JSON. |
| Unattended | YES. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M scoped activation; R real backend replacement/routing under bypassed CLI/locks/supervisor. |

### 04 — P2B-04: approved frontend-only activation

| Required field | Specification |
|---|---|
| Threat | Frontend release also replaces backend or starts migration/database dependencies. |
| Implementation | `activate`, `up`, `verifyState`, `mutationProcess`; `supervise`. |
| Initial fixture | F-F; candidate backend reference/ID exactly equals previous; no fault shim. |
| CLI/action | Plan M, then approved activate command above. |
| Fault injection | None. |
| Expected outcome | Exit 0, `ACTIVATED`, services `[frontend]`. |
| Receipt/fence | Active receipt touched only frontend; transient in-progress fence, then absent after verified completion. |
| Docker | Only frontend ID changes to approved candidate; backend and three protected services' records unchanged; `/` and `/api/health` routes succeed. |
| Locks/processes | Both original locks protect the command; no surviving supervisor/child/group after successful completion. |
| Independent evidence | E0–E4, observed frontend-only argv, before/after protected records and actual route checks. |
| Cleanup/preservation | P1. |
| Unattended | YES. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M frontend case; R frontend activation/rollback via library adapter. |

### 05 — P2B-05: approved two-service activation

| Required field | Specification |
|---|---|
| Threat | Stack-wide up, wrong order, overlapping service commands, or unintended protected-resource mutation. |
| Implementation | `activate` fixed backend/frontend loop, `up`, `recordAttempt`, `finishFence`. |
| Initial fixture | F-BF, new immutable content for both authorized services, no fault shim. |
| CLI/action | Plan then approved activate. |
| Fault injection | None; service observation/readiness barriers are passive, not modified production deadlines. |
| Expected outcome | Exit 0, `ACTIVATED`, services `[backend,frontend]`. |
| Receipt/fence | Touched grows `[backend]` then `[backend,frontend]`; active final receipt. Same invocation fence covers both steps; never absent between them. |
| Docker | Backend replacement completes/verifies before frontend starts; two separate `up` invocations. Both candidate images healthy; all protected identities unchanged. |
| Locks/processes | Continuous hold of both original locks across both supervisors/collections and receipt finalization; no gap or surviving groups. |
| Independent evidence | E0–E4, action ordering plus receipt/fence checkpoints, continuous competing flock probes. |
| Cleanup/preservation | P1. |
| Unattended | YES. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M combined activation/reverse rollback assertions. R exercises backend and frontend in separate releases, not this combined public-CLI obligation. |

### 06 — P2B-06: verified repeated no-op

| Required field | Specification |
|---|---|
| Threat | Reusing a stale token or treating identical images alone as proof of a safe no-op. |
| Implementation | `plan`, `verifyState`, `activate` token/no-changes branch. |
| Initial fixture | Fresh A-BF; active receipt, no fence, exact current records; no fault shim. |
| CLI/action | Re-run plan to obtain current T; activate with that T. |
| Fault injection | None; stale/wrong token is a separate 02 negative variant. |
| Expected outcome | Plan changes `[]`; activate exit 0 `NO_OP`, services `[]`. |
| Receipt/fence | Existing active receipt byte hash/mtime unchanged; no new fence or rewritten recovery metadata. |
| Docker | No additional replacements/restarts/lifecycle changes anywhere. |
| Locks/processes | Activate still acquires/releases both original locks for re-verification; no mutating supervisor. |
| Independent evidence | E0–E4 including zero mutating argv/events and unchanged receipt/container records, not just NO_OP text. |
| Cleanup/preservation | P1. |
| Unattended | YES. |
| Risk | LOW. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M repeated no-op and R backend no-op; neither establishes complete host CLI lifetime. |

### 07 — P2B-07: explicit authorized rollback

| Required field | Specification |
|---|---|
| Threat | Rollback adopts an unrelated release, broadens scope, loses trusted proxy hardening, or requires an invented token flag. |
| Implementation | `rollback`, `restore`, `verifyState`, `readReceipt`, `finishFence`. |
| Initial fixture | Fresh A-BF, retained baseline files/images and owned active receipt, no fence; no fault shim. |
| CLI/action | `"${CLI[@]}" rollback "$M"`; repeat once after verification. Harness run approval must explicitly authorize rollback. |
| Fault injection | None. |
| Expected outcome | First exit 0 `ROLLED_BACK`, touched services retained; second exit 0 `NO_OP`. |
| Receipt/fence | Rolling-back → rolled-back, baseline current IDs/records saved; transient fence removed after final receipt. Repeat does not mutate. |
| Docker | Frontend restored before backend; only those two services recreated to previous image IDs, healthy/routable. Proxy/DB/migrate/networks/volumes unchanged; original application IDs need not return. |
| Locks/processes | Both locks continuously held through rollback verification; all command groups exit before normal release. |
| Independent evidence | E0–E4, reverse command order, actual previous IDs/images/configuration/health, no protected changes. |
| Cleanup/preservation | P1. |
| Unattended | YES with explicit rollback approval. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M scoped/repeated rollback; R single-service explicit rollbacks. |

### 08 — P2B-08: known candidate failure and verified scoped recovery

| Required field | Specification |
|---|---|
| Threat | A known failed candidate is left live, remaining services start, or uncertain failure is mistaken for known exit. |
| Implementation | `activate` catch/finally, `recordAttempt`, `restore`; `mutationProcess` completed nonzero branch. |
| Initial fixture | F-BF; healthy at plan; generic service has a declared readiness control file, config identical across images. |
| CLI/action | Approved activate; fail backend candidate health only while actual Docker up runs, then reopen readiness on its observed known nonzero return. |
| Fault injection | Scenario-only shim/readiness controller gates the first backend candidate; real Docker/Compose returns nonzero within 120 s. Never synthesize an indeterminate result or edit image/Compose defaults. |
| Expected outcome | Exit **1**, public `ROLLED_BACK`, not ACTIVATED/BLOCKED; frontend never attempted. |
| Receipt/fence | Touched `[backend]`, final rolled-back; fence removed only after verified restore/final receipt. |
| Docker | Attempt backend candidate, then backend baseline; healthy previous image afterward; frontend/protected services unchanged. |
| Locks/processes | Both locks remain held through failure and verified recovery; completed failure/group exit independently observed, no leaked helper. |
| Independent evidence | E0–E4, real nonzero child status, exact two-action sequence, health restored, no uncertainty markers. |
| Cleanup/preservation | P1 only after verified known recovery; P2 if status/group/daemon completion becomes uncertain. |
| Unattended | YES with explicit readiness-fault approval and deterministic gate support. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M failed first-service recovery; R injects an adapter exception **after a real successful up**, not this real health-failure/CLI path. |

### 09 — P2B-09: second-service failure and reverse-order recovery

| Required field | Specification |
|---|---|
| Threat | Partial two-service activation leaves mixed release state or restores services in the wrong order. |
| Implementation | `activate` backend/frontend loop; `restore` reverse touched loop; `recordAttempt`. |
| Initial fixture | F-BF; backend candidate succeeds; frontend readiness is independently controllable with unchanged effective config. |
| CLI/action | Approved activate; allow backend completion, induce known frontend candidate health failure, reopen readiness before baseline restore. |
| Fault injection | Real Docker failure through the selected frontend readiness gate; record the backend-candidate checkpoint before failure. |
| Expected outcome | Exit 1 `ROLLED_BACK`; no success on the mixed-state checkpoint. |
| Receipt/fence | Touched `[backend,frontend]`; rolling-back then rolled-back. Shared fence spans partial state and both restores. |
| Docker | Exact sequence candidate backend → candidate frontend failure → baseline frontend → baseline backend. Both previous images healthy afterward; infrastructure unchanged. |
| Locks/processes | No lock-release window between partial activation, failure and reverse recovery; each child/group exit observed. |
| Independent evidence | E0–E4, four ordered real commands, intermediate images and durable receipt snapshots, final route/canary checks. |
| Cleanup/preservation | P1 on complete verified recovery, otherwise P2. |
| Unattended | YES with gated fault approval. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M normal combined rollback tests reverse ordering; M failure test fails the first backend, not the second service. No supplied R coverage of this partial sequence. |

### 10 — P2B-10: protected infrastructure drift

| Required field | Specification |
|---|---|
| Threat | Approved service scope hides changes to retained infrastructure or proxy membership. |
| Implementation | `collect`, `verifyState`, `validateProxy`, `networkFingerprint`, protected `containerRecord` comparisons. |
| Initial fixture | Independent fresh F-B variants with a successful positive plan. Owned inert postgres and a separately ledger-owned canary available; no external resources. |
| CLI/action | Variant a: restart only the owned inert postgres, then plan and activate with prior token. Variant b: attach the owned canary (not labeled as a sixth Compose service) to the owned proxy-link, then plan/activate. |
| Fault injection | Approved exact-ID runtime drift under harness fault control; one variant per fresh fixture. Never restart an actual database or attach a foreign container. Protected-service authorization attacks are independently covered in 02. |
| Expected outcome | a: `BLOCKED` `PROTECTED_CONTAINER_DRIFT`; b: `BLOCKED` `PROXY_MEMBERSHIP_DRIFT` (an unrelated earlier failure is not PASS). Neither action may lead to application recreation. |
| Receipt/fence | No release receipt/fence from these rejected operations. |
| Docker | Only the logged harness fault changes state; SUT makes no mutating deployment command, restores nothing and never recreates protected services. |
| Locks/processes | Failed activate releases acquired locks; no mutation supervisor. No orphaned canary helper. |
| Independent evidence | E0–E4 per variant, before/fault/after snapshots and command attribution proving SUT did not produce the deliberate fault. |
| Cleanup/preservation | Retain drifted fixture and evidence; scoped settled stop only after no operation/fence/daemon uncertainty, never auto-reconcile the drift. |
| Unattended | YES with explicit owned-resource fault approval. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M protected/container/network/volume/proxy alias drift tests; R positive retained infrastructure only. |

### 11 — P2B-11: retained baseline image unavailable

| Required field | Specification |
|---|---|
| Threat | Unsafe rollback acquires/fabricates an old image or recreates other services after retained image loss. |
| Implementation | `collect` inspection of current/previous image references; `rollback`, `restore` preflight. |
| Initial fixture | A-B with a separately approved **unique, disposable per-case previous backend image ID**, used by no surviving fixture/foreign container or other test; no fence. This extra image must be prepared outside the harness and approved by ID/config hash. Shared `node:22-alpine` images are not eligible. |
| CLI/action | Separately authorized operator removes only that proven-unused unique previous image by exact ID without force; independently verify missing. Run public rollback M. |
| Fault injection | MANUAL real local image loss. Harness does not automatically run image removal, pull/build/load, or alter manifest/receipt to fake absence. If the old image still has references, the case is NOT EXECUTABLE in that environment. |
| Expected outcome | Rollback exit 1 `BLOCKED` `ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED`; no image acquisition or up. |
| Receipt/fence | Receipt becomes rollback-failed; no new fence when rejection happens before the first `up`. Preserve earlier evidence. |
| Docker | Current candidate backend remains; all other containers/networks/volumes unchanged; exact approved image removal is the only deliberate fault. |
| Locks/processes | Original locks acquired for rollback and released on pre-mutation rejection; no supervisor. |
| Independent evidence | E0–E4, pre-removal whole-daemon image-reference proof, explicit operator action record, real missing-ID inspect and no mutation attempt by rollback. |
| Cleanup/preservation | P3; retain candidate fixture. No automatic image reload or recovery. |
| Unattended | **NO / MANUAL.** Safe alternative is a separately prepared disposable image/VM checkpoint. An adapter denying image inspect is only partial I/O evidence, not a real image-loss PASS. |
| Risk | HIGH because images are daemon-global resources. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M `retained image loss blocks rollback...`; no supplied real image-loss test. |

### 12 — P2B-12: retained baseline configuration unavailable

| Required field | Specification |
|---|---|
| Threat | Rollback proceeds from incomplete configuration or invents previous secrets/settings. |
| Implementation | `validateFiles`, `fileHash`, `readProtected`, `collect`, `rollback` catch before `up`. |
| Initial fixture | Fresh A-B; all retained inputs originally verified; private archive directory beneath the same R; no fence. |
| CLI/action | Atomically rename only the owned baseline slot-4 file to its predeclared archive name, leaving the manifest/receipt unchanged; invoke rollback M. |
| Fault injection | Actual missing retained baseline file; no symlink substitution, receipt rewrite or simultaneous mutation. |
| Expected outcome | Exit 1, `BLOCKED` `ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED`; no fallback to candidate/current directory or old secret reconstruction. |
| Receipt/fence | Rollback-failed receipt; fence stays absent because validation failed before `up`. |
| Docker | Candidate backend and all other resources remain exactly as before the request. No read failure may cause broad recovery. |
| Locks/processes | Both locks acquired/released; no mutating supervisor/descendant. |
| Independent evidence | E0–E4, missing path plus retained archive hash, no SUT up, unchanged container/image/lifecycle records. |
| Cleanup/preservation | P3; preserve archive and manifest unchanged. Do not automatically rename back and retry rollback. |
| Unattended | YES with explicit fixture-file fault approval; run retained for review. |
| Risk | MEDIUM. |
| Evidence status | NOT EXECUTED. |
| Existing evidence | M missing-file **plan** test and protected-reader tests are background; no supplied test of missing retained configuration during explicit rollback. |

### 13 — P2B-13: deployment lock contention

| Required field | Specification |
|---|---|
| Threat | Activation ignores a deployment lock or replaces its inode to evade contention. |
| Implementation | `acquireLocks` deployment-first acquisition; `activate`. |
| Initial fixture | F-B with valid T; separately registered synthetic holder has exclusive flock on original deployment inode only. |
| CLI/action | Attempt approved activation; verify rejection. Release holder normally; independently prove both locks reusable (a separate fresh fixture may exercise successful activation). |
| Fault injection | Owned holder with ready handshake and bounded natural lifetime, not a real administrator/service. |
| Expected outcome | Exit 1 `BLOCKED` `LOCK_BLOCKED`; no waiting indefinitely or recreation. |
| Receipt/fence | Neither created; original lock inodes unchanged. |
| Docker | No deployment mutations. |
| Locks/processes | Holder retains deployment lock until it voluntarily closes; rejected CLI leaks no FD. Backup lock remains available. After holder exit both probes succeed. |
| Independent evidence | E0–E4, `/proc` holder FD/inode and independent contended/successful flock probes. |
| Cleanup/preservation | P0/P1; close only the harness holder's own FDs via its declared control channel. |
| Unattended | YES. |
| Risk | LOW. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M doubled lock rejection; R real flock contention inside a container, not this host public-CLI test. |

### 14 — P2B-14: history-backup lock contention

| Required field | Specification |
|---|---|
| Threat | Wrong backup lock file is used, or failed second acquisition leaves deployment lock held. |
| Implementation | `acquireLocks` deployment then historyBackup; backup convention `backup-analysis-history.sh` FD 9. |
| Initial fixture | F-B, valid T; synthetic backup holder locks the exact `R/locks/history/.backup.lock` inode; deployment lock initially free. |
| CLI/action | Attempt approved activation; probe deployment lock after failure while backup remains held; then release holder and probe both. |
| Fault injection | Synthetic FD-9 backup holder only, no timer or backup script invocation. |
| Expected outcome | Exit 1 `BLOCKED` `LOCK_BLOCKED`; it must unwind the first lock, not merely reject. |
| Receipt/fence | Neither created; both lock paths/device/inodes unchanged. |
| Docker | No deployment mutations or backups. |
| Locks/processes | Backup remains held by holder; deployment becomes reusable after rejection; both reusable after normal holder exit; no leaked process. |
| Independent evidence | E0–E4, proof that manifest and holder refer to the same backup inode, two-stage lock probes. |
| Cleanup/preservation | P0/P1. |
| Unattended | YES. |
| Risk | LOW. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M doubled backup conflict; R separate real container probe, not host FD unwinding through CLI. |

### 15 — P2B-15: competing operator processes

| Required field | Specification |
|---|---|
| Threat | Two approved operators overlap mutation, or the loser proceeds using an old token. |
| Implementation | `activate`, `acquireLocks`, `plan` token checks, `requireSettled`. |
| Initial fixture | One F-B and two registered independent public CLI processes A/B, same original locks/project; A has valid T and waits at a pre-forward mutation gate with fence/locks observed. |
| CLI/action | Start A activate; at its ready barrier start B activate with original T. Keep A gated until B returns; release A normally. |
| Fault injection | Approved bounded gate only; no changed Docker result. |
| Expected outcome | B exit 1 `BLOCKED` `LOCK_BLOCKED`; exactly A completes with ACTIVATED. A later retry must re-plan; no queued second up. |
| Receipt/fence | B cannot write A's receipt/fence. A's transient fence belongs to its token and clears only after verified finish. |
| Docker | One candidate backend replacement total; no concurrent or second-service mutation from B. |
| Locks/processes | A/supervisor owns original OFDs; B closes attempted descriptors, then A drains normally; all children exit. |
| Independent evidence | E0–E4, separate process identities, barrier ordering and zero overlap in mutation ledger. |
| Cleanup/preservation | P1 after both settle; P2 on missing A result/ownership. |
| Unattended | YES with explicit gate approval. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U/M concurrency/fence re-entry and lock rejection; no reported two-real-operator run. |

### 16 — P2B-16: operator parent termination during a supervised command

| Required field | Specification |
|---|---|
| Threat | Parent death prematurely kills/unlocks the detached mutation or produces a false success/recovery. |
| Implementation | `mutationProcess` detached supervisor; `supervise` inherited FDs; `fence`, `recordAttempt`. |
| Initial fixture | F-B; actual Docker up is deliberately held in a bounded synthetic readiness wait, with registered operator, supervisor, Docker/plugin identities, held locks and on-disk in-progress fence. |
| CLI/action | Send SIGKILL **only to the registered operator parent via pidfd** after child-start barrier; allow the existing supervised command to finish by opening its readiness gate. No second mutation. |
| Fault injection | Owned-parent death, not supervisor/group death. Gate is bounded and cannot emit a fake Docker success. |
| Expected outcome | No successful final CLI report. Supervisor/Docker continues its one command and drains; no automatic rollback or remaining-service activation. |
| Receipt/fence | Receipt remains pre-final (normally activating with touched backend); original fence persists in-progress. Parent cannot mark indeterminate after it is dead. |
| Docker | At most the already-started backend command; independently observe actual terminal container state. Its success is not sufficient to approve recovery or clear the fence. |
| Locks/processes | Original deployment/backup flocks remain contended after parent exit until supervisor/children drain. No SIGHUP/EPIPE failure may optimistically unlock. Afterwards OS locks may release; fence still denies release CLI. |
| Independent evidence | E0–E4, pidfd death/wait record for parent, supervisor continuing on a different session/group, FD/inode probes before/after, daemon checkpoint and persistent fence. |
| Cleanup/preservation | P2; keep fixture and journal even if child appears successful. |
| Unattended | CONDITIONAL: automatic assertions only with approved signal ownership support; stop/preserve afterward. Missing ownership or observation makes it BLOCKED. |
| Risk | HIGH. |
| Evidence status | NOT EXECUTED. |
| Existing evidence | U checks `mutationProcess` options, no outer timeout and stdio inheritance, but never kills a real operator parent. R bypasses this path. |

### 17 — P2B-17: native and inherited lock-FD lifetime

| Required field | Specification |
|---|---|
| Threat | Direct Docker/plugin closes or loses lock FDs, allowing backup overlap after supervisor loss; a test falsely equates equal inode numbers with equal open-file descriptions. |
| Implementation | `acquireLocks`, `mutationProcess` stdio mapping; `supervise` child FD 3/4. |
| Initial fixture | Fresh F-B, uninstrumented real Docker/Compose held in bounded readiness wait; pidfd/FD registry complete. A second independent instrumented fixture can exercise a known cooperative inheriting descendant. |
| CLI/action | First observe actual operator/supervisor/Docker/plugin FD tables while command is alive. Only after a positive inherited-FD barrier, terminate owned operator and supervisor via their pidfds; do not signal Docker/plugin. Let the already-started command drain naturally. In the controlled fixture also observe the registered descendant holding originals until its finite self-exit. |
| Fault injection | Explicit parent/supervisor loss. Controlled descendant preserves original FDs; no reopening of lock paths to manufacture a new lock. Natural Compose FD observations must be reported separately from injected inheritance. |
| Expected outcome | No completed activation claim; original flocks remain contended for as long as any actual surviving inherited owner remains. If genuine Docker inheritance is not observed, do not claim it or silently replace this native leg with the shim: mark the obligation failed/inconclusive and record the real limitation. |
| Receipt/fence | Pre-final receipt, in-progress fence retained; no automated transition/clear after both Node processes die. |
| Docker | Only already-started owned command; actual daemon state independently inspected after drain, never inferred from process absence. |
| Locks/processes | Observe inherited FD details plus contention, then release only through owner exit/own-FD close. Capture whether genuine plugin closes FDs; supervisor loss can defeat cooperative backup exclusion if no holder remains, which must be disclosed. |
| Independent evidence | E0–E4, native per-process FD tables, `fdinfo` flock entries/optional `kcmp` if permitted, kernel contention oracle and wait/exit identities. Same inode alone is insufficient OFD proof. |
| Cleanup/preservation | P2. Never kill a foreign holder or delete/reopen a lock to make the assertion pass. |
| Unattended | CONDITIONAL signal-approved individual run. Native observation unavailable means BLOCKED/inconclusive; controlled leg alone is only partial coverage. |
| Risk | HIGH. |
| Evidence status | NOT EXECUTED. |
| Existing evidence | U verifies configured stdio arrays only. Existing docs explicitly leave descendant/plugin FD behavior for Linux acceptance. |

### 18 — P2B-18: supervisor SIGINT

| Required field | Specification |
|---|---|
| Threat | SIGINT reaches unrelated groups, unlocks before observed exit, or triggers optimistic rollback. |
| Implementation | `release-docker-process.cjs`: `onInt`, `terminate`, `finish`; activate indeterminate catch. |
| Initial fixture | F-B; live registered supervisor and controlled Docker-wrapper group; real Docker action completed at a recorded post-forward gate. TERM-responsive owned helper keeps the wrapper alive until termination is observed. |
| CLI/action | Send SIGINT via pidfd to the supervisor only, not terminal broadcast/Ctrl+C. |
| Fault injection | Registered live wrapper/helper group with deterministic TERM exit; raw failure markers on child stderr test suppression. Genuine Docker ran unchanged before the gate. |
| Expected outcome | Supervisor targets only its own live child group with TERM; public CLI exit 1 `BLOCKED` `INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED`; no automatic rollback. |
| Receipt/fence | Indeterminate receipt and fence after parent receives report; do not require this if parent was separately lost (not this case). |
| Docker | At most forwarded owned backend operation; no recovery up; actual state retained and verified independently. |
| Locks/processes | Held through signal delivery and observed group exit; freed only after relevant holders finish; foreign sentinel processes alive/unchanged. |
| Independent evidence | E0–E4, signal target identity, group membership, TERM observation, no early successful flock probe, exact result code/fence. |
| Cleanup/preservation | P2 after helpers drain. |
| Unattended | CONDITIONAL approved signal run; preservation boundary stops further mutations. |
| Risk | HIGH. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U mocked SIGINT/timer/close ordering; no real signal/FD/public-CLI observation. |

### 19 — P2B-19: supervisor SIGTERM

| Required field | Specification |
|---|---|
| Threat | SIGTERM differs from SIGINT, repeated signals redirect escalation, or successful child work masks cancellation. |
| Implementation | `onTerm`, `terminate`, `finish`, `mutationProcess`; activate uncertainty handling. |
| Initial fixture | Independent F-B with registered live wrapper/helper at post-real-Docker gate, helper acknowledges TERM then exits after a bounded delay shorter than grace. |
| CLI/action | Send SIGTERM to supervisor via pidfd; after TERM acknowledgement send a second SIGTERM to the same still-live registered supervisor. |
| Fault injection | Controlled short TERM delay; no kernel uninterruptible sleep or host-wide signals. |
| Expected outcome | One cancellation policy, no new unrelated group target; exit 1 sanitized indeterminate BLOCKED, no automatic restore even if the earlier daemon operation succeeded. |
| Receipt/fence | Indeterminate receipt/fence retained. |
| Docker | Forwarded command's actual state retained; no additional candidate/baseline command. |
| Locks/processes | Both locks remain contended through the deliberate exit delay; observe actual group drain before release; foreign sentinels unaffected. |
| Independent evidence | E0–E4, repeated-signal timeline, TERM receipt from helper, positive lock-retention interval and terminal process records. |
| Cleanup/preservation | P2. |
| Unattended | CONDITIONAL signal approval. |
| Risk | HIGH. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U mocked SIGTERM and duplicate-signal policy, not Linux kernel behavior. |

### 20 — P2B-20: real command timeout and process-group escalation

| Required field | Specification |
|---|---|
| Threat | Outer harness deadline unlocks early, KILL is treated as exit proof, or a timeout signals unrelated groups. |
| Implementation | `up` passes 120000; `mutationProcess` has no outer timeout; `supervise` timer/TERM/KILL/close logic. |
| Initial fixture | Fresh F-B; actual Docker command has completed at post-forward gate. Owned wrapper and same-group helper deliberately remain alive and ignore TERM, with independent bounded emergency self-exit beyond the expected escalation window. |
| CLI/action | Approved activate; leave the production 120-second supervisor timer unchanged. Observe TERM at deadline and KILL no earlier than the following 5-second grace. |
| Fault injection | Scoped registered wrapper group only; no modification of production timer/dependencies, Docker daemon, host processes or kernel scheduling. |
| Expected outcome | Exit 1 sanitized indeterminate BLOCKED, never successful/automatically rolled back. A measured signal-send without observed child/group exit is insufficient. |
| Receipt/fence | Indeterminate receipt/fence retained after result; if group does not exit, keep original in-progress/pre-final state and classify inconclusive with P2. |
| Docker | No second up; inspect real terminal application/infrastructure state separately. |
| Locks/processes | Held across deadline, TERM grace and actual exit. No outer `timeout` command may kill/unlock the supervisor. Only owned group loses processes; sentinels remain. |
| Independent evidence | E0–E4; monotonic spawn/deadline/TERM/KILL/close timeline, start identities, cgroup membership, flock probes during all intervals. Timer scheduling may be later under load, never accepted earlier; observation loss is inconclusive. |
| Cleanup/preservation | P2; a helper's self-exit is a declared fixture event, not recovery or proof of KILL delivery. |
| Unattended | CONDITIONAL approved deadline/group fault; fail closed if safe ownership support is missing. |
| Risk | HIGH. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U synthetic timeout/escalation callbacks. R's synchronous adapter timeout does not exercise this supervisor. |

### 21 — P2B-21: leader reaped, plugin-style group survives

| Required field | Specification |
|---|---|
| Threat | Supervisor unlocks after leader exit or signals a reaped/reused group identifier while a descendant remains. |
| Implementation | `supervise`: `childClosed`, `groupAlive`, `groupTimer`, `terminate` guard after leader close. |
| Initial fixture | F-B, post-real-Docker gate; wrapper forks a registered same-PGID cooperative helper, closes its own output pipes, then exits 0 while helper stays alive for a bounded 20–30 seconds. Helper's stdio cannot keep `close` artificially pending. |
| CLI/action | Observe real leader close and positive live-group evidence; send SIGTERM to registered supervisor after leader reaping; observe that the descendant is not signaled through the obsolete group target. Let helper self-exit. |
| Fault injection | Controlled plugin-style descendant with finite self-expiry and inherited locks. This is not proof that the installed Compose plugin naturally behaves this way. |
| Expected outcome | Supervisor stays alive and fail-closed while group lives, then reports indeterminate (`process-group-remains` internally), not completed exit 0. CLI reports reconciliation-required BLOCKED; no automatic rollback. |
| Receipt/fence | In-progress/pre-final while waiting, then indeterminate receipt/fence if parent receives result. |
| Docker | At most already-forwarded backend command; no new commands during the unresolved-group interval. |
| Locks/processes | Both flocks contended even if the descendant closes its own copies, because supervisor retains originals. Observe leader reaped separately from helper alive. No post-reap group signal from supervisor. |
| Independent evidence | E0–E4, actual close barrier, distinct leader/helper start identities, group existence and signal observations, lock probes across wait. |
| Cleanup/preservation | P2. A genuine unkillable D-state process is **NOT EXECUTABLE safely/deterministically** here; do not freeze devices/kernel or force actual PID reuse. Bounded cooperative group exercises conservative waiting; unkillable/escaped-group limitations remain explicit. |
| Unattended | CONDITIONAL for bounded cooperative case; actual unkillable-kernel case excluded, not falsely PASS. |
| Risk | HIGH. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U mocked `groupAlive` survivor test, no real process group/FD observation. |

### 22 — P2B-22: durable in-progress fence after interrupted mutation

| Required field | Specification |
|---|---|
| Threat | Parent/supervisor loss removes the safety journal, or an empty receipt/PID absence is treated as permission to recover. |
| Implementation | `up` → `fence` → `writePrivateJson` fsync before spawn; `requireSettled`; `finishFence` token policy. |
| Initial fixture | Fresh F-B with a pre-forward mutation gate: original locks acquired, activating receipt written, in-progress fence durably observable before any forwarding. Registered children have finite cooperative self-exit. |
| CLI/action | Observe fence before real mutation forwarding; terminate owned operator and supervisor via pidfds, release only the registered test helper's gate to its declared no-forward exit. Restart observation/new CLI processes without editing journal. Run case 23 denial probes on this retained fixture. |
| Fault injection | Crash before forwarding after journal creation; action ledger proves no Docker up was forwarded. This isolates journal/crash behavior from cases 16/17's live real command. |
| Expected outcome | No successful CLI result; file remains through process restart even once original PIDs/OS locks are gone. No automated rollback/recovery. |
| Receipt/fence | Pre-final activating receipt and identical in-progress fence/token survive. Missing receipt in a separately synthetic journal-only denial variant belongs to 23. |
| Docker | Baseline unchanged in this pre-forward crash case; mutation uncertainty still cannot be cleared automatically by the harness. |
| Locks/processes | Registered owners drain naturally; free original locks after drain do not authorize a new operation. Do not intentionally signal a process before identity is established. |
| Independent evidence | E0–E4; journal fsync-before-spawn/forward barrier evidence, file mode/hash/inode and reopened content, process restarts plus denial probes. A runtime read alone is not a power-loss durability proof. |
| Cleanup/preservation | P2; optional host-restart leg is MANUAL on the approved disposable VM, separately approved checkpoint/power action, fresh host/daemon approval after boot, no cleanup/retry before revalidation. |
| Unattended | CONDITIONAL process-crash leg; host restart is MANUAL and not inferred from it. |
| Risk | HIGH. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M in-progress-before-up and retained fence tests; no real process-crash or host-reboot acceptance artifacts. |

### 23 — P2B-23: unresolved fence denies new operations

| Required field | Specification |
|---|---|
| Threat | Another release ID/state directory, missing receipt or unlocked flock bypasses the durable project fence. |
| Implementation | `requireSettled` in `plan` and `rollback`; activation invokes plan under locks. |
| Initial fixture | Retained 22 fixture after owned process drain, same original lock paths/inodes, fence unchanged. Independent negative variant uses a newly generated fixture with a private syntactically minimal existing fence, no receipt and no holder. |
| CLI/action | Public plan, activate with a syntactically valid token, and rollback for both original M and a valid separate releaseId/receipt directory sharing the **same** locks/project. No changing locks to bypass fence. |
| Fault injection | Existing unresolved file; denied-operation shim disallows any mutation forwarding if SUT regresses. Such an attempted forward is a FAIL, not a successful SUT rejection. |
| Expected outcome | All exit 1 `BLOCKED` `INDETERMINATE_OPERATION_RECONCILIATION_REQUIRED` after OS locks are free. While a holder still lives, LOCK_BLOCKED on mutations is not sufficient fence evidence: repeat only after known drain without modifying fence. |
| Receipt/fence | Original files remain unchanged; no new release receipt; no archive/unlink/rewrite of fence. |
| Docker | No deployment mutations or further daemon work from the probes. |
| Locks/processes | Probes may acquire/release original locks; no supervisor or child group. No test deletes a fence to prove a later success. |
| Independent evidence | E0–E4 per invocation, unchanged journal hash/token, cross-release rejection, free-flock prerequisite and zero forwarding attempts. |
| Cleanup/preservation | P2; this is the only allowed follow-on denial group after 22, not recovery. |
| Unattended | YES for bounded denial assertions; run ends preserved. |
| Risk | LOW once ownership and no-forward guard are established. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M uncertain fence blocks same/different release plan/activate/rollback; no public Linux CLI journal restart test. |

### 24 — P2B-24: runtime, image and creator identity drift

| Required field | Specification |
|---|---|
| Threat | A fresh manifest fingerprint blesses non-equivalent runtime, wrong immutable image, or forged Compose creation evidence. |
| Implementation | `collect`, `verifyRuntimeService`, creator hash/version/working-directory checks; `verifyCreatorImage` and local Engine manifest evidence. |
| Initial fixture | Separate healthy F-B per variant, positive genuine 5.6.0 baseline first, no receipt/fence. Approved fault provisioning is restricted to this generated project. |
| CLI/action | a: `docker --context "$C" update --memory 256m --memory-swap 512m "$BACKEND_ID"` on the exact owned backend ID, then plan. b: recreate owned backend with another preapproved local image absent from M's allowed pair, then plan. c: create an otherwise runtime-equivalent owned baseline with one incorrect creator image/hash/version/working-directory label, record its actual new container fingerprint in M, then plan. Never edit a production container or weaken validator. |
| Fault injection | Real inspectable drift. Creator labels are immutable: c requires a separate deliberate fixture recreation from a reviewed synthetic create specification; it is not an imaginary label-update API. Its non-creator runtime/config must independently match the positive control. |
| Expected outcome | a: baseline runtime HostConfig rejection; b: `RUNTIME_IMAGE_DRIFT` at known-image check; c: `BASELINE_COMPOSE_IDENTITY` or `COMPOSE_CREATOR_EVIDENCE` for the chosen label, **not** an earlier unrelated runtime error. For 5.6.0, authentic image ID and platform-specific creator digest may legitimately differ. |
| Receipt/fence | No receipt/fence from rejected plan; activate denial may be additionally checked without forwarding. |
| Docker | Only logged harness fault actions; no SUT recreation, image acquisition, label repair or fallback to trusted tag spelling. |
| Locks/processes | Plan takes no locks; no mutation supervisor. All provisioning/fault children accounted for. |
| Independent evidence | E0–E4, positive/negative paired runtime snapshots, actual image ID plus independently GET-inspected manifest, correct intended rejection gate. Missing safe faithful creator fixture makes that variant NOT EXECUTABLE, not PASS through a generic error. |
| Cleanup/preservation | Retain evidence/drifted fixture, then only settled exact-ID stops; no automated reconciliation. |
| Unattended | YES only after reviewed owned-fault provisioning capability; otherwise affected variant is BLOCKED. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | U/M runtime mutations, forged creator labels/fingerprints and 5.6.0 identity negatives; C positive config hash compatibility; R positive real creator checks only. |

### 25 — P2B-25: stale receipt/unrelated replacement blocks rollback

| Required field | Specification |
|---|---|
| Threat | An old receipt adopts a newer same-project container simply because it uses an approved image/configuration. |
| Implementation | `readReceipt`, `verifyState` current records/known IDs, `restore` pre-mutation ownership check; `rollback` catch. |
| Initial fixture | Fresh A-B with valid active receipt; no fence. Preserve original receipt unchanged. |
| CLI/action | Harness deliberately recreates only owned backend via actual approved candidate Compose context outside the release CLI, producing a fresh same-image/same-config container; then invoke public rollback M with the stale receipt. |
| Fault injection | Explicit separately logged exact-scope replacement after settled activation; never patch receipt.currentIds to adopt it. |
| Expected outcome | Exit 1 `BLOCKED` `ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED`; no baseline up, despite approved image/valid creator evidence. |
| Receipt/fence | Rollback-failed receipt preserves stale owned current IDs; no new fence when rejection precedes up. Unrelated replacement ID is evidence, not permission to rewrite ownership. |
| Docker | Newer replacement remains; all other records unchanged; release tool does not stop/remove/recreate it or any infrastructure. |
| Locks/processes | Rollback takes/releases original locks; no mutation supervisor. |
| Independent evidence | E0–E4, prior receipt hash/current ID versus fresh container ID/StartedAt, matching image/config, no rollback command forwarded. |
| Cleanup/preservation | P3; retained fixture/new replacement is still test-owned but not receipt-owned. No automatic recovery/adoption. |
| Unattended | YES with explicit owned replacement fault approval. |
| Risk | MEDIUM. |
| Evidence status | PARTIALLY COVERED. |
| Existing evidence | M `stale receipt cannot roll back a newer unrelated container`; no supplied L replacement/rollback test. |

## 5. High-risk process, FD and daemon safety

### 5.1 Ownership and PID reuse

Do not use `pgrep`, names, a stale PID file, `killall`, `pkill`, negative arbitrary PGIDs, or mere ancestry after reparenting as authority to signal. A proposed launcher must register the child **before releasing its start barrier**, record Linux boot ID and `/proc/<pid>/stat` start ticks (parse the parenthesized command safely), executable identity, UID, PGID/SID and a uniquely delegated accounting cgroup where available. Maintain reparenting history, not just current PPID.

For destructive test signals, require a kernel pidfd acquired while the owned process is live and independently matched to the registry/handshake. Proposed small helper `owned-process.py` uses only preinstalled Python standard-library `os.pidfd_open` / `signal.pidfd_send_signal`; availability/permission is a preflight prerequisite, not an assumption that Ubuntu has them. No dependency is installed. If unavailable, signal cases are MANUAL/BLOCKED until an equally race-safe reviewed mechanism exists. A before/after start-time check alone leaves a check-to-kill reuse race and is insufficient. Normal Node child handles remain useful for waits/exit codes, not a substitute for that gate.

The harness sends signals only to individual registered processes via pidfd. Where a process-group escalation must be tested, the **production supervisor** is the subject making its own group calls; the controlled group must have a registered live leader and only test-owned members in the accounting scope. Include unrelated harness-owned sentinel processes outside the group and verify survival. Never attempt to force actual kernel PID/PGID reuse. If a member/owner escapes observation or a group is unexpectedly mixed, stop: preserve locks/fence and require manual investigation. No host daemon PID, system process, SSH service or foreign process is a signal target.

Native Docker may exec or spawn its Compose plugin, which can close inherited FDs or create another process group. Observe the actual hierarchy and descriptor behavior; source `stdio` options do not prove downstream retention. A descendant that calls `setsid` can evade the supervisor's original-group probe. Controlled same-group coverage does not establish safety for arbitrary escaping/untrusted plugins; if this occurs naturally, record a release-design limitation and block any broader claim rather than changing production validation in Stage 1.

### 5.2 Observing locks without releasing them

Read device/inode and FD flags for operator, supervisor, direct Docker, plugin and injected descendants; capture fdinfo lock information where permitted. Nonblocking `flock` probes open only the original approved files without truncating/replacing them, immediately release their **own** acquisition, and have bounded lifetimes. A failed probe plus observed inherited fdinfo is stronger evidence than a matching inode; `kcmp(KCMP_FILE)` may corroborate shared OFDs if already permitted, but never relax host security to enable it. Never call unlock on another inherited OFD, delete a lock path, alter modes, or substitute another backup lock.

Require positive observations while the gate is held: original lock contention after parent loss, and child/group still alive. Losing a proc entry or an observation interval is inconclusive. Where an exit is expected, combine owned wait/pidfd evidence, complete scope/group enumeration, zero outstanding forwarded commands, stable independently inspected Docker state and the receipt/fence. Even that combination is not automatic fence reconciliation authority.

### 5.3 Deadlines without optimistic unlock

Keep production deadlines unchanged: mutating command 120 s, TERM then default 5 s grace, group-remains polling 100 ms, ordinary read subprocess default 45 s, identity worker 20 s and local API request 4 s. These are per-command limits, not a single total CLI deadline. Proposed harness observation budgets: 60 s preflight/read-only phase, 300 s ordinary case, 420 s timeout case, bounded 30 s cooperative group hold. A slow production read can exceed a harness observation budget: then report inconclusive/BLOCKED, not a security success or justification to kill the supervisor. Capacity/load assumptions must be measured first.

Every owned gate has a monotonic absolute maximum and a safe declared expiry (pre-forward gates exit without forwarding; readiness gates restore only their own synthetic readiness control). A helper's scheduled exit must be distinguishable from signal-caused exit. The harness controller's deadline stops **new test mutations** and snapshots evidence; it does not close product lock FDs, kill a safety supervisor, delete a fence, retry/rollback an uncertain request, or stop uncertain containers. A detached observer can outlive the UI while the foreground controller returns a bounded incomplete report.

Do not create unkillable D-state processes, exhaust kernel resources, freeze the Docker daemon, break its socket, or use forced group/PID reuse as a fault. These are unsafe/non-deterministic here. Manual disposable-VM failure studies are separate, with retained disk evidence and fresh approvals.

### 5.4 Journal/crash and session lifecycle

Run the later campaign worker detached from SSH with stdio redirected to its private artifact files and an external owner/start handshake; do not let Ctrl+C broadcast to the product group. A controller Ctrl+C requests cancellation of future tests, journals partial state, leaves product safety processes alone and returns BLOCKED/NOT EXECUTED for unfinished assertions. Only cases explicitly testing supervisor signals may deliver them.

SSH disconnect must not kill the detached worker/supervisor. If detachment cannot be established, refuse high-risk tests. On host restart, OS flocks can disappear while daemon work and the fsynced fence require reconciliation. A resumed harness is observation/report-only by default: verify a fresh boot/host/daemon identity, discover retained journals read-only, mark interrupted cases inconclusive, and never launch recovery automatically. A reboot/power-loss assertion requires a separately approved manual VM action and real after-boot evidence; process-restart evidence must not be mislabeled reboot durability.

## 6. Proposed Stage 2 harness architecture (not implemented)

Use Node 22 built-ins and `node:test`; no new test framework. Small modules under a new `server/scripts/release-linux-acceptance/` directory:

| Proposed file | Responsibility |
|---|---|
| `main.cjs` | Parse strict proposed harness CLI; review/run selection, host/image/fault approvals, detached campaign orchestration and bounded reporting. Never expose a production fence-clear/recovery action. |
| `preflight.cjs` | Fail-closed host/socket/daemon/config/image/path/network/resource verification. Read-only dry preflight supported; no Docker/context mutation before all gates succeed. |
| `fixtures.cjs` | Private canonical synthetic five-file fixtures/manifests, positive checkpoint, immutable input ledger and per-scenario namespace; real local provisioning only after approval. Do not import `test-release-docker.cjs` (it has top-level Docker access and runs main). |
| `ownership.cjs` | Process and resource ownership ledger, ready barriers, cgroup/boot/start identities, fdinfo/flock observation, pidfd-helper protocol. No arbitrary PID API. |
| `owned-process.py` | Minimal standard-library pidfd launcher/signaler/peer identity helper; strict token/registry checks, no network, shell evaluation, wildcard/group kill, package installation or privileged security changes. |
| `docker-gate.cjs` | Scenario-local executable shim with immutable real binary path; exact argv allowlist, inherited FDs, bounded cooperative faults and no-forward guard; no fake approval, lock or successful Docker response. |
| `observe.cjs` | Independent secure snapshots/events, route/canary checks, receipt/fence checkpoints, exact-ID isolation comparison and deterministic assertions. |
| `scenarios.cjs` | Declarative definitions for the 25 IDs and their required variants/phase barriers/expected codes and evidence. No silent shared fixture state except declared 22→23 group. |
| `report.cjs` | Private JSON/JSONL evidence and sanitized Markdown/terminal summary, merge independently verified case runs, honest incomplete counts. |
| `self.test.cjs` | Safety tests of the harness with deliberately forbidden targets/paths/PIDs/actions; separate from release-tool acceptance. |

Optional Bash entry point `deploy/private-alpha/tests/release-linux-acceptance.sh` should only exec the strict Node CLI, mirroring existing conventions. Add a short link to this design/workflow in Stage 2 only; Stage 1 changes this document alone. All proposed names/flags/protocols are a design, not undocumented existing interfaces.

### 6.1 Proposed CLI and approvals

Example **future** interface:

```text
node server/scripts/release-linux-acceptance/main.cjs --preflight-only \
  --host-approval /etc/hoi4-release-acceptance/host.json \
  --expect-host <approved-host-fingerprint> \
  --expect-daemon a925cc02-3bbc-46e1-937e-77de46c180a2 \
  --expect-endpoint unix:///var/run/docker.sock \
  --image-approval /home/tester/acceptance-inputs/images.json

node server/scripts/release-linux-acceptance/main.cjs --run --all \
  <same explicit identity arguments> --approve-disposable-host \
  --approve-fixture-provisioning --approve-release-activate --approve-release-rollback

node server/scripts/release-linux-acceptance/main.cjs --run --select P2B-20 \
  <same explicit identity arguments> <same operation approvals> \
  --approve-owned-process-signals --approve-controlled-faults
```

Unknown/duplicate flags, empty/abbreviated identities, arbitrary `--project`, arbitrary receipt/lock output paths, arbitrary signal PID/PGID, user-selected executable/shell strings, `--clear-fence`, `--recover`, implicit image acquisition and unrestricted cleanup must be rejected. Roots come from the approved host record, not unchecked path flags. Selection accepts only declared scenario IDs and explicit required variants. An execution-class approval is scoped to the selected run, not reused for another host or action. Case 11's image deletion and case 22's host power action remain manual, out of the harness's automatic action set.

Exit statuses proposed for the harness: 0 only for fully verified selected cases with complete isolation evidence; 1 for assertion FAIL; 2 for BLOCKED/NOT EXECUTED/incomplete prerequisites or evidence. Retained expected fences are explicitly reported even when an individual expected-denial assertion passes. A suite cannot return global PASS with required manual variants, missing observations or unrun cases.

### 6.2 Fail-closed environmental preflight

Before **any** Docker mutation, independently establish all of the following and capture E0:

1. Explicit approval of the disposable Hyper-V VM `hoi4-release-acceptance`, native Linux x86_64, dedicated disk, user `tester`. Obtain an integrity-protected root-owned host approval record through the trusted Hyper-V console/out-of-band operator channel: approved VM ID/DMI product UUID mapping, machine-ID hash, disk/filesystem identity, pinned SSH host-key fingerprint, allowed UID/root paths and resource budget. This record contains no credentials; a root-owned 0644 file beneath root-owned nonwritable ancestors can be read by tester without granting tester permission to change approval. Generated private run files remain 0600/0700. Names, a changing Default Switch IP, a self-written marker or `/etc/os-release` alone are insufficient. No network discovery or contact with production `62.83.9.235`; no remote Docker endpoint. Stage 1 never connects to this VM.
2. Locally compare kernel/OS/architecture and stable machine/disk identity with that record. Expected Ubuntu Server 26.04.1, Docker Engine 29.9.1, Compose 5.6.0, Node 22 are **operator-provided targets, not Stage 1 verified installations**. Record actual versions and reject unsupported or unapproved changes. Verify only necessary existing utilities; no auto-install.
3. Start from a minimal environment: fixed approved PATH and executable/plugin hashes; no `NODE_OPTIONS`, loader/preload hooks, `BASH_ENV`, `ENV`, `LD_*`, proxy or ambient Docker/Compose/application overrides. Use an explicitly approved private Docker configuration/context (`default` only when independently verified). Production sanitization is additional defense, not a replacement for this harness boundary.
4. Compare actual context endpoint with exact approved `unix:///var/run/docker.sock`; resolve its trusted root-owned `/var/run`→`/run` alias to the approved real Unix socket, verify socket type/owner/mode/device/inode and reject arbitrary symlink/remote substitutions. This fixed socket alias exception does **not** permit symlinks in fixture/manifest/lock paths. Independently GET local Engine info and compare with explicit Docker CLI info before/after; daemon must be Linux with ID `a925cc02-3bbc-46e1-937e-77de46c180a2`. Never trust `DOCKER_HOST`, current context name or hostname alone. Recheck target before each mutation and on any reconnection.
5. Atomically reserve a fresh run/project, require unused labels **and names** across all daemon containers/networks/volumes; deny retained rehearsal projects/roots and any pre-existing manifest. No adoption. Acquire a separate harness allocation mutex to serialize its own network/name allocation; this does not replace the tested product locks.
6. Inventory every Docker network/IPAM allocation and host routes, including specific VPN/bridge/static routes and IPv6 behavior. A default catch-all route is not itself an allocated conflicting subnet; reject overlap with actual allocations/specific routes, not all private space merely because a default route exists. Allocate disjoint explicit private subnets only within the approved pool; recheck before creation. A random prefix or absence of a project label does not prove no address conflict. Reject unavailable/ambiguous inventory or exhausted pools; never delete networks to obtain space. Verify resulting actual IDs, routes/memberships and no default/external resource adoption.
7. Independently inspect **all** locally pre-existing approved fixture image IDs, their OS/architecture, relevant Config/full Config hashes, distinct content IDs, and the 5.6.0 manifest-identity evidence. Approval binds full immutable IDs, not mutable names like `node:22-alpine` or `save-tracker-backend-test`. Refuse changed inherited defaults even if Compose overrides some fields. Missing approvals/images block; do not pull/build/load or invent digest/source provenance. Case 11 requires separately approved unique per-case old image ownership, otherwise MANUAL/NOT EXECUTABLE.
8. Verify R confinement, private state files/ancestors and lock inodes; inspect the full rendered Compose model for explicit owned names, local bind targets, no external networks/volumes, no host publishing, privileged/host PID/network modes, Docker socket mount or real secrets. Confirm every read/write/receipt/control/archive path and helper endpoint maps to its ledger. Harness fixtures never use the runbook's production `/srv`, `/var/backups`, source env, customer saves or PostgreSQL.
9. Snapshot all existing resources for E4, including stopped retained projects. Measure available memory, disk/inodes, process/cgroup/proc access and permitted utilities. The given VM has only 4 vCPU/4 GB RAM: run serially, stop only settled fixtures under P1, reserve disk/network budget for retained failures. Never consume unbounded containers, output, event buffers or descendants. No modification of daemon/system configuration to make a gate pass.
10. Verify helper/gate ready protocol, monotonic deadlines, expected no-forward expiry, pidfd capabilities for selected signal cases and independent observation access. Missing ownership visibility, insufficient budget, unsupported plugin/Engine evidence or unknown assumptions means BLOCKED **before mutation** for affected cases, not SKIP/PASS.

Preflight no-mutation tests must also prove the failure path itself does not provision/stop anything. Reverify mutable environment/target/ownership facts at action boundaries; a single early pass is insufficient against later context/socket/input drift. Trust is bounded by the dedicated host and trusted operator/root; an administrator with Docker privileges can defeat cooperative locks. Do not claim the harness prevents a malicious root or proves production security.

### 6.3 Artifacts, assertions and safe cleanup

Write an exclusive 0700 run ledger, fsynced JSONL phase events and atomic 0600 result files beneath R. Record argv as arrays, not executable shell strings. Capture exact source/fixture/binary hashes; distinguish setup, fault, SUT and observation actions. Persist intent **before** provisioning/forwarding/signaling. No raw credentials or actual customer data exist in these fixtures; nonetheless keep raw inspect/config and control tokens private and use synthetic secret canaries for leak assertions.

Proposed machine-readable case record:

```json
{
  "schemaVersion": 1,
  "scenarioId": "P2B-20",
  "runId": "<full-random-id>",
  "baselineHead": "5884dd645a80f1c76ed652bff698296cc8253f6e",
  "status": "NOT EXECUTED",
  "evidenceLevel": "L_REQUIRED",
  "executionClass": "CONTROLLED_DEADLINE",
  "variants": [],
  "assertions": [],
  "artifacts": [],
  "retainedFence": null,
  "manualReconciliationRequired": false,
  "unrelatedResourceDiffs": [],
  "reasonCode": "DESIGN_ONLY"
}
```

Actual result enums are `PASS`, `FAIL`, `BLOCKED`, `NOT EXECUTED`. `MANUAL`/`NOT EXECUTABLE` describe execution capability and must map to an honest incomplete result until actual evidence exists. Unsupported/missing prerequisites are not product failures; an observed wrong product behavior is FAIL. Missing evidence after starting an operation is inconclusive/BLOCKED with `manualReconciliationRequired` when appropriate, not an invented known failure. The human summary shows all 25 rows, variants, missing evidence, preserved resources/fences and safe next action.

Mandatory E4 output cases include malformed manifest canaries, child raw-stderr canaries, unexpected command arguments, successful automatic rollback exit 1, truncated/missing reports and direct/group signal paths. Public error codes/field names must be from the inspected production reporter, no raw stack/config leakage. Scan receipts too; protected raw evidence may include only synthetic values and is never printed by the report.

For resource isolation compare global before/after sets, stable configuration/lifecycle metadata and full endpoint memberships; reject every unexplained diff even if outside the selected project's label. Verify all fixture volume canaries and unchanged Caddy policy. Metadata does not establish arbitrary foreign-volume content integrity; claim only observed identities/metadata/events and lack of foreign action authority. An independent observer must not reuse the same filtering bug as the action adapter. Event gaps, foreign concurrent changes or missing inspect permissions prevent an isolation PASS.

Default teardown is P1 or preservation, never broad deletion. Networks/volumes/images/files remain for review; automatic container replacement is only the explicitly tested service-scoped release/fault action. No global prune/down/image force delete. An unresolved fence is **never** automatically deleted, archived, ignored by changing locks, or made eligible for cleanup. Separate recovery approval must establish no outstanding daemon action and hold both original locks before reconciliation; that procedure is outside this harness.

## 7. Harness self-test acceptance (distinct from release acceptance)

Use `node:test` against decision/action boundaries with no daemon mutation, plus confined real-Linux process/file tests after their own approvals. A mock refusing an action is evidence of the harness gate only, never a PASS for the release CLI. Required self-tests:

| Gate/property | Required negative and positive controls |
|---|---|
| Host identity | Wrong machine/disk/UID/OS/architecture, copied approval file, VM name without identity, historical IP and missing approval rejected; matched out-of-band record accepted. |
| Docker target | Wrong daemon ID, tcp/ssh/http/npipe/non-socket endpoint, ambient DOCKER_HOST/context override, changed socket or daemon mid-check rejected before forwarding any mutation. Genuine approved Unix alias/identity accepted. |
| Project/resources | Forced UUID collision with a stopped container, partial network/volume or colliding name rejected; retained `hoi4-release-test-fe1fbc24` can never be adopted/stopped; action by label alone rejected. |
| Networks | Conflict with any existing subnet/host route, exhausted pool, changed inventory before create and incomplete IPv6 inventory rejected; explicit disjoint approved allocation accepted. |
| Images | Mutable name approval, unknown/missing ID, wrong platform, altered Config/labels/health defaults, ambiguous 5.6.0 manifest or changed binary/plugin denied; approved content-distinct/config-equal local images accepted. |
| Paths/state | Traversal, symlink/hardlink, foreign owner, writable ancestors, production paths, external Compose resources, malicious mount, swapped lock inode, reused state directory and unexpected output location refused. Atomic private generation accepted. |
| Process ownership | Attempt to signal harness controller itself, an unrelated sentinel/system/daemon PID, mixed group, stale boot/start record, wrong helper token, reparented unregistered PID, closed/reused pidfd or missing observation denied. Registered pidfd target accepted; sentinels must survive every signal test. No real forced PID-reuse stress. |
| Fences/locks | Any cleanup/retry/"resume" with in-progress, indeterminate, malformed or foreign-token fence denied. Test no unlink/archive/unlock and no substitution of lock path/inode. P2 preservation works when coordinator exits or times out. |
| Action adapter | Unexpected argv, whole-stack up, external names, pull/build/load/down/prune, docker daemon control, Docker-socket mount and arbitrary shell string denied. Fault shim cannot synthesize valid approval/result. Production entry-point/source hashes remain unchanged. |
| Isolation | Deliberate owned sentinel drift outside project label is detected by the independent oracle; action allowlist never mutates foreign resources; incomplete/event-gap snapshots cannot pass. |
| Reporting/durability | Missing child exit, lost supervisor result, gate expiry, partial artifact write, Ctrl+C/SSH-like controller loss and manual pending cases report incomplete; artifacts fsync/reopen; synthetic secrets absent from public output/receipts. A required variant missing prevents parent PASS and global PASS. |
| Deadlines/capacity | Budget expiry returns bounded incomplete status while product safety locks/process remain intact; no unconditional kill in test-runner finalizers; resource pressure blocks new fixtures instead of pruning. |

Also require mutation-denial counting: every self-test rejected at preflight must have **zero** daemon-mutating adapter calls. For signal/FD helpers, failure to obtain authoritative ownership is a rejection, not a request to run privileged broad commands.

## 8. Execution order, independence and completion

Order Stage 2 work and runs conservatively:

1. Finish/review harness self-tests; capture immutable source/input approvals and preflight-only report. Confirm test enumeration from exact commands/reports, not a total alone.
2. Execute ordinary isolated cases 01–07, 13–15, then 08–10 and 24. Each new case provisions its own F/A checkpoint; stop settled owned fixtures under P1 to stay within 4 GB. No test inherits an older receipt/container from a previous case.
3. Execute retained-precondition cases 11, 12 and 25 as separate preserved runs; case 11 requires the extra manual image preparation/action. A blocked manual case is visible in the complete report, not silently skipped.
4. Run high-risk 16–21 individually with explicit process-fault approvals and capacity/ownership preflight. An expected or unexpected persistent fence stops the campaign's further mutations under P2. Collect/retain each run; an operator must separately authorize subsequent independent work after verifying the host is quiescent. A new project is never used as a way to retry/recover a fenced project.
5. Run declared 22→23 evidence group: distinct crash-persistence and denial assertions/results sharing only the deliberately retained fenced fixture. Denial probes cannot forward mutations. Optional manual reboot leg needs renewed identity approval; no automatic fence recovery.
6. Merge protected per-run reports only when source, host/daemon/image/input versions and required variant identities match the campaign approval. Conflicting or missing runs remain incomplete. Manual observations need concrete artifacts/operator action records, not an unsigned checkbox PASS.

`--select P2B-03` or another ID always creates a new fixture and its own prerequisites. Selecting 23 alone must either create its explicit synthetic journal-only variant or require an explicitly approved/read-only retained-22 evidence reference; it cannot accept an arbitrary filesystem path or project to mutate. `--all` is a **campaign**, not permission to power through safety boundaries: it lists all 25, executes eligible ordered cases, then stops at a manual prerequisite or unresolved fence and reports the rest NOT EXECUTED. Completing the entire suite therefore requires the separately authorized segments above; it is not promised as one unattended invocation. Report-only merge/resume never launches recovery or mutations automatically.

Phase 2B completion requires:

- All 25 required scenarios and mandatory variants have actual L evidence and independent E0–E4 assertions, not U/M/R substitutions. Manual case 11 must have a real safe image-loss run or remain incomplete. A controlled wrapper must be disclosed, with uninstrumented positive and native FD legs retained.
- Harness safety self-tests pass; target/image/resource/process ownership gates and preservation behavior are reviewed. Source and environment match the approved campaign, otherwise rerun affected cases.
- No unexplained foreign resource change, raw secret leak, unowned signal, optimistic unlock, attempted automatic fence deletion or unsafe recovery. Such behavior fails acceptance regardless of successful application routes.
- Expected retained fences/resources are inventoried and access-controlled with a separately approved manual reconciliation plan; success of a test never authorizes clearing them. Ongoing indeterminate daemon work or an unobserved descendant prevents completion.
- Known excluded extensions (actual unkillable kernel states, forced PID reuse, host power-loss variant unless executed) remain explicit limitations; do not expand the acceptance claim to production crash/power-loss safety or production HTTPS/auth/schema/source provenance.

## 9. Remaining uncertainties and Stage 2 implementation steps

Open decisions, not verified facts:

- Obtain the historical Windows command/raw test report to confirm whether its 116 includes C; the inspected registration sets explain the arithmetic only.
- Reverify the VM's actual kernel/OS/Engine/Compose/Node versions, current SSH identity, socket mapping, daemon ID and disk isolation through approved out-of-band identity. No historical IP is proof. Stage 1 has no VM access/evidence.
- Confirm preinstalled pidfd-capable Python, `/proc`/fdinfo visibility, cgroup accounting/delegation, helper peer-credential protocol and whether native Docker/Compose preserve FD 3/4 or change session/group. Refuse unsafe fallbacks or automatic security changes.
- Approve immutable local fixture images/config hashes and bounded readiness behavior. The existing generic image pair may be suitable for ordinary cases but is not evidence of a safe unique disposable baseline image for 11. Do not remove shared images.
- Review faithful real creator-label corruption fixtures for 24; generic validation failure cannot prove creator checking if runtime equivalence failed earlier.
- Select a conflict-free private address pool, disk/memory/process/artifact budgets and timeout tolerances for the 4 GB VM. Retaining failures can make later cases BLOCKED; no pruning is an acceptable remedy.
- Decide whether the optional manual host-restart/power-loss leg is required for a broader claim. Process-crash tests alone cannot settle it, and the current backup ignores operation fences after OS lock loss.
- Resolve any actual escaping-plugin, missing inherited-FD or ambiguous daemon-completion finding through separate release-system review. Do not weaken verification or silently redefine a failing assertion to finish the harness.

Manageable Stage 2 implementation sequence:

1. Implement strict CLI/report schema and **non-mutating** preflight/action-denial self-tests; review host approval format, immutable identities and path confinement.
2. Implement process/resource ledgers and passive independent observers; prove pidfd safety, correct lock probes and bounded artifact collection using only confined synthetic processes/files.
3. Add approved real fixture creation and healthy positive checkpoint. Verify no real DB, published ports, external resources, acquisition or unsafe image defaults. Review code before enabling mutations.
4. Add ordinary public-CLI cases 01–07 and lock contention 13/14; verify uninstrumented real behavior and E4 isolation first.
5. Add narrow gated readiness faults/concurrency, 08–10/15 and identity/receipt cases 24/25. Test every no-forward guard and exact failure code with positive controls.
6. Add separately approved missing-input cases 11/12 and preservation/reporting. Keep image deletion manual and reject unsafe environments.
7. Add owned process faults 16–22 without changing production supervisor deadlines or substituting lock adapters; run 23's denial assertions against retained journals. Review every unknown observation as incomplete.
8. Conduct the segmented Linux campaign with independent artifact review, reconcile test counts and document limitations. Only then evaluate Phase 2B completion; any release-implementation defect becomes a separate task.

## 10. Stage 1 change/check record

Only `docs/release-phase-2b-linux-acceptance.md` is created. No release implementation, tests, dependencies, environment, Docker resource, VM or other worktree is modified. No commits, pushes, deployments, migrations, SSH or Docker commands are run in Stage 1.

Checks: Git branch/HEAD/tracked-file/clean-baseline verification; source/docs/test inspection; read-only test-registration enumeration without invoking callbacks, fixtures, I/O or subprocess test bodies; Markdown structure/scenario/evidence-count/source-reference/whitespace checks and final Git diff inspection. These checks establish document/source consistency, **not** 115/116 tests passing in this session or real Linux acceptance.

**Stage 1 complete. Harness implementation and real Linux CLI acceptance remain pending.**
