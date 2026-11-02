# Stage 2B-2: reproducible fixtures and explicit image approval

> Current local compatibility implementation: read [COMPATIBILITY-PROFILES.md](COMPATIBILITY-PROFILES.md).
> Its exact profiles, schema-3 recovery policy, source-package/receipt schema 2,
> provenance boundaries and E4 BLOCKED status supersede historical examples below.
> No new source export or native approval has been produced. Do not run the old
> provisioning/probe commands using old fingerprints against changed source.


Edge-probe correction (2026-10-27): read [EDGE-PROBE-RECOVERY.md](EDGE-PROBE-RECOVERY.md)
before using this historical delivery. The fingerprints/ZIP below bind the old
source, not the corrected runner. Changing generator/test bytes requires a fresh
export and independent review. Do not replace installed provenance, erase old
probe reservations, or edit expected fingerprints to bypass a mismatch.

Windows source: `main / 5884dd645a80f1c76ed652bff698296cc8253f6e`.
The operator reports Ubuntu HEAD `dbb2dfe5518044e4fe72f5b3dc15fcbae899214a`,
separately copied/untracked tooling, a real Linux host-check PASS, and missing
`acceptance-inputs/fixtures` and `images.json`. No complete Docker preflight or
release CLI acceptance has been run. The implementation agent has not connected
to Ubuntu or production. **Phase 2B remains 0/25 VERIFIED.**

## Why the earlier inputs were insufficient

An image ID plus equal Config hashes establishes neither fixture-program content
nor executable compatibility. An Ubuntu checkout at a different commit cannot
prove separately copied tooling. The earlier mock fixture contains invented
Docker state and must never become a real manifest. `test-release-docker.cjs`
also has top-level Docker access and bypasses the public CLI/supervisor/locks;
it is read as provenance/reference material, never imported or run here.

The new package contains 14 exact Git commit/tree/blob objects proving eight
tracked source paths at the reviewed Windows revision, a separate SHA-256 ledger
of 23 uncommitted harness/generator/test files, and the unchanged Stage 1 document
as explicitly untracked supporting material. Commit/tree/blob SHA-1 identities
are checked using Git's object format; raw file SHA-256 and the independently
pinned package SHA-256 bind the transferred bytes. This is not a signature or an
independent endorsement of an unreviewed commit/package.

Three identities are separate:

- `sourceRevision`: reviewed tracked source/reference commit `5884dd6…`.
- `releaseToolingRevision`: that commit, with each copied runtime/reference file
  checked byte-for-byte against its Git blob. CRLF/transferred edits fail.
- `artifactGenerationRevision`: `uncommitted-sha256:…`, explicitly a content
  ledger, not a fictional Git commit containing the untracked harness.

The receiver verifies the included object proof without fetching/resetting Git,
and verifies the actual copied tooling/generator bytes. Ubuntu HEAD may remain
`dbb2dfe…`; it is never used as proof of the separately copied code. Changes to
any generator/test bytes require a newly exported/reviewed package.

## Prepared review artifacts and known fingerprints

Local review directory:
`D:\custom-projects\save-tracker\server\.npm\stage2b2-delivery-5884dd6`.
Transfer archive:
`D:\custom-projects\save-tracker\server\.npm\stage2b2-delivery-5884dd6.zip`.

| Identity | Reviewed value |
|---|---|
| ZIP raw SHA-256 | `31d0ff751947f7d286fd22df755c94bad4ae5b8272d9ba52677ed8f1d2971902` |
| source-package.json raw SHA-256 | `56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04` |
| Candidate canonical object fingerprint | `694cc1ffe369eeb5313d9c9213674b536672881a772f91e5ecf6f9f6eeeacf60` |
| Generation ledger SHA-256 | `2c4ae8a15f4cad5d844b51d2dea0f92be14ff5a40368353cf5e63488cc15e8d5` |
| Approved host policy (operator supplied) | `51ac62964a08d9982b5c9e4131cee09203e46692caa7f3420ac87881e25ffe2e` |
| Approved host identity (operator supplied) | `e635b632d8669c23eadaddcf3f73691bfdfc53f71897cef3db5be9c8e648fe46` |
| Expected local daemon | `a925cc02-3bbc-46e1-937e-77de46c180a2` |

Earlier `stage2b2-export-*`, `stage2b2-review-*` and `stage2b2-final-*` directories
are not this delivery package. Use only the fingerprints above. No package is operator approval.

The image selection is exactly the three operator-supplied linux/amd64 IDs:

