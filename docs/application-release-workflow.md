# Image-only private-alpha application releases

This is **not initial infrastructure provisioning**, image acquisition, schema
migration, proxy removal, or backup installation. The tool changes only explicitly
approved `backend`/`frontend` containers on an already initialized Linux Docker
host. Edge, PostgreSQL, the existing exited migration container, networks and
volumes must retain their identities. No production operation is authorized by
this document. Never execute the untracked legacy production deployment script.

## Separate stages and prerequisites

1. **Prepare images elsewhere:** test a clean, explicit source revision, build on
   an approved machine, record source/operations revisions and platform, and retain
   old/new content-addressed images. Image transfer/loading needs separate operator
   approval. Activation never acquires images. Current production commit-looking
   image tags have **not** independently established source provenance; recording
   a revision in a manifest is an operator attestation, not cryptographic proof.
2. **Prepare protected configuration:** an operator snapshots the approved context
   into a release directory outside the checkout. Preserve the private environment
   and customized Caddyfile; do not copy the tracked Basic Auth template over it.
   Do not update production Git as part of a release. Retain every file required
   by baseline and candidate configurations until the rollback window closes.
3. **Schema decision:** require `compatible-no-migrations`, a review-record ID and
   `rollbackCompatible: true`. Required/unknown schema changes block this tool.
   A separate approved migration procedure must establish compatibility first.
   The existing migration `status` command is not strictly read-only: it can create
   its metadata table. Exited migration-container timestamps prove no compatibility.
4. **Plan:** read-only configuration/runtime verification; obtain the approval
   fingerprint below. Review the manifest and plan, not just the word PLAN.
5. **Activate:** separately approved maintenance window; drain uploads/analysis,
   then recreate only changed application services. One backend means downtime is
   possible. Locks do not themselves prove user activity has drained.
6. **Accept / rollback:** verify HTTPS/API/SPA, existing authentication/CSRF and
   product behavior. A healthy container alone is not complete product acceptance.

Host requirements: Linux, Node.js 22+, Bash, `flock`, and a Compose version
supporting the existing overlay tags and `--wait`. Docker must use an explicitly
named **local** context (`unix://` or `npipe://` for read-only Windows planning).
Activation/rollback CLI refuses non-Linux hosts. Do not install prerequisites
automatically during activation.

## Manifest and exact five-file context

Start from `deploy/private-alpha/release-manifest.example.json`. It is deliberately
non-deployable: every `REPLACE_*` must be replaced from a reviewed checkpoint.
Never put passwords, tokens, allowlists or full effective configuration in it.
All paths must be absolute, canonical, existing regular files, without symlinks.

Both baseline and candidate contain exactly these roles, in order:

1. `base`: `docker-compose.yml`
2. `privateAlpha`: `docker-compose.private-alpha.yml`
3. `releaseBase`: existing earlier release override
4. `releaseImages`: protected previous/candidate image override
5. `proxy`: `docker-compose.private-alpha.proxy.yml` **last**

Only slot 4 may differ. The complete rendered configurations must otherwise be
identical except approved backend/frontend `image` fields. Immutable selections
are a retained repository digest (`repository@sha256:...`) or a full Docker image
ID (`sha256:...`), each checked against its expected local image ID and platform.
Mutable tags, missing images and implicit acquisition are rejected. Both current
and previous application images are checked even on rollback.

For the existing production bootstrap, separately prepare a **pinned copy** of
the fourth override outside the checkout. Preserve its admission/environment
settings and the first/second/third/fifth files. Resolve its backend/frontend tags
to the currently running immutable identities. This does not authorize editing
the live override or reconciling the historical migration image mismatch. Review
the normalized baseline against actual runtime before approval. No tool silently
generates or approves that baseline.

The manifest also records:

- Docker context, endpoint and daemon ID; explicit project/directory/env file;
- exact file hashes and canonical effective baseline/candidate configuration hashes;
- all five container IDs, image IDs, lifecycle records and configuration hashes;
- all three network IDs/fingerprints and every declared volume name/fingerprint;
- exact proxy allocation, `/32`, alias/upstream and private database membership;
- customized Caddyfile hash, adapted and active JSON configuration fingerprints;
- Basic Auth **disabled** (policy changes require a separate reviewed procedure);
- source revisions, schema decision, previous release/images, receipt directory;
- pre-existing deployment and **actual history-backup** lock paths.

