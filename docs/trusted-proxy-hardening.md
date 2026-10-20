# Private-alpha trusted proxy boundary

Public API traffic must identify the client, not share Caddy's IP bucket. Empty
`HOI4_TRUSTED_PROXY_CIDRS` safely ignores forwarding headers, but groups clients at
the proxy. Trusting the entire application subnet would instead let a compromised
sibling container forge XFF. Neither an ephemeral Caddy IP nor `trust proxy=true`
is an acceptable permanent fix.

## Topology and configuration

Use the additive `docker-compose.private-alpha.proxy.yml` **after** the existing
base, alpha and ordered release overrides. It changes no images or volumes:

```text
Internet -> Caddy -- proxy_link --> backend
               \-- application --> frontend
backend ----------- database ----> PostgreSQL
```

Only edge and backend join the new internal link. Existing application/database
memberships and network definitions remain unchanged. Backend keeps a dynamic IP
and has alias `backend-proxy` on this link only. Caddy's API upstream becomes
`backend-proxy:3001`; its frontend upstream remains `frontend:80`.

Required settings (no production defaults):

| Setting                         | Meaning                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `HOI4_PROXY_LINK_SUBNET`        | Non-overlapping private IPv4 subnet                                           |
| `HOI4_PROXY_LINK_DYNAMIC_RANGE` | Contained allocation range with usable backend addresses                      |
| `HOI4_PROXY_EDGE_IPV4`          | Usable reserved Caddy address, outside that dynamic range and not the gateway |

The overlay derives `HOI4_TRUSTED_PROXY_CIDRS=<reserved-address>/32` from the same
variable used for Caddy's static address. Do not independently enter a broader
CIDR. No DNS-based trust resolver, new proxy headers, or Caddy `trusted_proxies`
settings are needed. The existing Node process must observe this reserved address
as its immediate peer. IPv6 public clients may still be forwarded over this IPv4
link; IPv4-mapped peers are supported by Express's CIDR matching.

The test-only fixture uses `10.253.247.0/29`, dynamic `10.253.247.4/30`, Caddy
`10.253.247.2`. It did not overlap repository-declared ranges or visible Windows
host routes at implementation time. **It is not a production allocation.**

## Collision check and validation

Before selecting values on the target, an authorized operator must inspect all
Docker network subnets, host routes, VPN routes and planned networks. Check
**overlap**, not just equality or whether one address responds to ping. Docker
Desktop/WSL networks and disconnected VPN plans can differ from visible host routes.
Never remove a conflicting network to make this overlay fit. Choose another range.

Read-only examples, only after authorization on that host:

```bash
ip -4 route show table all
docker network ls --format '{{.ID}} {{.Name}}'
# Substitute each inspected network ID, without guessing its name:
docker network inspect --format '{{json .IPAM.Config}}' APPROVED_NETWORK_ID
```

Daemon-free local verification, using only synthetic settings:

```bash
node server/scripts/verify-trusted-proxy-compose.cjs
node server/scripts/verify-capacity-compose.cjs
```

The proxy verifier checks default/custom fixture allocations, original network
definitions/memberships, exact trust, alias/upstream, ports, mounts, environment,
release-image preservation, invalid configurations and harness port isolation.
Audit-time image references are synthetic regression anchors, not deployment pins:
backend `hoi4-release-backend:39b8f13`, frontend `hoi4-release-frontend:d6579d3`,
migrate `hoi4-release-backend:d6579d3`.

For the operator's actual ordered Compose invocation, append the proxy overlay,
then pipe rendered JSON directly to the boundary validator; do not print it or
write it to an unprotected file. `compose` below is the operator's already reviewed
Bash array including project, env file and **all actual ordered release overrides**:

```bash
"${compose[@]}" -f docker-compose.private-alpha.proxy.yml config --format json |
  node server/scripts/verify-trusted-proxy-compose.cjs --stdin
```

Use Bash `set -o pipefail` so a failed Compose command fails the pipeline. This
checks the supplied boundary, not actual host collisions or before/after image
preservation. Privately compare image IDs/digests, mounts and network definitions
against the captured baseline as well. No validator prints rendered configuration,
credentials or allowlist identities.

## Production merge and future authorized deployment

1. Capture the actual Compose project, full override order, running image
   IDs/digests, network IDs/IPAM, mounts and current runtime flags. Preserve the
   untracked operator deployment script. Do not replace it with a guessed command.
2. Preserve the intentional uncommitted production Caddyfile (including removal
   of Basic Auth). Manually change **only** the `/api/*` upstream line from
   `reverse_proxy backend:3001` to
   `reverse_proxy {$HOI4_BACKEND_UPSTREAM:backend:3001}`. Review the one-line diff;
   never checkout/reset/copy the tracked file over production. Leave frontend,
   authentication and header behavior intact. The default preserves old profiles.
