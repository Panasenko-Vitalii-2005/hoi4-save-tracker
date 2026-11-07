import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import files from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Pool } from 'pg';
import request, { type Response } from 'supertest';
import { SESSION_COOKIE_SECURE } from '../auth/auth.config';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import {
  EXPECTED_BATCH_ACCOUNT_HEADER,
  EXPECTED_STORAGE_ACCOUNT_HEADER,
} from '../auth/route-access.decorator';
import { DatabaseService } from '../database/database.service';
import { applyMigrations } from '../database/migrations';
import { AnalysisResultCacheService } from '../hoi4/analysis-result-cache.service';
import { Hoi4AnalysisWorkerService } from '../hoi4/hoi4-analysis-worker.service';
import { configureHttpSecurity } from '../http-security';
import { ProductEventsRepository } from '../telemetry/product-events.repository';
import { ProductEventsService } from '../telemetry/product-events.service';
import { AnalysisComparisonService } from './analysis-comparison.service';
import { AnalysisOwnershipRepository } from './analysis-ownership.repository';
import { AnalysisOwnershipService } from './analysis-ownership.service';
import { AnalyzeController } from './analyze.controller';
import { BatchAnalysisController } from './batch-analysis.controller';
import { comparisonResult } from './fixtures/analysis-comparison.fixture';
import { PersistedAnalysisResultService } from './persisted-analysis-result.service';
import { RecentAnalysesService } from './recent-analyses.service';
import { SaveUploadInterceptor } from './save-upload.interceptor';
import { SharedAnalysesService } from './shared-analyses.service';
import { UserAnalysesService } from './user-analyses.service';

const connectionString = process.env.HOI4_TEST_DATABASE_URL;
const identity = process.env.HOI4_PRODUCT_PG_IDENTITY;
const describeDatabase =
  connectionString && identity ? describe : describe.skip;
const campaign = '0731c3c7-035e-46b1-b07b-6c35b27e8dc2';
const campaignRoute = '/api/analyze/storage/campaign/' + campaign;
const appName = 'hoi4-product-gate';
const dbTimeouts = {
  connectionTimeoutMillis: 10_000,
  lock_timeout: 12_000,
  statement_timeout: 15_000,
};

interface DatabaseIdentity {
  clusterId: string;
  dataDirectory: string;
  database: string;
  role: string;
  port: number;
}

interface Account {
  id: string;
  cookie: string;
  csrf: string;
}

interface PinRow {
  hash: string;
  pinned: boolean;
}

interface BlockedSession {
  pid: number;
  blockers: number[];
}

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}

function running<T>(work: PromiseLike<T>): Promise<T> {
  const pending = Promise.resolve(work);
  void pending.catch(() => {});
  return pending;
}

async function bounded<T>(label: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(label + ' timed out')),
          6_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function observe<T>(
  label: string,
  read: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = performance.now() + 6_000;
  do {
    const evidence = await read();
    if (evidence !== undefined) return evidence;
    await delay(25);
  } while (performance.now() < deadline);
  throw new Error('PostgreSQL did not show ' + label);
}

function evidence(label: string, details: object) {
  console.info('PRODUCT_PG ' + label + ' ' + JSON.stringify(details));
}

