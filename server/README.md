# HOI4 Save Tracker backend

NestJS API for hardened HOI4 save ingestion, Worker-backed parsing, filesystem persistence, comparisons, campaign trends, storage management, and share links.

For the product overview and verified checkpoints, see the [root README](../README.md). For service boundaries and request flows, see [Architecture](../docs/architecture.md).

The bounded single-VPS deployment procedure is documented in [Private Alpha deployment](../docs/private-alpha.md).

## Run

Requires Node.js 22.

```bash
npm ci
npm run start:dev
```

The API listens on `http://localhost:3001` by default. Production build:

```bash
npm run build
npm run start:prod
```

`start:prod` expects the Nest build output at `dist/src/main.js`.

Production API compatibility: `militaryProductionSummaries`, Compare and Trends
retain legacy keys. `currentItemsPerDay` means saved `speed / cost`, not verified
realized output; `resourceShortages` / flags / counts mean positive saved `need`
diagnostics only. Empty lists never confirm sufficient supply. Missing rates
stay null and completeness refers to saved-rate coverage. See
[Production semantics](../docs/production-semantics.md) for exact field meanings
and the controlled PaK 44 evidence. No runtime reconstruction is performed.

## Test

```bash
npm test
npm run build
```

Additional scripts: `npm run test:watch`, `npm run test:cov`, and `npm run test:e2e`.

The configured `npm run lint` script applies ESLint fixes. For a read-only check, use:

```bash
npx eslint "{src,apps,libs,test}/**/*.ts"
```

## Important configuration

| Variable | Default | Meaning |
| --- | ---: | --- |
| `PORT` | `3001` | Listen port |
| `HOI4_CORS_ORIGIN` | `http://localhost:5173` natively; `http://localhost:8081` in Compose | Exact credentialed frontend HTTP(S) origin; wildcard origins are rejected |
| `HOI4_DATABASE_ENABLED` | `false` | Enable PostgreSQL validation only when exactly `true` |
| `DATABASE_URL` | none | PostgreSQL URL required when database mode is enabled |
| `HOI4_SESSION_TTL_SECONDS` | `604800` | Fixed auth-session lifetime; 300 seconds to 365 days |
| `HOI4_SESSION_COOKIE_SECURE` | production mode; `false` in local HTTP Compose | Exact boolean controlling HTTPS-only auth cookies |
| `HOI4_LOCAL_SAVES_ENABLED` | `false` | Enable trusted local-save browsing/path analysis only when exactly `true` |
| `HOI4_SAVES_DIR` | `../saves` from backend cwd | Local-save browser root |
| `HOI4_UPLOAD_DIRECTORY` | OS temp | Managed multipart files |
| `HOI4_MAX_UPLOAD_BYTES` | 256 MiB | Raw upload limit |
| `HOI4_MAX_UNCOMPRESSED_BYTES` | 512 MiB | Plain/decompressed limit |
| `HOI4_UPLOAD_TIMEOUT_MS` | 120,000 | Upload deadline |
| `HOI4_ANALYSIS_REQUESTS` | `2` | Concurrent admitted requests |
| `HOI4_ANALYSIS_WORKERS` | `1` | Active Workers; invalid values fail startup |
| `HOI4_ANALYSIS_TIMEOUT_MS` | 60,000 | Worker deadline |
| `HOI4_ANALYSIS_HEAP_MB` | 1,024 | Worker old-generation limit |
| `HOI4_ANALYSIS_CACHE_ENTRIES` | `3` | Completed RAM cache entries |
| `HOI4_RECENT_ANALYSES_FILE` | `data/recent-analyses.json` | Recent metadata |
| `HOI4_RECENT_ANALYSES_LIMIT` | `200` | Recent metadata limit |
| `HOI4_ANALYSIS_RESULTS_DIR` | `data/analysis-results` | Gzip result artifacts |
| `HOI4_ANALYSIS_RESULTS_MAX_BYTES` | 128 MiB | Compressed artifact budget |
| `HOI4_SHARED_ANALYSES_FILE` | `data/shared-analyses.json` | Share metadata |
| `HOI4_SHARED_ANALYSES_LIMIT` | `1,000` | Active shares |

## Runtime boundaries

- `SaveUploadInterceptor` owns pre-multipart admission, upload limits, managed temporary files, abort handling, and cleanup.
- `AnalysisResultCacheService` hashes original save bytes, provides completed LRU reuse, and deduplicates in-flight identical saves.
- `Hoi4AnalysisWorkerService` owns bounded Worker lifecycle, timeout/error/exit races, termination, and slot release.
- `hoi4-parser.ts` and its domain modules decode once, reuse structural indexes, and build deterministic public results.
- `PersistedAnalysisResultService` writes versioned gzip envelopes atomically and enforces the compressed byte budget.
- `RecentAnalysesService` stores global content metadata and reconciles availability, legacy context, shares, and artifact retention. `UserAnalysesService` projects only the current user's ownership rows and applies per-user pins and deletion.
- `DatabaseService` owns the optional PostgreSQL pool lifecycle and startup/health validation. It stores account/session/ownership metadata, but does not run migrations or store analysis artifacts.
- `AuthService` owns registration, credential verification, opaque-token issuance, expiry enforcement, and current-session revocation. A global `SessionGuard` makes application routes private by default, while controllers never execute SQL or hash tokens.

The persistence implementation is single-process. Do not run multiple backend instances against the same directory.

## API