| Role | ID | Complete Config SHA-256 |
|---|---|---|
| baseline | `sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402` | `2fc8a1337586f82422604820e453fe0d64d0fe0036ee15323eeff143489e2e3a` |
| candidate | `sha256:a21fbf65f44ba8154826c463ca507e419bc2bc9818e23013f25e493ae2af306e` | `2fc8a1337586f82422604820e453fe0d64d0fe0036ee15323eeff143489e2e3a` |
| edge | `sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d` | `42c1500e5f4615838632fc5c97c27e4392e3877c163eba9bdd18f30d4c771ade` |

Names/tags are informational only. Live image ID, full Config hash and platform
must still match; no image is pulled, built, tagged, loaded or removed by this
harness. Candidate preparation never chooses images from a live inventory.

## 1. Trusted Windows export / independent review (local files only)

The following creates a **new** directory; use another new name if reproducing
the already supplied export. Existing destinations are refused.

```powershell
Set-Location -LiteralPath D:\custom-projects\save-tracker
node server/scripts/release-linux-acceptance/fixture-cli.cjs export --source-revision 5884dd645a80f1c76ed652bff698296cc8253f6e --output D:\custom-projects\save-tracker\server\.npm\stage2b2-operator-export-5884dd6 --authorize-export 5884dd645a80f1c76ed652bff698296cc8253f6e
node server/scripts/release-linux-acceptance/fixture-cli.cjs verify-package --source-revision 5884dd645a80f1c76ed652bff698296cc8253f6e --package D:\custom-projects\save-tracker\server\.npm\stage2b2-delivery-5884dd6\source-package.json --expect-package 56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04
git --no-optional-locks show --stat 5884dd645a80f1c76ed652bff698296cc8253f6e
```

Review `source/`, the Git-object proof, generator ledger and candidate image/
artifact fingerprints. Repeated exports of these exact bytes produce identical
package/candidate JSON. Only a reviewed source-package digest is authoritative;
do not automatically replace a pinned digest with whatever a live host reports.

## 2. Transfer without assuming an IP or contacting machines from Codex

Use an operator-approved console/ISO/file-transfer channel to put the ZIP into
`/home/tester/acceptance-inputs/review-56872b30f989/bundle.zip`. The VM IP and
Hyper-V VM object name were not supplied, so no guessed scp/Copy-VMFile target is
provided. One exact console/clipboard alternative follows; only the operator
performs it. The private input root must already satisfy the approved policy.

Windows clipboard (base64 is wrapped to avoid terminal line-length truncation):

```powershell
Set-Clipboard -Value ([Convert]::ToBase64String([IO.File]::ReadAllBytes('D:\custom-projects\save-tracker\server\.npm\stage2b2-delivery-5884dd6.zip'), [System.Base64FormattingOptions]::InsertLineBreaks))
```

Ubuntu console: run the Python command, paste the clipboard, then send EOF.
It verifies bytes before exclusively creating the ZIP; it does not execute them.

```bash
umask 077
mkdir -m 700 -- /home/tester/acceptance-inputs/review-56872b30f989
python3 -c 'import sys,base64,hashlib,pathlib; text=sys.stdin.read(1048577); assert len(text)<=1048576; data=base64.b64decode("".join(text.split()),validate=True); assert hashlib.sha256(data).hexdigest()=="31d0ff751947f7d286fd22df755c94bad4ae5b8272d9ba52677ed8f1d2971902"; p=pathlib.Path("/home/tester/acceptance-inputs/review-56872b30f989/bundle.zip"); f=p.open("xb"); f.write(data); f.close()'
python3 - <<'PY'
import pathlib,zipfile,hashlib
root=pathlib.Path('/home/tester/acceptance-inputs/review-56872b30f989')
data=(root/'bundle.zip').read_bytes()
assert hashlib.sha256(data).hexdigest()=='31d0ff751947f7d286fd22df755c94bad4ae5b8272d9ba52677ed8f1d2971902'
assert not (root/'stage2b2-delivery-5884dd6').exists()
with zipfile.ZipFile(root/'bundle.zip') as z:
    assert len(z.infolist())==34
    for m in z.infolist():
        p=pathlib.PurePosixPath(m.filename)
        assert not p.is_absolute() and '..' not in p.parts and '\\' not in m.filename
        assert p.parts[0]=='stage2b2-delivery-5884dd6' and (m.external_attr>>16)&0o170000!=0o120000
    z.extractall(root)
PY
P2B_REVIEW=/home/tester/acceptance-inputs/review-56872b30f989/stage2b2-delivery-5884dd6
node "$P2B_REVIEW/source/server/scripts/release-linux-acceptance/fixture-cli.cjs" verify-source-tree --source-revision 5884dd645a80f1c76ed652bff698296cc8253f6e --package "$P2B_REVIEW/source-package.json" --expect-package 56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04
```