describeDatabase('PostgreSQL product concurrency and account boundary', () => {
  let pool: Pool;
  let observer: Client;
  let app: INestApplication;
  let ownership: AnalysisOwnershipService;
  let results: PersistedAnalysisResultService;
  let shares: SharedAnalysesService;
  let users: UserAnalysesService;
  let shareFile: string;
  let uploads: string;
  let hashA: string;
  let hashB: string;
  const originalEnv = new Map<string, string | undefined>();

  beforeAll(async () => {
    if (!connectionString || !identity)
      throw new Error('Missing test identity');
    const url = new URL(connectionString);
    const expected = JSON.parse(identity) as DatabaseIdentity;
    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== String(expected.port) ||
      url.pathname !== '/' + expected.database ||
      url.username !== expected.role ||
      !url.password ||
      url.search ||
      url.hash ||
      !/^hoi4_[a-f0-9]+_product_[a-z]+_test$/.test(expected.database) ||
      !/^hoi4_gate_[a-f0-9]+$/.test(expected.role) ||
      !/^\d+$/.test(expected.clusterId) ||
      !expected.dataDirectory
    ) {
      throw new Error('Expected an independently verified disposable database');
    }

    observer = new Client({
      connectionString,
      ...dbTimeouts,
      application_name: 'hoi4-product-observer',
    });
    await observer.connect();
    const {
      rows: [live],
    } = await observer.query<
      DatabaseIdentity & { version: number; address: string; owner: string }
    >(
      'SELECT system_identifier::text AS "clusterId", current_setting(\'data_directory\') AS "dataDirectory",' +
        ' current_database() AS database, current_user AS role, inet_server_port() AS port,' +
        " current_setting('server_version_num')::int AS version, host(inet_server_addr()) AS address," +
        ' (SELECT datdba::regrole::text FROM pg_database WHERE datname = current_database()) AS owner' +
        ' FROM pg_control_system()',
    );
    if (
      live.clusterId !== expected.clusterId ||
      resolve(live.dataDirectory) !== resolve(expected.dataDirectory) ||
      live.database !== expected.database ||
      live.role !== expected.role ||
      live.owner !== expected.role ||
      live.port !== expected.port ||
      live.address !== '127.0.0.1' ||
      Math.floor(live.version / 10_000) !== 17
    ) {
      throw new Error('Live PostgreSQL identity mismatch');
    }
    const {
      rows: [inventory],
    } = await observer.query<{ count: number }>(
      'SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace' +
        " WHERE n.nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema')",
    );
    if (inventory.count !== 0) throw new Error('Expected a new test database');

    const directory = await files.mkdtemp(join(tmpdir(), 'hoi4-product-pg-'));
    shareFile = join(directory, 'shares.json');
    uploads = join(directory, 'uploads');
    for (const [key, value] of Object.entries({
      HOI4_ANALYSIS_RESULTS_DIR: join(directory, 'results'),
      HOI4_RECENT_ANALYSES_FILE: join(directory, 'recent.json'),
      HOI4_SHARED_ANALYSES_FILE: shareFile,
      HOI4_UPLOAD_DIRECTORY: uploads,
      HOI4_REGISTRATION_INVITE_ONLY: 'false',
      HOI4_ABUSE_PROTECTION_ENABLED: 'false',
    })) {
      originalEnv.set(key, process.env[key]);
      process.env[key] = value;
    }
    evidence('synthetic-files', { directory });

    pool = new Pool({
      connectionString,
      ...dbTimeouts,
      max: 10,
      application_name: appName,
    });
    await applyMigrations(pool);
    const database = new DatabaseService(
      { enabled: true, connectionString },
      () => pool,
    );
    const module = await Test.createTestingModule({
      imports: [AuthModule],
      controllers: [AnalyzeController, BatchAnalysisController],
      providers: [
        AnalysisComparisonService,
        AnalysisOwnershipRepository,
        AnalysisOwnershipService,
        AnalysisResultCacheService,
        Hoi4AnalysisWorkerService,
        PersistedAnalysisResultService,
        ProductEventsRepository,
        ProductEventsService,
        RecentAnalysesService,
        SaveUploadInterceptor,
        SharedAnalysesService,
        UserAnalysesService,
        { provide: DatabaseService, useValue: database },
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(database)
      .overrideProvider(SESSION_COOKIE_SECURE)
      .useValue(false)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureHttpSecurity(app);
    await app.listen(0, '127.0.0.1');
    ownership = module.get(AnalysisOwnershipService);
    results = module.get(PersistedAnalysisResultService);
    shares = module.get(SharedAnalysesService);
    users = module.get(UserAnalysesService);
  }, 30_000);

  beforeEach(() => {
    hashA = randomBytes(32).toString('hex');
    hashB = randomBytes(32).toString('hex');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      if (app) await app.close();
      else if (pool) await pool.end();
    } finally {
      if (observer) await observer.end();
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    // Leave the disposable database and synthetic artifacts for gate evidence.
  });

  function http() {
    return request(app.getHttpServer() as Server);
  }

  async function account(): Promise<Account> {
    const auth = await app
      .get(AuthService)
      .register(
        randomUUID() + '@example.invalid',
        'product gate synthetic password',
      );
    const response = await http().get('/api/auth/csrf').expect(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return {
      id: auth.user.id,
      cookie: 'hoi4_session=' + auth.token + '; ' + cookie.split(';')[0],
      csrf: (response.body as { csrfToken: string }).csrfToken,
    };
  }

  async function insertPinned(client: Client, accountId: string, hash: string) {
    await client.query(
      'INSERT INTO analysis_ownership (user_id, analysis_hash, file_name, pinned) VALUES ($1, $2, $3, true)',
      [accountId, hash, 'synthetic.hoi4'],
    );
  }

  async function pins(accountId: string): Promise<PinRow[]> {
    const { rows } = await observer.query<PinRow>(
      'SELECT analysis_hash AS hash, pinned FROM analysis_ownership WHERE user_id = $1 ORDER BY analysis_hash',
      [accountId],
    );
    return rows;
  }

  async function seed() {
    const actor = await account();
    const other = await account();
    const fixture = comparisonResult();
    for (const [owner, hash] of [
      [actor, hashA],
      [other, hashB],
    ] as const) {
      expect(
        await results.save(hash, fixture, [], {
          comparisonContext: { campaignId: campaign, gameVersion: '1.19.2' },
        }),
      ).toBe(true);
      await insertPinned(observer, owner.id, hash);
    }
    const linkA = await shares.create(hashA);
    const linkB = await shares.create(hashB);
    if (!linkA || !linkB) throw new Error('Could not create synthetic links');
    return { actor, other, linkA, linkB };
  }

  async function preview(actor: Account): Promise<string> {
    const response = await http()
      .get(campaignRoute + '/preview')
      .set('Cookie', actor.cookie)
      .set(EXPECTED_STORAGE_ACCOUNT_HEADER, actor.id)
      .expect(200);
    expect(response.body).toMatchObject({
      analysisCount: 1,
      pinnedAnalysisCount: 1,
      sharedAnalysisCount: 1,
    });
    return (response.body as { confirmation: string }).confirmation;
  }

  function remove(actor: Account, confirmation: string) {
    return http()
      .delete(campaignRoute)
      .set('Cookie', actor.cookie)
      .set('X-CSRF-Token', actor.csrf)
      .set(EXPECTED_STORAGE_ACCOUNT_HEADER, actor.id)
      .send({ includePinned: true, confirmation })
      .timeout({ deadline: 18_000 });
  }

  async function writer() {
    const client = new Client({
      connectionString,
      ...dbTimeouts,
      application_name: 'hoi4-product-insert',
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      return client;
    } catch (error) {
      await client.end();
      throw error;
    }
  }

  async function backendPid(client: Client): Promise<number> {
    return (
      await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    ).rows[0].pid;
  }

  async function blockers(pid: number): Promise<number[]> {
    const { rows } = await observer.query<{ blockers: number[] }>(
      'SELECT pg_blocking_pids($1) AS blockers',
      [pid],
    );
    return rows[0].blockers;
  }

  function pauseDeletion() {
    const locked = barrier();
    const resume = barrier();
    const real = ownership.withLockedOwnership.bind(ownership);
    jest
      .spyOn(ownership, 'withLockedOwnership')
      .mockImplementation((id, work) =>
        real(id, async (rows, removeRows) => {
          locked.release();
          await resume.reached;
          return work(rows, removeRows);
        }),
      );
    return { locked: locked.reached, resume: resume.release };
  }

  async function lockedDeletionPid(): Promise<number> {
    const { rows } = await observer.query<{ pid: number }>(
      'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1' +
        " AND state = 'idle in transaction' AND query LIKE '%FROM analysis_ownership owned%'",
      [appName],
    );
    expect(rows).toHaveLength(1);
    return rows[0].pid;
  }

  test('insertion before campaign locks rejects stale confirmation', async () => {
    const { actor, other, linkA, linkB } = await seed();
    const confirmation = await preview(actor);
    const insert = await writer();
    let deletion: Promise<Response> | undefined;
    try {
      const insertPid = await backendPid(insert);
      await insertPinned(insert, actor.id, hashB);
      expect(await pins(actor.id)).toEqual([{ hash: hashA, pinned: true }]);
      deletion = running(remove(actor, confirmation));
      const blocked = await observe(
        'campaign parent lock blocked by insert',
        async () => {
          const { rows } = await observer.query<BlockedSession>(
            'SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity' +
              ' WHERE datname = current_database() AND application_name = $1' +
              " AND query = 'SELECT id FROM users WHERE id = $1 FOR UPDATE'" +
              ' AND $2 = ANY(pg_blocking_pids(pid))',
            [appName, insertPid],
          );
          return rows[0];
        },
      );
      evidence('before', { insertPid, ...blocked });
      await insert.query('COMMIT');
      const stale = await deletion;
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({
        code: 'CAMPAIGN_DELETION_SCOPE_CHANGED',
      });
      expect(await pins(actor.id)).toEqual(
        [hashA, hashB].sort().map((hash) => ({ hash, pinned: true })),
      );
      expect(await pins(other.id)).toEqual([{ hash: hashB, pinned: true }]);
      expect(await shares.getResult(linkA.id)).not.toBeNull();
      expect(await shares.getResult(linkB.id)).not.toBeNull();
    } finally {
      await insert.end();
      await Promise.allSettled(deletion ? [deletion] : []);
    }
  }, 30_000);

  test('insertion after campaign locks survives authorized deletion', async () => {
    const { actor, other, linkA, linkB } = await seed();
    const confirmation = await preview(actor);
    const insert = await writer();
    const pause = pauseDeletion();
    const response = running(remove(actor, confirmation));
    let insertion: Promise<void> | undefined;
    try {
      await bounded(
        'deletion acquired parent and ownership locks',
        pause.locked,
      );
      const deletePid = await lockedDeletionPid();
      const insertPid = await backendPid(insert);
      insertion = running(insertPinned(insert, actor.id, hashB));
      const blockedBy = await observe(
        'insert blocked by campaign locks',
        async () => {
          const pids = await blockers(insertPid);
          return pids.includes(deletePid) ? pids : undefined;
        },
      );
      evidence('after', { insertPid, deletePid, blockers: blockedBy });
      pause.resume();
      const deleted = await response;
      expect(deleted.status).toBe(200);
      expect(deleted.body).toMatchObject({ deletedCount: 1 });
      await insertion;
      await insert.query('COMMIT');
      expect(await pins(actor.id)).toEqual([{ hash: hashB, pinned: true }]);
      expect(await pins(other.id)).toEqual([{ hash: hashB, pinned: true }]);
      expect(await shares.getResult(linkA.id)).toBeNull();
      expect(await shares.getResult(linkB.id)).not.toBeNull();
    } finally {
      pause.resume();
      await insert.end();
      await Promise.allSettled([response, insertion]);
    }
  }, 30_000);

  test('share-file replacement failure rolls back campaign deletion', async () => {
    const { actor, other, linkA, linkB } = await seed();
    const confirmation = await preview(actor);
    const before = await files.readFile(shareFile);
    const rename = files.rename;
    let deletionSessions: number[] = [];
    const failure = jest
      .spyOn(files, 'rename')
      .mockImplementation(async (from, to) => {
        if (to !== shareFile) return rename(from, to);
        const { rows } = await observer.query<{ pid: number }>(
          'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1' +
            " AND state = 'idle in transaction' AND ltrim(query) LIKE 'DELETE FROM analysis_ownership%'",
          [appName],
        );
        deletionSessions = rows.map(({ pid }) => pid);
        throw new Error('Synthetic failure before share-file replacement');
      });

    await remove(actor, confirmation).expect(503);
    expect(failure).toHaveBeenCalledWith(expect.any(String), shareFile);
    expect(deletionSessions).toHaveLength(1);
    expect(await pins(actor.id)).toEqual([{ hash: hashA, pinned: true }]);
    expect(await pins(other.id)).toEqual([{ hash: hashB, pinned: true }]);
    expect(await files.readFile(shareFile)).toEqual(before);
    expect(await shares.getResult(linkA.id)).not.toBeNull();
    expect(await shares.getResult(linkB.id)).not.toBeNull();
    evidence('rollback', {
      deletionSessions,
      ownershipAndPinsPreserved: true,
      shareFileUnchanged: true,
    });
  }, 30_000);

  test('ten-connection pool completes deletion with nine blocked pins and reconciliation', async () => {
    const { actor, other, linkA, linkB } = await seed();
    const confirmation = await preview(actor);
    const pause = pauseDeletion();
    const response = running(remove(actor, confirmation));
    let updates: Promise<boolean>[] = [];
    let reconciliation: Promise<Set<string>> | undefined;
    try {
      await bounded('deletion acquired locks for pool test', pause.locked);
      const deletePid = await lockedDeletionPid();
      updates = Array.from({ length: 9 }, () =>
        running(users.setPinned(actor.id, hashA, false)),
      );
      const waiting = await observe(
        'nine PostgreSQL pin updates blocked',
        async () => {
          const { rows } = await observer.query<BlockedSession>(
            'SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity' +
              ' WHERE datname = current_database() AND application_name = $1' +
              " AND query LIKE 'UPDATE analysis_ownership%' AND wait_event_type = 'Lock'",
            [appName],
          );
          return rows.length === 9 &&
            rows.every(({ blockers }) => blockers.length)
            ? rows
            : undefined;
        },
      );
      expect(waiting.some(({ blockers }) => blockers.includes(deletePid))).toBe(
        true,
      );

      const reconciliationQuery = barrier();
      const list = ownership.listAllOwnedHashes.bind(ownership);
      const protection = jest
        .spyOn(ownership, 'listAllOwnedHashes')
        .mockImplementation(() => {
          const query = list();
          reconciliationQuery.release();
          return query;
        });
      reconciliation = running(results.reconcile([]));
      await bounded(
        'reconciliation submitted its ownership query',
        reconciliationQuery.reached,
      );
      expect([pool.totalCount, pool.idleCount, pool.waitingCount]).toEqual([
        10, 0, 1,
      ]);
      expect(protection).toHaveBeenCalledTimes(1);
      protection.mockRestore();
      evidence('pool', { deletePid, waiting, total: 10, idle: 0, queued: 1 });

      const releasedAt = performance.now();
      pause.resume();
      const [deleted, pinned, retained] = await bounded(
        'deletion, pin updates and reconciliation completed',
        Promise.all([response, Promise.all(updates), reconciliation]),
      );
      evidence('pool-drained', {
        elapsedMs: Math.round(performance.now() - releasedAt),
      });
      expect(deleted.status).toBe(200);
      expect(deleted.body).toMatchObject({ deletedCount: 1 });
      expect(pinned).toEqual(Array<boolean>(9).fill(false));
      expect(retained.has(hashA)).toBe(false);
      expect(retained.has(hashB)).toBe(true);
      expect(await pins(actor.id)).toEqual([]);
      expect(await pins(other.id)).toEqual([{ hash: hashB, pinned: true }]);
      expect(await shares.getResult(linkA.id)).toBeNull();
      expect(await shares.getResult(linkB.id)).not.toBeNull();
    } finally {
      pause.resume();
      await Promise.allSettled([response, ...updates, reconciliation]);
    }
  }, 30_000);

  test('persisted sessions reject a different expected account before protected work', async () => {
    const { actor, other } = await seed();
    const preflight = (account: Account, expected: string) =>
      http()
        .post('/api/analyze/batch/preflight')
        .set('Cookie', account.cookie)
        .set('X-CSRF-Token', account.csrf)
        .set(EXPECTED_BATCH_ACCOUNT_HEADER, expected)
        .send({ hashes: [hashA, hashB], verifyResults: true });

    const lookup = jest.spyOn(ownership, 'ownedHashes');
    const verify = jest.spyOn(results, 'verifyArtifact');
    const intercept = jest.spyOn(SaveUploadInterceptor.prototype, 'intercept');
    const mismatch = await preflight(other, actor.id).expect(403);
    expect(mismatch.body).toMatchObject({ code: 'BATCH_ACCOUNT_MISMATCH' });
    const rejected = await http()
      .post('/api/analyze?response=batch')
      .set('Cookie', other.cookie)
      .set('X-CSRF-Token', other.csrf)
      .set(EXPECTED_BATCH_ACCOUNT_HEADER, actor.id)
      .attach('file', Buffer.from('synthetic upload'), 'synthetic.hoi4')
      .expect(403);
    expect(rejected.body).toMatchObject({ code: 'BATCH_ACCOUNT_MISMATCH' });
    expect(lookup).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(intercept).not.toHaveBeenCalled();

    await preflight(actor, actor.id).expect(201, {
      results: [
        { hash: hashA, status: 'readable' },
        { hash: hashB, status: 'missing' },
      ],
    });
    await preflight(other, other.id).expect(201, {
      results: [
        { hash: hashA, status: 'missing' },
        { hash: hashB, status: 'readable' },
      ],
    });
    expect(await pins(actor.id)).toEqual([{ hash: hashA, pinned: true }]);
    expect(await pins(other.id)).toEqual([{ hash: hashB, pinned: true }]);
    const {
      rows: [count],
    } = await observer.query<{
      sessions: number;
      analyses: number;
      events: number;
    }>(
      'SELECT (SELECT count(*)::int FROM sessions WHERE user_id = ANY($1::uuid[])) AS sessions,' +
        ' (SELECT count(*)::int FROM analyses) AS analyses,' +
        ' (SELECT count(*)::int FROM product_events) AS events',
      [[actor.id, other.id]],
    );
    expect(count).toEqual({ sessions: 2, analyses: 0, events: 0 });
    expect(
      await files.readdir(uploads).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      }),
    ).toEqual([]);
    evidence('batch', {
      persistedSessions: count.sessions,
      rejectedBeforeLookupAndUpload: true,
    });
  }, 30_000);
});
