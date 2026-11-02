# Reviewed Docker compatibility profiles -- local implementation

This guide supersedes version, schema and fingerprint examples in the historical
Stage 2B-1/2B-2 delivery notes. It authorizes no host action. The original Stage 1
design remains unchanged. Real acceptance stays **0/25 VERIFIED**, `run` is disabled,
and complete E4 is **BLOCKED: events observer not implemented**.

## Closed profiles

| Property | Historical baseline | Reviewed Ubuntu recovery |
|---|---|---|
| ID | `engine-29.9.1-compose-5.6.0` | `ubuntu-engine-29.1.3-compose-2.40.3` |
| Engine client/server | `29.9.1` | `29.1.3` |
| Engine min/max API | `1.44` / `1.56` | `1.44` / `1.52` |
| Direct acceptance API | `1.56` | `1.52` |
| Compose SDK API expectation | `1.56` | `1.51` |
| Raw Compose version | `5.6.0` | `2.40.3+ds1-0ubuntu1` |
| Creator-version label | `5.6.0` | `2.40.3` |
| Creator image algorithm | native runnable manifest, existing classic-store rules | independently inspected image ID |
| Storage constraint | existing verified-store rules | `overlayfs` with containerd driver evidence |
| Compose binary hash | exact root-owned host policy | exact package hash below and matching policy |

Both profiles require the approved `/usr/libexec/docker/cli-plugins/docker-compose`
and fixed Unix socket/default context. The registry is in
`../release-compose-compatibility.cjs`. No arbitrary suffix, copied profile object,
API fallback, remote context or ambient `DOCKER_API_VERSION` can select recovery.
The release verifier retains only exact `2.40.2` as its historical legacy fixture
case; that is not an additional selectable acceptance profile.

SDK API values are source-derived expectations, **not observed wire evidence**.
Reports expose `SOURCE_DERIVED_WIRE_UNVERIFIED`. They distinguish the raw CLI
version, creator version, direct API and selected profile.

## Source and binary provenance

Recovery package: `docker-compose-v2=2.40.3+ds1-0ubuntu1`, linux/amd64.
Canonical packaging commit: `360dfc5204f9b6dc06ca322c563e7d3ff6dbf3ee`.
Upstream Compose commit: `49b1c1e932aecd3a4843b392162d4bd56021935e`.

- Executable SHA-256: `93226cc2ea191353641921350ad87d96cb942e29a21c7c68c430adfd9954af34`.
- Published amd64 .deb SHA-256: `fb8bbea5614c65cbdf426a7fd13bfeaf0f777a8f4d62758fbbfa4f051be330da`.
- Orig SHA-256: `f1292806d4c00cc831c6236b35410801b9adf3209d448f7db228d5df2197d4b2`.
- Packaging SHA-256: `bc1ff00e2d88f83edd877a71920068133aef33ab3416615ee1666cbc29524a0b`.