Expected: LOCAL_ARTIFACT_GENERATION / SOURCE_EXPORTED, no approval. This validates
the staged LF source snapshot independently of Ubuntu's existing Git history.

## 3. Review copied tooling and install reviewed code explicitly

Inspect diffs between the staged source and the corresponding eight tooling,
23 harness/test files and Stage 1 document in `/home/tester/save-tracker`. No Git
reset, checkout, clean, fetch or branch change is necessary. If you decline any
source change, stop; input installation will reject mismatched copied bytes.
The following **changes only those reviewed code files**, preserves existing
bytes under a new private `previous-code` directory, and never touches `.git`,
root policy, fixture state, production configuration or another worktree.

```bash
diff -ru -- /home/tester/save-tracker/server/scripts/release-linux-acceptance "$P2B_REVIEW/source/server/scripts/release-linux-acceptance"
read -r -p 'After source/hash review type INSTALL-REVIEWED-CODE: ' P2B_CODE_APPROVAL
if [ "$P2B_CODE_APPROVAL" = INSTALL-REVIEWED-CODE ]; then
python3 - <<'PY'
import pathlib,json,os,stat
review=pathlib.Path('/home/tester/acceptance-inputs/review-56872b30f989/stage2b2-delivery-5884dd6')
src=review/'source'; dst=pathlib.Path('/home/tester/save-tracker'); backup=review/'previous-code'
pkg=json.loads((review/'source-package.json').read_text())
tracked=['deploy/private-alpha/deploy-release.sh','server/scripts/verify-release-plan.cjs','server/scripts/release-runtime.cjs','server/scripts/release-docker-process.cjs','server/scripts/release-image-identity.cjs','server/scripts/verify-trusted-proxy-compose.cjs','server/scripts/test-release-docker.cjs','server/scripts/release-test-fixture.cjs']
paths=tracked+['docs/release-phase-2b-linux-acceptance.md']
assert all('/' not in n and '\\' not in n and n not in ('.','..') for n in pkg['generatorSources'])
paths+=['server/scripts/release-linux-acceptance/'+n for n in pkg['generatorSources']]
def safe(p):
    assert p.resolve()==p
    for q in [p,*p.parents]:
        if not q.exists(): continue
        s=q.lstat(); assert not stat.S_ISLNK(s.st_mode) and s.st_uid in (0,os.getuid()) and s.st_mode&0o022==0
        if q==p and stat.S_ISREG(s.st_mode): assert s.st_nlink==1
for rel in paths:
    safe(src/rel); safe(dst/rel)
backup.mkdir(mode=0o700)
for rel in paths:
    source=src/rel; target=dst/rel
    if target.exists():
        saved=backup/rel; saved.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        with saved.open('xb') as f: f.write(target.read_bytes())
    target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_TRUNC|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as f: f.write(source.read_bytes()); f.flush(); os.fsync(f.fileno())
PY
fi
cd -- /home/tester/save-tracker
node server/scripts/release-linux-acceptance/fixture-cli.cjs verify-source-tree --source-revision 5884dd645a80f1c76ed652bff698296cc8253f6e --package "$P2B_REVIEW/source-package.json" --expect-package 56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04
git --no-optional-locks rev-parse HEAD
```

The HEAD can still be `dbb2dfe…`; SOURCE_EXPORTED here proves object/file identity,
not a checked-out branch. The supplied package leaves `capabilities.py` unchanged
from Stage 2B-1. If the existing policy's helper hash differs, stop rather than
editing the root-owned policy to manufacture PASS.

## 4. Explicit file preparation (creates files only, no Docker mutation)

Copy the verified input package exclusively, then invoke installation. Any
existing fixtures directory, candidate, compatibility receipt or `images.json`
causes refusal; incomplete files are retained, never cleaned/replaced on retry.