3. Configure the three collision-checked values privately. Keep all release-image
   selections, auth, admission, support and abuse settings unchanged. Append the
   proxy overlay to the existing deployment script's exact file list. Validate the
   merged boundary and Caddy configuration before recreating anything. Preserve
   the current Caddy image digest too: its `2.10-alpine` tag is mutable.
4. Rehearse the exact merge locally/in isolation. Reject any plan to replace the
   existing application/database network, restart PostgreSQL or run migrations.
5. In a separately authorized maintenance window, recreate backend and edge only,
   with `--no-deps --no-build --pull never`. Do not run stack-wide `down`, build,
   migration or pruning commands. A brief interruption/502 is expected with one
   backend; backend-first temporarily retains the old shared-IP behavior until
   edge moves to the dedicated route. Drain in-flight uploads first.
6. Confirm unchanged original network IDs/IPAM, unchanged image IDs and mounts,
   new-link membership limited to edge/backend, actual reserved edge peer address,
   exact backend `/32`, and the dedicated upstream. Confirm readiness, frontend,
   HTTPS cookies, existing login/session, CSRF rejection and private ownership.
   Independent attribution must be verified through the actual edge; readiness
   and two below-limit requests alone do not prove separate buckets. Never install
   the test fixture's identity endpoint in production or flood production.
7. Check installed backup/deployment invocations. The corrected history backup uses
   direct Docker stop/start on its captured original container, retaining networking;
   any caller using `up` must preserve the full overlay order. Do not change
   backup behavior casually.

## Rollback

This section is **proxy removal**, not normal application release rollback.
[Application releases and scoped rollback](application-release-workflow.md) retain
the five-file post-hardening topology and exact `/32`. Do not remove the overlay
when rolling back a backend/frontend image.

Preserve a protected copy of the original Caddyfile/env settings/override order
before deployment. On a separately authorized rollback, restore the original API
upstream and prior trust setting, remove only the new overlay from the invocation,
and recreate backend/edge only using the captured image digests and the same
volumes. Do not touch database/frontend/migrate. Keep the unused proxy network for
inspection rather than performing automatic deletion. Empty trust rejects forged
headers but restores shared proxy-IP buckets: degraded attribution, not alpha
acceptance. Keep authentication, invite-only and abuse protection enabled.

## Isolated Docker harness

After building backend, have `node:22-alpine`, `nginx:1.28-alpine` and
`caddy:2.10-alpine` available locally. The harness performs no builds or pulls:

```bash
node server/scripts/test-trusted-proxy-docker.cjs --run
```

It refuses non-local Docker endpoints, unavailable daemons, overlapping Docker
subnets or an existing test project. A fresh random project uses no published
ports or PostgreSQL process and mounts only compiled code, dependencies and test
fixtures read-only, never `/app/data`, saves or production env files. It checks the
real tracked Caddyfile (localhost HTTPS/Basic Auth), real Express/Nest security,
spoofing, two clients' IP buckets, untrusted direct access, frontend routing,
Secure cookies, session/CSRF enforcement and independent edge/backend recreation.
Original test application/database IDs/IPAM must survive applying the overlay.
Authentication uses an explicit in-memory AuthService double, not a real account
database. The harness reads only its isolated Caddy's public root certificate and
supplies it to fixture clients; TLS chain and localhost hostname checks remain
enabled. This is not production public-ACME certificate acceptance.

On exit it stops only its own project-labelled services. Containers/networks/test
Caddy volumes are retained for inspection; no automatic deletion/pruning occurs.
For another fresh run while a prior fixture's network is retained, select another
collision-checked test-only allocation with all three environment variables:
`HOI4_PROXY_TEST_LINK_SUBNET`, `HOI4_PROXY_TEST_LINK_DYNAMIC_RANGE`, and
`HOI4_PROXY_TEST_EDGE_IPV4`. These override only the harness allocation; ordinary
production proxy environment settings are not inherited. A client using both the
proxy and direct backend path shares one IP budget, rather than receiving a fresh
budget for each path.
Failure output suppresses raw Docker/configuration output. Exit 2 means NOT
EXECUTED, not PASS. A live run is required before production acceptance.

## Remaining boundary

Docker private addresses are not inherently trusted. Protect Docker-daemon access,
network membership and the Caddy process. This does not authenticate a privileged
network attacker or compromised host. Adding a CDN/extra proxy requires a fresh
review. NAT clients still share an IP; global/account budgets remain necessary.
Rate-limit buckets are process-local and reset on backend restart. No limits,
registration policy, database semantics or application trust defaults change.