The important routes are documented in the [root README](../README.md#important-api-routes). Internal telemetry routes under `/api/records` and `/api/soldiers` support the optional Python tracker and are separate from persisted Campaign Trends.

`GET /api/analyze/storage` retains the legacy numeric response for clients that omit `X-Expected-Storage-Account`. A client using `userUsage` sends that header and accepts the response only when it carries `X-Storage-Account-Bound: 1`. The server checks the expected account against the authenticated session before reading storage. Unreadable totals or an exhausted measurement budget return HTTP 503 without numeric totals. A bound response also reports `userUsage.status: unavailable`.

A storage measurement reads up to 1,001 ownership rows across at most 11 database pages. The extra row detects an inventory larger than the 1,000-artifact measurement budget. Campaign counts recover missing summaries from readable artifacts and fail closed when a read is uncertain. Concurrent reads for the same account share only in-flight work. A disconnect does not cancel a measurement another caller may need. This budget limits read work and does not restrict uploads or retention.

Campaign cleanup requires a bound request to `GET /api/analyze/storage/campaign/:campaignId/preview`, then a bound `DELETE` to the campaign route with `includePinned` and the returned `confirmation`. For unpinned cleanup, use the bound `GET /api/analyze/storage/unpinned/preview` and send its `confirmation` in the bound `DELETE /api/analyze/storage/unpinned`. These previews remain independent of the byte measurement. HTTP 409 means the scope must be confirmed again. An old frontend can still read storage and use its existing unbound unpinned cleanup, but campaign deletion requires the new protocol. A new frontend declines unbound responses from an old backend. If an account-bound cleanup succeeds but its storage refresh fails, the response contains the deletion result with `storage: null`.

## Persistence safety

Original multipart uploads are temporary and are not part of Recent persistence. Result artifacts are named by validated SHA-256, compressed with gzip, and written through an exclusive temporary file plus fsync and atomic rename. Storage inventory accepts only recognized regular files and does not follow symbolic links.

PostgreSQL ownership, pins, and active shares are absolute automated-retention protections. If protected artifacts consume the configured byte budget, new durable persistence is declined instead of evicting them; lowering the budget does not make an existing protected result unreadable. Storage failures do not corrupt a successful parser result, and ownership is assigned only after durable persistence succeeds.

## PostgreSQL metadata

PostgreSQL is disabled by default for native/local compatibility. Set `HOI4_DATABASE_ENABLED=true` with a valid `DATABASE_URL` to require connectivity; invalid configuration or connection failure stops startup without exposing the URL. Compose enables it with clearly development-only defaults and runs a separate migration container first.

Versioned SQL migrations live in `migrations/`. Build and apply them with `npm run db:migrate:dev`; after a build, inspect with `npm run db:migrate:status`. Database integration tests require an isolated `HOI4_TEST_DATABASE_URL` whose database name ends in `_test`, then run with `npm run test:db`.

The `users` and `sessions` schema backs the auth endpoints. `analysis_ownership` stores unique user/SHA-256 pairs plus per-user pin, safe filename, and analysis-time metadata; the globally deduplicated gzip artifacts remain on the filesystem. Passwords are versioned salted scrypt hashes. Raw 256-bit session tokens are sent only in the `hoi4_session` HttpOnly cookie; PostgreSQL stores their SHA-256 hashes and fixed expiry timestamps. Emails are trimmed/lowercased and remain protected by the database `CITEXT` unique constraint.

Auth routes are `GET /api/auth/csrf`, `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, and `POST /api/auth/logout`. Registration, login, and logout are public but CSRF-protected; `/me` is private. The session cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, has matching expiry attributes, and becomes `Secure` by default in production. The independent readable CSRF cookie uses the same path/SameSite/Secure policy and must match `X-CSRF-Token` on unsafe methods. Local HTTP Compose explicitly sets `HOI4_SESSION_COOKIE_SECURE=false`; an HTTPS deployment must set it to `true`.

Phase 2B applies authentication globally with explicit public metadata for health, CSRF bootstrap, registration, login, logout, and public share reads. Phase 3B enforces ownership for Recent, reopen, Compare, Trends, storage, private deletion/pinning, share management, and Batch preflight. Repeated user/hash pairs are idempotent, different users may own one deduplicated hash, and legacy artifacts remain unowned and privately invisible without inference or backfill. Public share capability reads remain independent of ownership. AnalyzeResult gzip artifacts, global Recent content metadata, and Share metadata remain filesystem-based. Physical reconciliation loads owned hashes in one PostgreSQL query and combines them with share protection; a failure in either protection source conservatively skips unknown deletion. Recent truncation cannot authorize deletion of owned data. Zero-owner/unshared artifacts remain eligible for bounded cleanup, and no scheduled GC is implemented. Backups need both PostgreSQL and artifact storage. Health remains HTTP 200 for disabled/healthy database states and returns HTTP 503 when an enabled database health check reports unavailable.

With database mode disabled, authentication is never bypassed. Private requests without a session cookie return 401, malformed cookies remain 401, and a well-formed cookie that requires a database lookup returns a generic 503. Health, CSRF bootstrap, public share reads, and idempotent logout without a usable session remain available.

## Public-deployment warning

Local-save filesystem APIs are disabled unless `HOI4_LOCAL_SAVES_ENABLED=true`. When disabled, `/api/saves`, `/api/saves/default-dir`, `/saves/analyze`, and JSON `path` analysis through `/api/analyze` return 404; multipart uploads remain available. Keep local mode disabled for public/SaaS deployments because enabling it exposes server-side save browsing/path analysis.

The backend has resource/input hardening, default-private session authentication, double-submit CSRF enforcement, and per-user authorization for private analysis resources. It still has no distributed admission, per-user quota, object storage, or cross-process file-store locking.