```bash
python3 - <<'PY'
import pathlib,os,hashlib
src=pathlib.Path('/home/tester/acceptance-inputs/review-56872b30f989/stage2b2-delivery-5884dd6/source-package.json')
data=src.read_bytes(); assert hashlib.sha256(data).hexdigest()=='56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04'
fd=os.open('/home/tester/acceptance-inputs/source-package.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'wb') as f: f.write(data); f.flush(); os.fsync(f.fileno())
PY
P2B_SOURCE_ARGS=(--source-revision 5884dd645a80f1c76ed652bff698296cc8253f6e --expect-package 56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04 --expect-host e635b632d8669c23eadaddcf3f73691bfdfc53f71897cef3db5be9c8e648fe46 --expect-policy 51ac62964a08d9982b5c9e4131cee09203e46692caa7f3420ac87881e25ffe2e)
P2B_IMAGE_ARGS=("${P2B_SOURCE_ARGS[@]}" --expect-candidate 694cc1ffe369eeb5313d9c9213674b536672881a772f91e5ecf6f9f6eeeacf60 --expect-daemon a925cc02-3bbc-46e1-937e-77de46c180a2)
node server/scripts/release-linux-acceptance/fixture-cli.cjs install "${P2B_SOURCE_ARGS[@]}" --authorize-install 56872b30f989ca542d415fc21eeabe738282caff1340a1ee93637f2556d66b04
cat /home/tester/acceptance-inputs/images.candidate.json
```

Expected: FILES_PREPARED, `imageApproval: NOT APPROVED`. Fifteen exact 0600 files
are installed below the new 0700 fixtures directory. They include actual HTTP,
health and runtime-check programs, Caddy config, five ordered Compose templates
plus distinct previous/candidate image overlays, a contract, optional offline
image-build inputs and the complete provenance package. Templates are not an
actual release manifest: fresh R, control/env/locks/networks/live IDs/creator
evidence remain future separately authorized work. Nothing starts a five-service
stack. Existing schema-1 image approval structure and full Config checks remain.

The Stage 2B-1 private Docker config is also a prerequisite. Inspect it read-only;
it must contain only a private `config.json` with `{}` or `{"auths":{}}`. If the
directory is absent, the following separate explicit **file-creation** command
prepares it. Do not run it on an existing directory, replace credentials, change
the host policy or use a different context to bypass a failure.

```bash
python3 - <<'PY'
import pathlib,os
p=pathlib.Path('/home/tester/acceptance-inputs/docker-config')
assert not p.exists() and not p.is_symlink()
p.mkdir(mode=0o700)
fd=os.open(p/'config.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'wb') as f: f.write(b'{}\n'); f.flush(); os.fsync(f.fileno())
PY
```

## 5. Read-only inspection, then separately approved runtime probes

```bash
node server/scripts/release-linux-acceptance/fixture-cli.cjs inspect "${P2B_IMAGE_ARGS[@]}"
# Only after reviewing the source, candidate, target and scope:
node server/scripts/release-linux-acceptance/fixture-cli.cjs probe "${P2B_IMAGE_ARGS[@]}" --authorize-probes 694cc1ffe369eeb5313d9c9213674b536672881a772f91e5ecf6f9f6eeeacf60
```

`inspect` is REAL_DOCKER_READ_ONLY / CANDIDATE_CHECKED; official Docker preflight
and image approval remain unexecuted. `probe` **creates/starts three new uniquely
named containers**, one at a time, after target/source checks. It never pulls,
builds, tags, loads or removes images, creates networks/volumes, runs Compose up,
activates/rolls back releases, or stops/removes anything. Images with unexpected
anonymous volumes, loader hooks or inherited project labels are refused.

Each probe uses a non-root UID, network=none, read-only rootfs and only a read-only
mount of approved fixtures. Tmpfs overrides prevent anonymous image volumes;
memory=256 MiB, swap=memory, 0.5 CPU, pids=32 and bounded logs apply. Node tests
actually execute the approved HTTP/health/readiness programs under both images;
edge actually executes Caddy adapt and checks reverse-proxy handlers. This proves
necessary executable/config capabilities, not five-service routing/health or
release CLI acceptance. It is REAL_DOCKER compatibility evidence, not
REAL_OPERATOR_CLI evidence. No opaque image defaults or equal Config hash alone
can substitute for these probes.

The corrected edge runner copies only `/usr/bin/caddy` bytes into a private
64 MiB executable **nosuid** tmpfs and runs adapt there. This avoids executing
the image inode's file capabilities with an empty capability bounding set.
`/tmp`, `/data` and `/config` remain noexec; no capability is added. The approved
image and read-only fixtures are never changed. This adaptation check does not
prove production service execution or end-to-end reverse-proxy connectivity.