Use canonical hash helpers from `server/scripts/verify-release-plan.cjs`, not a
pretty-printed JSON byte hash. `hash(object)`, `containerRecord(container)`,
`networkFingerprint(network)` and `volumeFingerprint(volume)` are exported.
During authorized preparation, pipe Docker/Compose JSON directly into a local
Node helper that prints only these records/hashes. Do not print full inspect or
Compose JSON or save it in an unprotected file. Caddy checks inspect the existing
edge using `caddy adapt` and its autosave JSON; they never reload it.

`plan` cannot attest that human-entered source or schema decisions are true.
Unknown evidence means do not approve. Configuration fingerprints include
secret-bearing configuration only as hashes; still keep the manifest private.

### Existing FeedGuard route

For a shared edge already serving FeedGuard, a reviewed schema-version-1 manifest
may set `security.allowFeedGuardRoute` to `true`. Omit it for the original
two-upstream policy. The opt-in is unavailable to the recovery compatibility
profile. It approves one existing static `feedguard-static:8080` proxy with a
single matcher set whose path list is exactly `["/feedguard/*"]`. An optional
host matcher in that set narrows access. Caddy applies its native path
normalization and case matching. A standard `handle_path` prefix strip is
accepted inside the matched route before the proxy.

Both adapted Caddy JSON and the edge autosave must pass the route policy and
match their independently recorded hashes. The opt-in requires plain static
proxies and supported host/path routing. Alternate match sets, broader paths,
dynamic upstreams, rewriters outside the FeedGuard route, and FeedGuard proxies
under error or response handlers are refused. Basic Auth, trusted proxy and
reverse-proxy header checks still apply to the full configuration.

If the existing `feedguard-static` container is attached to `proxy_link`, add
exactly one optional entry under `infrastructure` in the protected manifest.
The Caddy route approval is required but does not by itself approve network
membership.

```json
{
  "feedGuard": {
    "container": {
      "id": "REPLACE_FULL_CONTAINER_ID",
      "imageId": "sha256:REPLACE_IMAGE_ID",
      "configurationSha256": "REPLACE_SHA256",
      "startedAt": "REPLACE_STARTED_AT",
      "restartCount": 0,
      "status": "running",
      "exitCode": 0
    },
    "attachmentSha256": "REPLACE_SHA256"
  }
}
```

Derive this entry with `feedGuardRecord(containerInspect, proxyNetworkInspect)`,
exported by the verifier. Pass it the full-ID container inspect object and the
proxy network inspect object from the approved local daemon. Keep raw Docker
JSON private and use only the returned record in the manifest. Verify that
the container is named `feedguard-static`, runs outside the release Compose
project and is attached only to `proxy_link`.

The attachment fingerprint covers both Docker's container-side attachment and
network-side endpoint. The verifier checks the exact proxy member IDs and the
approved FeedGuard record before recreation and after each successful service
recreation during activation and rollback. The manifest binds that approval to
the plan and receipt. Any unexpected member, missing FeedGuard, replacement,
restart or reattachment fails closed. Omit `infrastructure.feedGuard` for the
original backend/edge proxy network.

1. Review and finalize the verifier change before building a new toolchain.
   Record the reviewed operations revision, the new verifier SHA-256 and the
   exact six script hashes and Node executable SHA-256. Use the authenticated
   installed bytes for unchanged dependencies, including the pinned
   `verify-trusted-proxy-compose.cjs`, or separately review replacement bytes.
   The scripts are `verify-release-plan.cjs`, `release-runtime.cjs`,
   `release-image-identity.cjs`, `release-compose-compatibility.cjs`,
   `release-docker-process.cjs` and `verify-trusted-proxy-compose.cjs`.
2. After separate authorization, stage those pinned bytes in a new,
   nonexisting root-owned toolchain directory outside the checkout. Use private
   `0700` directories, a `0500` Node executable, `0400` scripts and an empty
   root-controlled Docker configuration directory. Verify ownership, mode,
   canonical paths and single-link files, then run `sha256sum --strict --check`
   against the independently recorded pins from the destination. Stop on any
   mismatch. Retain the existing toolchain and trusted execution chain.
3. Obtain a new read-only snapshot outside the backup window. Review the
   current Caddyfile, route structure and proxy policy without logging full
   configs or secrets. Use `caddyPolicy(config, true)` from the new toolchain
   on both Caddy JSON models for the explicitly approved FeedGuard capture.
   Confirm the HoI4 routes still match the authenticated
   baseline and the only intended addition is the scoped FeedGuard route.
   Recheck all protected Compose inputs and effective model hashes, current
   container records and infrastructure, image availability, both lock
   identities, receipts and the sibling fence. Preserve the existing state
   paths and stop on drift or unresolved release state.