[Ubuntu source descriptor](https://archive.ubuntu.com/ubuntu/pool/universe/d/docker-compose-v2/docker-compose-v2_2.40.3%2Bds1-0ubuntu1.dsc)
and [packaging source](https://github.com/canonical/docker-compose-v2/tree/360dfc5204f9b6dc06ca322c563e7d3ff6dbf3ee).
The prior read-only audit corroborated published executable bytes with the
operator's hash. That is neither a VM observation nor a reproducible-build or
OpenPGP-signature verification claim.

## Approval, launcher and schema boundaries

New policy schema 3 adds `docker.compatibilityProfile` and `docker.daemonId`.
All existing identity, Linux attestation, root-owned policy, protected binary,
non-root UID, socket metadata, private configuration and fingerprint requirements
remain. Recovery policy must name the exact reviewed package binary. Historical
schema 2 retains only its original 29.9.1 baseline meaning.

No policy is generated, edited or installed by this change. Operator-observed
recovery daemon `e6cd462b-f527-40fa-9377-744a96515847` is context for a future
independent approval, not automatic authority embedded in the compatibility ID.

Before Compose observation, filesystem resolution must select the approved file;
higher-priority Compose candidates and `cliPluginsExtraDirs` block. Only that
hashed root-owned Compose executable is invoked for `docker-cli-plugin-metadata`;
its schema, vendor and exact profile version are checked. Its hash is rechecked
after metadata and around the version observation. Other plugin executables are
never invoked to discover their identity, even when legitimate Compose is present.

Daemon info is read through bounded fixed Engine GETs, never `docker info`, which
executes metadata commands for all discovered plugins. The recovery release
adapter uses the existing Node Engine worker for this read: `/version`,
`/v1.52/info`, then `/v1.52/info` again, checking exact versions and daemon identity.
Preflight uses its existing fixed GET adapter. Neither adds a mutating endpoint.

The remaining Docker CLI paths are pinned, non-interactive built-ins behind an
exact argv allowlist: context show/inspect, version, immutable image inspection,
project-filtered ps, full-ID container/network inspection, named-volume inspection,
and the existing two fixed Caddy observation commands. Help, completion, unknown
commands, injected flags and `info` cannot reach the Docker executable through
that allowlist. The empty private config excludes aliases/extra discovery dirs;
captured non-TTY stdio excludes interactive plugin hooks. Compose config, version,
metadata and supervised up use the attested Compose binary directly. This boundary
is based on the reviewed [Docker CLI 29.1.3 dispatch](https://github.com/docker/cli/blob/v29.1.3/cmd/docker/docker.go)
and [Compose metadata entry point](https://github.com/docker/compose/blob/v2.40.3/cmd/main.go).

For recovery release manifests, explicit `compatibilityProfile` is required.
The native release launcher reattests the existing root-owned schema-3 policy,
Docker/Node/Compose binaries and socket. It uses the fixed private Docker config
and executes the attested Compose binary directly (standalone command path),
after validating pinned Compose metadata. It does not search again for
a plugin when launching a mutation. Standalone flags/behavior require native
validation before any approval. No Docker or Compose was executed during this
implementation.

The existing supervisor still owns both inherited locks and the child process
group. Recovery policy/profile fingerprints travel to it and are rechecked before
spawn. Plan approvals and recovery receipts bind these fingerprints. The baseline
supervisor and manifest behavior are retained. Unknown versions are rejected.

Source-package schema 2 includes an exact registry ledger; the new shared runtime
module is included in the tracked Git-object ledger. Image-compatibility receipt
schema 2 binds profile ID/fingerprint, canonical host-policy fingerprint, daemon,
socket, source package, candidate, owned IDs and output hashes. Old receipts and
packages are rejected, never migrated or overwritten. There is no automatic
retry, reservation removal, cleanup or new execution command.

The Python approval reader explicitly validates schemas 2 and 3, rejects unknown
or malformed schemas and cross-profile Engine/Compose mismatches, and retains its
protected-file, fingerprint, UID/path and capability checks. Its offline tests run
the real complete reader against an in-memory filesystem; they never call the
scratch probe. Changed helper bytes require a newly reviewed helper hash later;
this implementation does not create or update a host policy.

Before any probe reservation/evidence write, the controller verifies the installed
package against the candidate, exact expected package digest/source revision and
candidate provenance digest. The approved policy digest and selected profile must
also match. Inspect, probe rechecks and image approval share that binding check.
Two independently valid but mixed packages fail without writes or Docker calls.
Recovery raw Compose version is compared before historical baseline normalization;
`2.40.3+ds1-0ubuntu1-desktop.9` is rejected.

The trusted-root assumption remains explicit: pathname execution is not an
FD-pinned executable snapshot. Concurrent root-owned binary/package replacement
must be excluded during future native checks. The historical standalone baseline
release launcher's PATH behavior is unchanged; recovery guarantees do not extend
to that legacy path. Native behavior still requires independent verification.

**Do not export now.** Changed tracked files and the new runtime module do not
belong to HEAD `5884dd645a80f1c76ed652bff698296cc8253f6e`. A separately authorized,
reviewed commit and new export/correspondence check are required later. Historical
exports, reservations, receipts and `.local-acceptance` artifacts stay intact.

## Network observation and limits

Only bounded `GET /v<approved>/networks/<verified-full-ID>` is added. A snapshot
accepts at most 128 unique networks, 4096 endpoints per network, and 8 MiB aggregate
inspect JSON, under existing native read/deadline bounds. Every summary field
must match inspect; `Containers` and valid endpoint identities are required.
A second list must match. Before/after comparisons retain all foreign endpoint
memberships. Only exact owned, addressless endpoints on the built-in `none`/`null`
network are excluded from comparison; owned endpoints on other networks block.
Missing, oversized, malformed, inconsistent or changed inspection blocks.

This closes the NetworkList membership gap for captured checkpoints. It does not
observe changes between checkpoints, event gaps, or arbitrary foreign-volume
content. No events reader is implemented; complete E4 and the 25 scenarios remain
BLOCKED/NOT EXECUTED. No isolation PASS for complete E4 is claimed.

## Independent future gates

1. Source/security review and separately authorized provenance baseline.
2. Native version/plugin resolution/config JSON/stdin hash/interpolation tests.
3. Independent recovery-host attestation and effective non-root socket access.
4. Explicitly approved source package, protected inputs and immutable images.
5. Separately authorized fresh image probes; preserve every earlier attempt.
6. A separate executor/events-observer implementation and review before any real
   acceptance campaign. Nothing here enables that executor.

Full raw API-1.52 Config hashing is unchanged. Recovery creator checks independently require unambiguous native containerd
manifest evidence through the pinned API-1.52 reader; the label still must equal
the approved image ID, not the selected runnable manifest digest. Missing or
ambiguous evidence blocks instead of falling back to classic-store identity.
Do not mix the Compose SDK's API-1.51
serialization with that approval hash, trim Config fields, equate descriptor and
Config digests, or add overlayfs to classic-store fallback.

## Offline validation

Only controlled mock suites are authorized locally. The Docker-calling
`release-compose-identity.test.cjs` and top-level Docker integration harness are
not run. Native behavior remains unverified. See the current implementation
report for actual counts; historical 237/237 is not a new result.

Validation on 2026-11-02 (Windows / Node 22.20.0):

- Public bounded `main.cjs self-test`: **292/292 PASS**, evidence `MOCKED`;
  `executionEnabled=false`, E4 BLOCKED, zero VERIFIED scenarios.
- Combined seven offline suites: **434/434 PASS**, zero failures/skips/cancellations.
  This includes the four harness test files plus `release-image-identity.test.cjs`,
  `verify-release-plan.test.cjs` and `release-hardening.test.cjs`.
- Real Python approval reader: **6/6 PASS**, including 20 invalid-policy subcases,
  against modeled files only. Run separately (it is not part of the Node counts):

  ```powershell
  node -e 'process.stdout.write(JSON.stringify(require("./server/scripts/release-linux-acceptance/attestation-fixture.cjs").fixture().host))' | python -I -B server/scripts/release-linux-acceptance/capabilities.test.py
  ```
- Syntax checks: 28 CommonJS files pass `node --check`.
- Tracked `git diff --check`: clean. No Docker/Compose execution, commit, source
  export, VM/VPS access, host-policy creation or acceptance evidence generation.

Windows sandbox restrictions initially blocked atomic replacement, hard links and
a controlled local HTTP test. The complete offline suites passed outside that
sandbox without changing the product's atomic-write or permission checks.