Before mutation an O_EXCL/O_NOFOLLOW reservation file
`hoi4-release-scratch/.p2b-image-probe.reservation.json` serializes probe allocation
and is retained permanently. A second/concurrent invocation is refused. Intent
and each new ID/start intent are fsynced in a fresh private
`hoi4-release-scratch/p2b-images-*` directory. Only newly returned IDs gain start
authority. Containers remain stopped for review; no automatic cleanup exists.
Any failure/timeout leaves evidence and blocks retries over retained probe state.
No new namespace is used to bypass uncertainty. Existing projects/data are never
adopted. Successful probes write `images.compatibility.json`, never `images.json`.

## 6. Explicit approval and actual read-only Docker preflight

Review the probe report, stopped IDs and private intent/result files first.
The compatibility fingerprint is necessarily unknown until real probes run;
type the actual reviewed 64-hex value rather than substituting an invented one.

```bash
cat /home/tester/acceptance-inputs/images.compatibility.json
read -r -p 'Reviewed compatibilityFingerprint (64 hex): ' P2B_COMPATIBILITY
node server/scripts/release-linux-acceptance/fixture-cli.cjs approve "${P2B_IMAGE_ARGS[@]}" --expect-compatibility "$P2B_COMPATIBILITY" --approve-images 694cc1ffe369eeb5313d9c9213674b536672881a772f91e5ecf6f9f6eeeacf60
node server/scripts/release-linux-acceptance/main.cjs preflight --host-approval /etc/hoi4-release-acceptance/host.json --image-approval /home/tester/acceptance-inputs/images.json --expect-host e635b632d8669c23eadaddcf3f73691bfdfc53f71897cef3db5be9c8e648fe46 --expect-policy 51ac62964a08d9982b5c9e4131cee09203e46692caa7f3420ac87881e25ffe2e --expect-fixtures 694cc1ffe369eeb5313d9c9213674b536672881a772f91e5ecf6f9f6eeeacf60 --expect-daemon a925cc02-3bbc-46e1-937e-77de46c180a2 --expect-endpoint unix:///var/run/docker.sock
```

Approval rechecks current package/artifact/tooling bytes, the target and live
probe container image/command/labels/security/terminal state/output. The reviewed
fingerprint must match. Only then does it exclusively create/fsync a 0600
`images.json`; candidates and evidence are preserved. An existing approval,
symlink, hardlink, unsafe owner/mode or changed file blocks rather than replacing
it. Subsequent preflight revalidates the bundle and live compatibility evidence.
No future pass authorizes clearing a fence, fixture execution or any scenario.

PASS is scoped to the named preparation/check step. BLOCKED requires preserving
state and reviewing the fixed reason code; do not delete files/resources or edit
fingerprints to obtain PASS. `main.cjs run --select all` still exits 2, disabled.
At present Ubuntu lacks installed/approved inputs and this compatibility evidence:
**actual Docker-preflight readiness is pending these operator steps**.

## If these images fail compatibility

Their insufficiency has not been established from the supplied Config evidence;
do not declare them suitable until the probes pass. Failure remains BLOCKED.
The package provides deterministic `Dockerfile.node-fixture`, `baseline.marker`
and `candidate.marker` for a content-distinct/config-identical pair. On a
**separately approved disposable, offline builder**, prepare two fresh contexts
using the same Dockerfile and different marker bytes named `p2b-image-marker`.
Use the same independently reviewed, locally available `name@sha256:…` Node 22
base reference. Its registry digest was not supplied; do not confuse it with an
image ID or invent it. Require existing buildx; install nothing automatically.

Prepare the two contexts deterministically from the reviewed package (new files
only, on that separate builder):

```bash
cd -- "$P2B_REVIEW/source"
node - "$P2B_REVIEW/source-package.json" <<'JS'
const fs=require('node:fs'),pack=require('./server/scripts/release-linux-acceptance/fixture-package.cjs');
const raw=fs.readFileSync(process.argv[2],'utf8'),p=JSON.parse(raw),files=pack.contents(p,raw);
const root='/home/tester/p2b-offline-image-contexts-5884dd6';fs.mkdirSync(root,{mode:0o700});
for(const role of ['baseline','candidate']){const dir=root+'/'+role;fs.mkdirSync(dir,{mode:0o700});
fs.writeFileSync(dir+'/Dockerfile',files['Dockerfile.node-fixture'],{flag:'wx',mode:0o600});
fs.writeFileSync(dir+'/p2b-image-marker',files[role+'.marker'],{flag:'wx',mode:0o600});}
JS
```