4. Assemble a new protected manifest with those fresh values and the existing
   reviewed image and migration decisions. Record the reviewed verifier
   revision in `sourceRevisions.operations`. Set `security.allowFeedGuardRoute`
   to `true` and record the freshly verified `caddyFile.sha256`,
   `adaptedConfigSha256` and `activeConfigSha256`. Validate against the pinned
   verifier. Use the new toolchain for a separately authorized preflight.
   This opt-in leaves the edge and FeedGuard outside the image-only release.

### Baseline must describe live runtime, not only approved files

For every authorized application service, planning and rollback compare the
baseline's effective image/Compose configuration against inspectable runtime:
environment, command/entrypoint, user/directory, health/stop settings, exposed and
published ports, mounts, network memberships/aliases, restart/logging, labels and
security/resource settings. A setting present in both proposed configurations but
absent from runtime is still drift. Values are compared internally, never logged.

The tool also recomputes Compose's creator service hash from resolved data using
the container's original image-reference spelling, then checks the creation
hash, Compose version, working directory and resolved image identity labels.
Only reference spelling is reconciled; immutable image IDs must still match.
This handles a protected baseline pinned to the same image that was originally
selected with a tag. Missing/mismatched creator evidence fails closed. It does not
authorize editing labels to force a match. The local Compose version must match
the creator (Docker Desktop's packaging suffix alone is ignored).

Creator image identity is version-specific: reviewed legacy Compose v2.40.2
records the inspected image ID; exactly v5.5.1 and v5.6.0 can record a
platform-specific runnable manifest digest instead. The verifier independently requests local Engine image
inspect with `manifests=true` (API >=1.48), **by the approved immutable image ID**,
and checks the unique available native-platform image manifest, not an arbitrary
registry/index digest or a container label alone. The actual container `.Image`
must still match the approved ID. Classic-store / older-API image-ID behavior
and the single locally-built manifest fallback are supported when independently
verifiable. Missing/ambiguous/unavailable evidence fails closed. There is no
network/registry lookup or image acquisition. Sources: Compose v5.5.1
[`images.go`](https://github.com/docker/compose/blob/v5.5.1/pkg/compose/images.go),
[`build.go`](https://github.com/docker/compose/blob/v5.5.1/pkg/compose/build.go) and v5.6.0
[`images.go`](https://github.com/docker/compose/blob/v5.6.0/pkg/compose/images.go)
and [`build.go`](https://github.com/docker/compose/blob/v5.6.0/pkg/compose/build.go).

The v5.5.1 annotated tag resolves to commit
`5f94fb0aa42a2cd1248c6e6c7fafb87546b9c8de`. The reviewed `images.go`,
`build.go`, and `hash.go` SHA-256 values are respectively
`0605217f661712ce3727d921aed59a5d014c838dd67ce330a0c8ca03d0905ae1`,
`ac96aafcf99c98724476714454a59ed21ae33e52103f537eb23c534a9b90b261`, and
`469cc49a2fce87d70356dee39a56d048bff80497a04f61e1b56ea46ed4406112`.
Native manifest selection is identical to v5.6.0: available image-kind entries
are selected by platform; attestations are excluded. The guard remains stricter
for ambiguous native matches. The existing independently verified classic-store
and old-API fallbacks are unchanged. Explicit service platforms remain unsupported.
ServiceHash in v5.5.1 hashes the trimmed service struct JSON; v5.6.0 freezes
top-level JSON key order. Continue delegating hash calculation to the exact
creator-matching CLI, never to a JavaScript reimplementation or another version.

This deliberately supports native Linux amd64 and arm64/v8 only, not emulated
images, explicit service `platform`, unreviewed newer Compose identity algorithms
or an Engine whose minimum API exceeds 1.56. The local API adapter accepts only
Unix sockets (Windows local named pipes for read-only checks/tests); it checks
daemon identity before and after inspection and bounds response size/time.
`DOCKER_API_VERSION` and `DOCKER_DEFAULT_PLATFORM` overrides are stripped rather
than silently changing the evidence algorithm. A missing historical creator API
override cannot be guessed. Do not edit labels to force acceptance.

Compose dependencies are not Docker runtime dependencies: their condition/restart
intent is checked against Compose's creator label, required dependencies must
exist, and `--no-deps` prevents startup. This does not attest dependency startup
history. Build instructions are never executed or used as source provenance.

An explicitly reviewed Compose 5.5.1 release can set `composeNoDeps` to
`{"version":"5.5.1","baseline":{}}`. A retained container created with a
single-service `up --no-deps` has a present, empty dependency label. Before
approving such a baseline container, obtain a trusted record of the scoped
creation. Add an entry under `baseline` for that service with its full
`containerId`, `dependsOnSha256` from `hash(runtimeModel(rendered).services[name].depends_on)`,
and an `evidence` identifier for that record. The empty label and the Compose
creator hash alone cannot establish that history. The receipt identifies later
containers created by this release's scoped operations. The verifier requires
the empty label for those identities and continues checking the full rendered
dependency graph, creator metadata and immutable images. Other containers
retain the ordinary exact dependency label check.

Unsupported critical Compose fields, anonymous image volumes, and unverified
daemon-default resource settings are refused, not assumed equivalent. This is a
conservative image-only subset, not a general Compose reconciliation engine.

### Explicit runtime metadata transitions

Without `runtimeEnvironmentChanges`, inherited image configuration must still
match exactly. The optional operational-manifest object may contain `backend`
and/or `frontend` only when those services are authorized for recreation.
Each entry contains `previousImageId`, `imageId` (exactly matching that service's
immutable image pair), and a nonempty `changes` array. Every change has `key`,
`before`, and `after`. A state is exactly `{ "present": true, "value": "22.23.5" }`
or `{ "present": false }`; absent is never an empty string. Identical states,
duplicate keys, unused changes, extra fields and malformed values are rejected.

Only `NODE_VERSION` for backend and `NGINX_VERSION`, `ACME_VERSION`, `NJS_VERSION`,
`NJS_RELEASE` for frontend can be reviewed. Values must be exact short ASCII
version/release strings. Derive both sides from independently verified image
metadata; never substitute a locally tested old image for the actual production
rollback image. The example is non-deployable and demonstrates backend only.
Frontend component removal must explicitly approve each present-to-absent state.
This option is not available to the isolated recovery compatibility profile.

The complete operational manifest and its image-bound approvals enter the plan
token and receipt manifest hash. Compose overrides for approved keys are refused.
Unrelated environment, labels, command, entrypoint, user, health, mounts, networks,
HostConfig and persistence protections remain strict. Duplicate image/runtime Env
keys are rejected. With approval, raw image defaults are also compared so Compose
overrides cannot hide unrelated changes. No generic ignore list or command-line
bypass exists.

Baseline runtime comparison first checks each actual value against the correct
side of the immutable image pair, then projects only the approved candidate Env
delta back to baseline on a clone. `containerFingerprint()` and raw fingerprints
stored in receipts/currentRecords are unchanged. The same comparison is used in
planning, attempted-container ownership checks, no-op and rollback, including
partial rollout. Unknown drift and indeterminate operations still fail closed.

The protected receipt retains per-field hashes of the original application
runtime. If recreation produces an unexpected runtime fingerprint, the tool
refuses to claim the attempted container and records
`ATTEMPT_RUNTIME_FINGERPRINT_DRIFT`, the two full fingerprints and the
changed field paths. It records the activation and rollback failure codes
separately. Field values and raw Docker inspect output are excluded. An
older receipt without per-field hashes cannot identify the historical fields.
Mocked tests establish source behavior only; they do not establish production
Compose execution or data compatibility of the actual production rollback pair.

### Reviewed empty-default representation profile

The optional operational-manifest field
`"imageConfigEquivalence": "docker-empty-defaults-208edce-7115722-v1"`
is an explicit opt-in for exactly the approved backend `208edce...` -> `76bb33d...`
and frontend `7115722...` -> `4ac7843...` immutable image ID pairs. Both application
services must be authorized; the recovery compatibility profile is excluded.
The complete IDs are pinned in the verifier, not inferred from tags or prefixes.
The profile is included in the existing manifest hash and plan approval token.
No operational manifest, approval or receipt is created by this documentation.

Only these directed raw Config representations are accepted:

| Service | Field | Previous | Candidate |
| --- | --- | --- | --- |
| backend | Labels | absent | null |
| backend/frontend | OnBuild | absent | null |
| backend/frontend | User | absent | empty string |
| backend/frontend | Volumes | absent | null |

The Docker/OCI semantics justify this narrow set: OCI optional null is equivalent
to omission; Docker's typed config uses nil maps/slices for omitted/null
Labels, Volumes and OnBuild, and the same zero-value string for omitted/empty
User. Docker's default user resolution is unchanged. ONBUILD triggers apply to
child builds and there are no triggers on either side. This does not authorize
`User: "root"`, `"0"`, null User, empty/nonempty maps or arrays for the other
three fields, or any changed value outside these seven observations.
Sources: [OCI image config v1.1.1](https://github.com/opencontainers/image-spec/blob/v1.1.1/config.md),
[Moby config types v28.5.1](https://github.com/moby/moby/blob/v28.5.1/api/types/container/config.go),
[Docker config merge](https://github.com/moby/moby/blob/v28.5.1/daemon/commit.go),
[Go JSON null decoding](https://pkg.go.dev/encoding/json#Unmarshal),
and [Docker default user](https://docs.docker.com/engine/containers/run/#user).
These are source/specification proofs, not a claim of a new VPS execution.

Validation checks the actual original image fields before projecting the seven
candidate fields to absence on a clone. With this profile, every other raw
Config field and presence is compared strictly as well, so historical
`imageDefaults` normalization cannot hide an additional absent/null/empty change.
Only Env ordering is represented as the existing duplicate-free key/value map.
The existing five explicit Env approvals and Compose-override rejection remain
independent and unchanged. Inspected images used for runtime checks are original;
`containerFingerprint`, receipt/currentRecords hashes, HostConfig, mounts,
networks, volumes and creator checks are not normalized by this profile.
Without opt-in, existing behavior remains unchanged and these image differences
continue to fail closed.

Phase 1 evidence protocol v1 remains immutable and its strict BLOCKED result
remains valid. A separate v2 collector/contract can apply this named profile,
preserving raw HMAC evidence alongside semantic projections. V2 uses a different
HMAC domain, carries the profile and labels the old source revision as a base,
not a claim that this uncommitted patch existed at that revision. It rejects v1
reports. Use fresh v2 collection with a fresh one-time key after independent
review; do not change protocol labels, recompute signatures on old reports, or
rewrite previous evidence to obtain PASS. No offline v1-to-v2 migration is
implemented. Any future tooling source finalization is separate from the
unchanged application image build provenance and release archive.

### Image Config numeric parsing

The CLI `image inspect` JSON boundary retains each original number token using
the native `JSON.parse` reviver's `context.source` until its Config path is known.
Protected Config numbers must be canonical decimal integers in the inclusive
range `-9007199254740991` through `9007199254740991`. Validation uses the original
token and `BigInt` before returning an exactly representable Number to comparison.
Checking an already rounded Number is insufficient: `1.0000000000000001` can
otherwise become `1` and hide a change.

Fractions, exponent notation, negative zero and integers outside that range fail
with `IMAGE_CONFIG_NUMBER_UNSUPPORTED`, even if both images contain the same token
or the spelling is a mathematically exact alias such as `1.0` or `1e3`. These
representations require a separate compatibility decision, not normalization.
Missing native token provenance fails with `IMAGE_CONFIG_NUMBER_SOURCE_REQUIRED`.
Malformed inspect JSON fails with `IMAGE_CONFIG_JSON` without exposing its contents.
Nested Config values follow the same policy; numeric-looking strings remain strings.

This check applies with and without the empty-default profile, before image-default
comparison or any mutation. Numeric handling outside image Config and the other
Docker/Compose JSON adapters is unchanged. The independent creator-evidence Engine
reader supplies identity/platform/manifest evidence, not Config comparison input.
No v1/v2 evidence, HMAC contract, application image or release archive is rewritten.
Independent source review remains required before separately authorized v2 collection.

## Private state and locks

Provision outside the checkout, separately from activation:

- manifest and environment: mode `0600`;
- receipt directory: `0700`, owned by the operator/root;
- existing deployment lock: regular file, `0600`;
- existing history lock: the **same inode/path** used by the installed backup,
  typically its backup directory's `.backup.lock`, not a new lookalike lock.

Keep the deployment lock in a private `0700` operational directory. Its sibling
`DEPLOYMENT_LOCK_PATH.operation.json` is a durable, private operation fence shared
by all releases using that lock. Do not change the lock path, inode or directory
to bypass an outstanding fence.

All protected files and their entire ancestor chains must be canonical and
symlink-free, with trusted root/current-user/sudo-invoker ownership. Ordinary
group/world-writable directories are refused. A trusted-owner sticky ancestor
(such as `/tmp`) is allowed only with a trusted-owned next component; arbitrary
foreign-owned children are not. Configuration files cannot be group/world
writable; manifests/environment/receipts remain `0600`. Reads use `O_NOFOLLOW`,
descriptor identity and post-read checks. This does not defeat a concurrent root
or trusted operator rewriting files: all operators must respect the locks and
keep prepared inputs immutable. Windows planning cannot attest Linux ACL/mode
safety; mutation remains Linux-only.

Resolve the backup directory from operator-controlled installed configuration.
Never replace/delete either lock file. The tool holds Linux `flock` locks through
activation/rollback, fails on contention, and releases on exit. It does not stop
timers or change backup code. Schedule outside backup windows: a scheduled backup
that encounters the lock can legitimately fail and alert. Do not suppress alerts.

When root privileges are necessary to open the existing root-owned backup lock,
use reviewed interactive sudo for **all** plan/activate/rollback commands. Root,
current-user and sudo-invoker ownership are accepted for private input files; Unix
group/world permissions are not. Keep the same explicit Docker context/daemon.

## Commands

Example interface (no paths below are production defaults):

```bash
bash deploy/private-alpha/deploy-release.sh plan /protected/release.json
# Review the manifest, proposed service list, and approvalToken from this report.
bash deploy/private-alpha/deploy-release.sh activate /protected/release.json \
  --approve APPROVED_64_HEX_TOKEN
bash deploy/private-alpha/deploy-release.sh rollback /protected/release.json
```

Plan writes no receipt and never mutates Docker. Activation rechecks the plan
under both locks, records recovery metadata before recreation, then uses bounded
service-scoped `up -d --no-deps --no-build --pull never --force-recreate --wait
--wait-timeout 90`. It never calls Git, build/pull, migration, down, prune or
stack-wide up. Environment interpolation is isolated from ambient application,
Compose and Docker-target override variables.

Re-run `plan` before repeated activation; an already active identical release is
`NO_OP`. An incomplete receipt blocks further activation: inspect it and use scoped
rollback. Reports contain only outcome, safe release/service identifiers, approval
token or fixed error code, never raw child-process diagnostics.

## Recovery and limitations

Private, atomically replaced `0600` receipts preserve previous image references,
configuration fingerprints, container records and attempted-service identities.
Previous secret values are **not** copied into receipts: unchanged protected input
files are required for rollback. Do not remove or edit them after activation.

Activation failure attempts reverse-order rollback **only** for services attempted
by that release, using the retained baseline five-file configuration and images.
Successful automatic rollback still exits nonzero. If ownership of a changed
container is unclear, infrastructure drifted, retained inputs/images are missing,
or rollback fails, stop with `ROLLBACK_BLOCKED_MANUAL_RECOVERY_REQUIRED`. Never
escalate to stack recreation, schema rollback, network deletion or data restore.
After a process/host crash, review the receipt; an interrupted Docker operation may
require explicit operator reconciliation of its container ID before safe recovery.

### Signals, deadlines and indeterminate operations

Read-only plan subprocesses have bounded waits and make no Docker changes. Every
mutating command first fsyncs the shared operation fence and runs under a detached
Node supervisor which inherits both lock open-file descriptions. The synchronous
operator process does not own the mutation's timeout. Killing that parent does
not intentionally kill/unlock the supervisor: it drains its one already-started
command, holds the locks, and leaves the durable fence for reconciliation.
The direct Docker child also inherits those descriptions as defense in depth;
descendant/plugin FD behavior still needs Linux acceptance. An administrator can
forcibly defeat cooperative locks. After such an event, separately establish safe
maintenance conditions for scheduled backups too; the unchanged installed backup
does not interpret the release tool's operation fence.

The supervisor gives Docker at most 120 seconds, then sends TERM to only its own
live child process group and escalates to KILL after five seconds. SIGINT/SIGTERM
to the supervisor follows the same policy. It never treats sending KILL as proof
of exit. A surviving plugin process group or unkillable process keeps the
supervisor/locks alive, possibly indefinitely; after the leader is reaped it does
not signal a potentially reused group ID. This exceptional wait is deliberate
fail-stop behavior, not an optimistic timeout unlock.

Timeouts, signals, lost supervisor results or interrupted/uncertain mutations
produce an indeterminate receipt/fence and **do not trigger automatic rollback**.
Both plan and mutation commands refuse any outstanding shared fence, even for a
different release or after a host restart. PID disappearance or an unlocked flock
is not sufficient recovery evidence. SIGKILL/host loss can release OS locks, but
does not clear the fsynced fence. A terminated Docker client does not prove the
daemon has completed or cancelled its request.

There is no general-purpose fence-clear command. Obtain separate recovery
approval; establish that no original supervisor/plugin or daemon action
is still mutating this project, hold both original locks, preserve the receipt and
fence, and independently inspect image/container/configuration/infrastructure
identities. Only after reconciliation may the operator archive the fence and
prepare an approved recovery checkpoint. Do not merely delete it and retry an old
approval token. A stale receipt still cannot adopt an unrelated replacement.

Known completed child failures retain scoped verified rollback. Routine activation
and rollback remove only their own fence after persisting a verified final receipt.
The supervisor and Linux FD/process-group behavior require separate Phase 2B
disposable Linux CLI acceptance. Local mock tests are not production readiness.

If a completed single-service Compose 5.5.1 attempt creates a container whose
full fingerprint is rejected, the active invocation can still roll it back.
The verifier separately records `scopedAttempts` after checking the previous
and new IDs, intended image, exact ordered Compose files, creator version and
hash, rendered dependency graph, runtime model and protected infrastructure.
The rejected ID is never written to `currentIds` or `currentRecords`. Only
that invocation can use the evidence to replace the rejected container during
rollback, after rechecking it. A missing or changed proof, an uncertain Docker
result, an independent runtime-policy violation, or protected drift leaves the
fence in place. The restored container must pass the full baseline verification.

Runtime equality treats `null` and `[]` as two representations of zero
container overrides for `HostConfig.Dns`, `DnsOptions` and `DnsSearch`. Moby's
resolver setup tests whether each list contains entries. Missing fields, nonempty
lists and their order remain distinct. Manifest hashes and raw receipt records
retain their original format, including the original DNS representation.

### Recovery of a mixed backend/frontend release

`recovery-plan MANIFEST EVIDENCE` applies to the specific partial state in
which only the backend was attempted, the backend now runs the target image,
the original frontend is still healthy, and the protected release receipt
still has every baseline ID and no attempted container record. The original
receipt must be `rollback-failed` and its matching fence `indeterminate`.

Use a private evidence document with `schemaVersion: 1`,
`manifestSha256` from the canonical manifest, `receiptSha256` and
`fenceSha256` from the original file bytes, the full verifier
`containerRecord` as `backend`, and a `settledEvidence` identifier for
the operator's independent review of the completed Docker operation.
Do not infer completion from flock availability. Check Docker operation
ownership, the actual container and image identities, the reviewed runtime
configuration, and the absence of outstanding daemon work. Prepare this
record in protected files without copying raw Docker output into reports.

After a successful recovery plan and separate authorization, run
`recover MANIFEST EVIDENCE --approve RECOVERY_APPROVAL_TOKEN` with the same
verified toolchain, Compose plugin, explicit daemon and operator environment.
This token is specific to the recovery plan. The command revalidates the
evidence under the original deployment and history locks. It verifies the
full current backend record and the same runtime, infrastructure, image and
creator checks used by the release workflow.

Recovery writes a separate protected `<releaseId>.recovery.json` before the
first recreation. It verifies both original incident artifacts before
submitting any mutation. It recreates only the frontend on success.
On a known completed failure where both application identities can be
verified, it returns the attempted frontend and the adopted backend to their
previous images in reverse order. A surviving baseline frontend needs no
recreation. Uncertain execution or drift stops recovery. An existing recovery
journal blocks replay. Preserve the original fence and receipt in all cases.
The original fence still blocks ordinary release commands after recovery
and requires its own later operator reconciliation.

### Finalization of a deployed pair after a legacy DNS fingerprint failure

Use this only for a scoped Compose release where both target containers are
already healthy, the legacy verifier registered the backend, and the receipt
records a frontend `ATTEMPT_RUNTIME_FINGERPRINT_DRIFT` followed by
`BASELINE_RUNTIME_DEPENDENCIES`. The matching fence must be `indeterminate`.
The verifier independently confirms that the recorded frontend differences
were confined to equivalent empty DNS lists without Compose DNS overrides.

Use the same verified Linux toolchain, Docker context and operator environment
as for recovery. Prepare one protected evidence file with `schemaVersion: 1`, the canonical
`manifestSha256`, raw `receiptSha256` and `fenceSha256`, exact current
`containerRecord` values as `containers.backend` and `containers.frontend`,
and a `settledEvidence` reference to the operator's review of Docker completion.
The tool keeps credentials, DNS values and user records out of its output.

```bash
node server/scripts/finalize-deployed-release.cjs plan MANIFEST EVIDENCE
# After separate approval of the FINALIZATION_PLAN token:
node server/scripts/finalize-deployed-release.cjs execute MANIFEST EVIDENCE --approve FINALIZATION_TOKEN
node server/scripts/verify-release-plan.cjs plan MANIFEST
```

The plan is read-only. Execute takes the original deployment and history locks,
revalidates the exact containers and all protected inputs, and takes two matching
live retention audits using read-only file access and a PostgreSQL read-only
transaction. These audits check the current data and do not compare it to an old
checkpoint. On success it preserves the original receipt bytes, writes a
separate finalization witness and publishes the active receipt atomically. The
last transition archives the original fence by rename on the same filesystem.
No container recreation occurs. Use the consolidated verifier for subsequent
plans; the active release should have no pending changes. Check public health,
readiness and FeedGuard where present. If publication stops partway, preserve
all evidence and review the live active-state files and archive before taking
further action. An existing archive blocks replay.

Normal release rollback **retains Trusted Proxy hardening**. The separate proxy
removal procedure is not an application rollback. Edge is never recreated by this
tool. Caddy/env/Compose operations changes require a separately approved process.

Image-only means runtime configuration must stay the same too. An image update
that changes inherited environment, entrypoint, healthcheck, mounts or other runtime
settings is blocked and rolled back; review such changes as an operations release.
All operators must respect these locks. Docker/root administrators can bypass
cooperative locking, and a JSON manifest is not a signature or authorization system.

Backup installation remains independent. Never install from an old production
checkout as part of an app release. The reviewed history-backup implementation is
`b545d4cfc209cbeb2703b598086f9fc947c0f60fed5948415b499868950ef10b`;
operator-reported installation is not scheduled-run acceptance. Its older Compose
helper image also needs compatibility review if persisted artifact formats change.

## Local verification

```bash
bash -n deploy/private-alpha/deploy-release.sh
bash -n deploy/private-alpha/tests/deploy-release.test.sh
bash deploy/private-alpha/tests/deploy-release.test.sh
node --test server/scripts/release-compose-identity.test.cjs # config-only; needs Compose
node server/scripts/verify-trusted-proxy-compose.cjs
bash deploy/private-alpha/tests/backup-heartbeats.test.sh
node server/scripts/test-release-docker.cjs --run --expect-daemon <approved-isolated-daemon-ID>
```

The opt-in Docker harness uses a fresh local project, no published ports, no real
migration, synthetic configuration and existing local Node/Caddy images. The
default mode uses a placeholder database service.
`save-tracker-backend-test` is used only as a second generic Node runtime; its app
is not run. No pulls, builds or cleanup/pruning commands occur; only the intended
application-container replacements remove prior containers. Networks, volumes
and unrelated containers are not deleted. Fixture containers are stopped and
retained. The mutating harness now requires an explicitly approved daemon ID,
native Linux orchestration and a local Unix endpoint; Windows/WSL Docker Desktop
is refused. It uses a fresh UUID-scoped project, never the retained diagnostic
projects. The candidate Node fixture must have different content/ID but exactly
the same image Config as the baseline (including labels); do not add a build
label merely to change its ID. The host lock adapter is doubled; an actual
Linux-container probe independently exercises both flock conflicts and release.
This does not replace a complete Linux operator-CLI maintenance rehearsal or
production HTTPS/authentication acceptance.

Pass `--with-feedguard` after the daemon ID to rehearse the shared proxy
topology on the approved isolated Linux daemon. The harness requires the name
`feedguard-static` to be unused. It starts a standalone synthetic XML server
using the local Node fixture image, with only the new project's internal proxy
network attached and no published ports or production mounts. Caddy serves
`/feedguard/fixture.xml`. The harness verifies the response, container record
and endpoint across backend and frontend activation, explicit rollback and
injected-failure rollback. This mode also requires a preloaded
`postgres:17-alpine` image. It verifies the PostgreSQL container record,
cluster identifier and a synthetic row with read-only SQL, the identity of all
declared volumes and a marker in the history volume. The database and history
markers are written only during setup to newly created project volumes. The
harness stops the fixture by its own container ID and retains the isolated
project for inspection.
