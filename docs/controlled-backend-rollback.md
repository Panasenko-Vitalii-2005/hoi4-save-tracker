# Controlled backend rollback

This is a single, separately authorized operation for a sealed mixed incident.
It accepts a `rollback-failed` receipt in which only backend was attempted and
an `indeterminate` fence for the same original manifest. The existing target
backend must match the full sealed container record. The frontend and the
protected services must match the original baseline. Keep both immutable
backend images and the original five Compose inputs available locally.

Use Node 22, the reviewed Docker Engine and Compose 5.5.1, an explicit Docker
context, the original private manifest and the sealed incident evidence.
The installed package must be root-owned and verified against its published
SHA-256 list. An operator must separately approve the maintenance window,
confirm that prior Docker work has settled, restrict new requests to the
application, and exclude backup jobs and non-cooperative writers during the
operation. The window evidence reference identifies that review. The
executor additionally checks live Docker mounts and PostgreSQL sessions.
Keep public FeedGuard monitoring active throughout the window.

```text
node server/scripts/controlled-backend-rollback.cjs plan MANIFEST SEALED_INCIDENT WINDOW_EVIDENCE
node server/scripts/controlled-backend-rollback.cjs execute MANIFEST SEALED_INCIDENT WINDOW_EVIDENCE --approve TOKEN
```

The first command is read-only. The operator running both commands must be
able to traverse the host path to the local `analysis-history` volume, list
its results directory, and open the recent index, any shared index, and stored
artifacts for reading. Docker access alone does not grant these filesystem
permissions. Use the existing reviewed operator invocation, including
[interactive sudo when required](application-release-workflow.md#private-state-and-locks).
Keep the Docker volume permissions as installed.

Use the new approval token for this action only. Execute rechecks access under
the original deployment and history-backup locks immediately before recording
and submitting the first Docker mutation. `ANALYSIS_HISTORY_ACCESS_DENIED`
blocks the operation before stopping the backend or creating a rollback journal.
The separate, exclusive journal takes the name
`<releaseId>.backend-rollback.json` in the original private state directory.
It records each submitted Docker operation before the supervised child runs.
Original receipt and fence bytes are rechecked at each mutation and are
preserved on every path. Any existing recovery journal blocks replay.

The executor stops only the known backend ID and requires clean termination.
The cold audit uses a read-only transaction on the existing PostgreSQL
container and reads the original local history volume directly. It checks
for concurrent writers, missing references, invalid gzip envelopes,
retention and budget eviction risk, and temporary artifacts. Only aggregate
digests and counts enter the new journal. It requires a matching second cold
audit after creating the replacement. No checkpoint is restored or created.

Compose creates a stopped backend with the original five files, pinned previous
image, `--no-start --no-deps --no-build --pull never --force-recreate`, and the
explicit backend service. The executor checks the stopped container before start.
It verifies the creator, image, runtime settings, mounts, volumes, configured
networks and aliases against the reviewed models and the sealed current
runtime projected through the approved image Env difference. The historical
baseline fingerprint remains unchanged. The pre-start comparison accounts
for the Docker default AppArmor profile being reported after start and the
observed Engine 29.8.0 representation of an enabled OOM killer as false
on creation and null after startup. A disabled OOM killer remains a drift. The
post-start comparison checks the full verified projection and health and probes
readiness over the existing proxy connection. The tool checks data digests
again after startup. An operator must also check public application endpoints,
a representative read by its owner and FeedGuard XML.

On a known failure, an already healthy original backend may be retained.
Otherwise the tool can restart its same verified candidate or recreate the
candidate from the approved candidate files, keeping frontend intact. It
requires the same protected components, container ownership and cold data
checks. An unsafe or ambiguous container, data drift or an indeterminate Docker
operation blocks automatic recovery. Neither outcome authorizes restoring data
or running another release. A successful fallback exits nonzero so it cannot
be mistaken for return to the previous backend.

The original fence still blocks ordinary release commands. After the operator
checks the terminal journal, preserve the original artifacts and reconcile
their archival separately under the same locks before preparing a fresh
baseline and requesting a new release approval.