After independently confirming the disposable offline builder, type its approved
daemon ID and the approved cached `name@sha256:…` base reference. These values
were not supplied and must not be invented. Refuse the known acceptance daemon.

```bash
read -r -p 'Out-of-band approved offline builder daemon ID: ' P2B_BUILDER_ID
if test -n "$P2B_BUILDER_ID" && test "$P2B_BUILDER_ID" != a925cc02-3bbc-46e1-937e-77de46c180a2 && test "$(docker --context default info --format '{{.ID}}')" = "$P2B_BUILDER_ID"; then
  read -r -p 'Reviewed cached immutable base name@sha256 reference: ' APPROVED_BASE_DIGEST
  if [[ "$APPROVED_BASE_DIGEST" =~ ^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$ ]] && docker --context default image inspect "$APPROVED_BASE_DIGEST" >/dev/null; then
    P2B_BUILD_RUN="$(node -p 'require("node:crypto").randomBytes(16).toString("hex")')"
    cd -- /home/tester/p2b-offline-image-contexts-5884dd6
    for role in baseline candidate; do
      tag="hoi4-p2b-build-$P2B_BUILD_RUN:$role"
      if docker --context default image inspect "$tag" >/dev/null 2>&1; then echo 'BLOCKED: existing tag'; break; fi
      docker --context default buildx build --network=none --pull=false --provenance=false --sbom=false --load --build-arg BASE_IMAGE="$APPROVED_BASE_DIGEST" --tag "$tag" "./$role" || break
    done
  else echo 'BLOCKED: approved cached base required'; fi
else echo 'BLOCKED: approved separate offline builder required'; fi
```

Run each check/build separately and stop on any failed check; do not paste a
sequence that continues after a refusal. Use the same minimal, reviewed local
Docker environment as the host checks, not ambient remote overrides. Both builds
create new uniquely named test images, never replace old tags. Inspect/refuse
any name collision before building. The builder must actually be offline:
`--network=none` alone does not constrain base-image resolution. Verify the
builder identity out of band and never use production or the current acceptance
VM as this builder. Output tags must be fresh and test-owned. Do not delete or
replace any existing object. Inspect actual full IDs and complete Config objects
afterward; build reproducibility of content inputs is not a promise of identical
image IDs across different builder versions. Native checks still require distinct
IDs, equal complete Config hashes and successful runtime probes.

After independent review, write an image-selection JSON with exactly the existing
three role records and run the separate `fixture-cli.cjs export-images` command
with `--source-revision`, `--output`, `--authorize-export`, `--image-selection`
and the raw-file `--expect-selection` SHA-256. It prepares a new review package;
it never derives approval from live inventory. New image transfer/loading needs
separate explicit approval and a fresh reviewed environment if old probe state
is uncertain. Never overwrite the existing inputs or bypass retained failures.
No builder or image-acquisition command was executed in this task.

## Validation / file manifest

Executed from `D:\custom-projects\save-tracker`, with TEMP/TMP set to
`D:\custom-projects\save-tracker\server\.npm\stage2b2-tests`:

```powershell
node --test server/scripts/release-linux-acceptance/self.test.cjs server/scripts/release-linux-acceptance/attestation.test.cjs server/scripts/release-linux-acceptance/fixture-provision.test.cjs server/scripts/verify-release-plan.test.cjs server/scripts/release-hardening.test.cjs server/scripts/release-image-identity.test.cjs server/scripts/release-compose-identity.test.cjs
node server/scripts/release-linux-acceptance/main.cjs self-test
git diff --check
```

Windows: 224/224 harness self-tests and 116/116 release regressions passed (340
total). Existing hardlink and own localhost HTTP tests used permitted access
outside sandbox; TEMP/TMP stayed inside this checkout. Docker ran config-only
regression checks, not image/container probes. All changed CJS syntax and
tracked/untracked whitespace checks pass. Two independent real Git-based exports
were byte-identical; the staged source tree passed independent verification.
These are local source/test observations, not real Linux/Docker acceptance.

New: `fixture-content.cjs`, `source-proof.cjs`, `fixture-package.cjs`,
`fixture-probe.cjs`, `fixture-operations.cjs`, `fixture-cli.cjs`,
`fixture-provision.test.cjs`, this guide. Modified: `preflight.cjs`, `report.cjs`,
`safety.cjs`, `main.cjs`, `attestation-fixture.cjs`, `README.md`,
`LINUX-PREFLIGHT.md`. Stage 1, native capability helper and tracked release
implementation remain unchanged. All changes remain uncommitted.
