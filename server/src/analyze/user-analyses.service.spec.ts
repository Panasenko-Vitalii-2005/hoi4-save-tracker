import { createHash } from 'node:crypto';
import files, { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  DatabaseService,
  type DatabasePool,
} from '../database/database.service';
import { AnalysisOwnershipRepository } from './analysis-ownership.repository';
import { AnalysisOwnershipService } from './analysis-ownership.service';
import { MemoryOwnership } from './fixtures/memory-ownership.fixture';
import { comparisonResult } from './fixtures/analysis-comparison.fixture';
import { PersistedAnalysisResultService } from './persisted-analysis-result.service';
import { createRecentAnalyses } from './fixtures/recent-analyses.fixture';
import { RecentAnalysesService } from './recent-analyses.service';
import { SharedAnalysesService } from './shared-analyses.service';
import {
  CampaignDeletionScopeChangedError,
  STORAGE_MEASUREMENT_LIMIT,
  StorageUsageUnavailableError,
  UserAnalysesService,
} from './user-analyses.service';

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const A1 = digest('a-only');
const B1 = digest('b-only');
const H = digest('shared');
const L = digest('legacy');
const X = digest('owned-without-recent-metadata');
const CAMPAIGN = '0731c3c7-035e-46b1-b07b-6c35b27e8dc2';
const references = [A1, B1, H, L, X].map((hash) => ({
  hash,
  analyzedAt: '2026-01-01T00:00:00Z',
}));
const context = { campaignId: CAMPAIGN, gameVersion: '1.0' };

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

describe('UserAnalysesService ownership isolation', () => {
  let directory: string;
  let ownership: MemoryOwnership;
  let results: PersistedAnalysisResultService;
  let recent: RecentAnalysesService;
  let shares: SharedAnalysesService;
  let service: UserAnalysesService;
  const environment = {
    recent: process.env.HOI4_RECENT_ANALYSES_FILE,
    results: process.env.HOI4_ANALYSIS_RESULTS_DIR,
    shares: process.env.HOI4_SHARED_ANALYSES_FILE,
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'hoi4-user-analyses-'));
    process.env.HOI4_RECENT_ANALYSES_FILE = join(directory, 'recent.json');
    process.env.HOI4_ANALYSIS_RESULTS_DIR = join(directory, 'results');
    process.env.HOI4_SHARED_ANALYSES_FILE = join(directory, 'shares.json');
    ownership = new MemoryOwnership();
    results = new PersistedAnalysisResultService();
    shares = new SharedAnalysesService(results);
    recent = await createRecentAnalyses(results, shares);
    service = new UserAnalysesService(
      ownership as unknown as AnalysisOwnershipService,
      recent,
      results,
      shares,
    );
    const result = comparisonResult();
    for (const [hash, name] of [
      [A1, 'global-a.hoi4'],
      [B1, 'global-b.hoi4'],
      [H, 'global-shared.hoi4'],
      [L, 'legacy-private.hoi4'],
    ] as const)
      await recent.record({ hash, fileName: name, fileSizeBytes: 10 }, result, {
        campaignId: CAMPAIGN,
        gameVersion: '1.0',
      });
    ownership.own(A, A1, 'a-private.hoi4');
    ownership.own(A, H, 'a-shared-name.hoi4');
    ownership.own(B, B1, 'b-private.hoi4');
    ownership.own(B, H, 'b-shared-name.hoi4');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
    const restore = (name: string, value: string | undefined) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    restore('HOI4_RECENT_ANALYSES_FILE', environment.recent);
    restore('HOI4_ANALYSIS_RESULTS_DIR', environment.results);
    restore('HOI4_SHARED_ANALYSES_FILE', environment.shares);
  });

  test('Recent and reopen expose A1/H to A and B1/H to B without leaking global filenames or legacy data', async () => {
    const a = await service.list(A);
    const b = await service.list(B);

    expect(a.map((item) => item.hash).sort()).toEqual([A1, H].sort());
    expect(b.map((item) => item.hash).sort()).toEqual([B1, H].sort());
    expect(a.find((item) => item.hash === H)?.fileName).toBe(
      'a-shared-name.hoi4',
    );
    expect(b.find((item) => item.hash === H)?.fileName).toBe(
      'b-shared-name.hoi4',
    );
    expect(JSON.stringify(a)).not.toMatch(/global-b|legacy-private/);
    const reopened = await service.getResult(A, A1);
    expect(reopened?.gameVersion).toBe('1.0');
    expect(reopened).not.toHaveProperty('campaignId');
    expect((await results.get(A1))?.gameVersion).toBeUndefined();
    await expect(service.getResult(A, H)).resolves.not.toBeNull();
    await expect(service.getResult(A, B1)).resolves.toBeNull();
    await expect(service.getResult(A, L)).resolves.toBeNull();
  });

  test('storage counts and bytes are scoped to logical owned artifacts', async () => {
    const inventory = await results.storageStatus();
    const bytes = new Map(
      inventory.files.map((file) => [file.hash, file.bytes]),
    );
    const listForUser = ownership.listForUser.bind(ownership);
    jest.spyOn(ownership, 'listForUser').mockImplementation(async (id) => {
      const rows = await listForUser(id);
      return id === A ? [...rows, { ...rows[0] }] : rows;
    });
    const fullInventory = jest.spyOn(results, 'storageStatus');
    const recentList = jest.spyOn(recent, 'list');
    const inflate = jest.spyOn(results, 'getWithContext');
    const status = await service.storageStatus(A);

    expect(status.recentAnalysisCount).toBe(2);
    expect(status.persistedAnalysisCount).toBe(2);
    expect(status.persistedResultBytes).toBe(
      (bytes.get(A1) ?? 0) + (bytes.get(H) ?? 0),
    );
    expect(status.knownCampaignCount).toBe(1);
    expect(status.campaigns[0].analysisCount).toBe(2);
    expect(status.userUsage).toEqual({
      status: 'available',
      logicalBytes: bytes.get(A1)! + bytes.get(H)!,
      artifactCount: 2,
      missingCount: 0,
    });
    expect((await service.storageStatus(B)).userUsage).toEqual({
      status: 'available',
      logicalBytes: bytes.get(B1)! + bytes.get(H)!,
      artifactCount: 2,
      missingCount: 0,
    });
    expect(fullInventory).not.toHaveBeenCalled();
    expect(recentList).not.toHaveBeenCalled();
    expect(inflate).not.toHaveBeenCalled();
    expect(JSON.stringify(status)).not.toContain(B1);
  });

  test('accounts for confirmed missing files and excludes ownership revoked during measurement', async () => {
    const path = (hash: string) =>
      join(directory, 'results', `${hash}.json.gz`);
    const sharedBytes = (await files.stat(path(H))).size;
    await files.unlink(path(A1));
    expect((await service.storageStatus(A)).userUsage).toEqual({
      status: 'available',
      logicalBytes: sharedBytes,
      artifactCount: 1,
      missingCount: 1,
    });

    const measure = results.measureArtifacts.bind(results);
    jest
      .spyOn(results, 'measureArtifacts')
      .mockImplementationOnce(async (hashes) => {
        const measured = await measure(hashes);
        await ownership.remove(A, [H]);
        return measured;
      });
    expect((await service.storageStatus(A)).userUsage).toEqual({
      status: 'available',
      logicalBytes: 0,
      artifactCount: 0,
      missingCount: 1,
    });
    expect((await service.storageStatus(B)).persistedAnalysisCount).toBe(2);
  });

  test.each(['disappears', 'appears', 'changes size'])(
    'rejects inconsistent storage observations when an owned artifact %s',
    async (change) => {
      const path = join(directory, 'results', `${A1}.json.gz`);
      const payload = await files.readFile(path);
      if (change === 'appears') await files.unlink(path);

      const measure = results.measureArtifacts.bind(results);
      jest
        .spyOn(results, 'measureArtifacts')
        .mockImplementationOnce(async (hashes) => {
          const measured = await measure(hashes);
          if (change === 'disappears') await files.unlink(path);
          else if (change === 'appears') await files.writeFile(path, payload);
          // An empty gzip member changes the compressed size without changing the JSON.
          else await files.appendFile(path, gzipSync(''));
          return measured;
        });

      await expect(service.storageStatus(A)).rejects.toBeInstanceOf(
        StorageUsageUnavailableError,
      );
    },
  );

  test('fails closed for malformed ownership hashes without resolving them as paths', async () => {
    ownership.own(A, '../foreign.json.gz', 'malformed.hoi4');
    const measure = jest.spyOn(results, 'measureArtifacts');

    await expect(service.storageStatus(A)).rejects.toBeInstanceOf(
      StorageUsageUnavailableError,
    );
    expect(measure).not.toHaveBeenCalled();
  });

  test.each(['EACCES', 'EIO'])(
    '%s measurements are not reported as zero or attributed to another owner',
    async (code) => {
      const open = files.open;
      const protectedPath = join(directory, 'results', `${A1}.json.gz`);
      jest.spyOn(files, 'open').mockImplementation((path, ...args) => {
        if (path === protectedPath)
          return Promise.reject(
            Object.assign(new Error('private path'), { code }),
          );
        return open(path, ...args);
      });

      await expect(service.storageStatus(A)).rejects.toBeInstanceOf(
        StorageUsageUnavailableError,
      );
      expect((await service.storageStatus(B)).userUsage).toMatchObject({
        status: 'available',
        artifactCount: 2,
      });
    },
  );

  test('empty ownership gives verified zero even with other accounts in the store', async () => {
    const empty = await service.storageStatus('empty-user');
    expect(empty).toMatchObject({
      persistedResultBytes: 0,
      persistedAnalysisCount: 0,
      userUsage: {
        status: 'available',
        logicalBytes: 0,
        artifactCount: 0,
        missingCount: 0,
      },
    });
  });

  test('rejects a large ownership inventory before attempting any file measurement', async () => {
    for (let index = 0; index <= STORAGE_MEASUREMENT_LIMIT; index++) {
      ownership.own('large-user', digest(`large-${index}`), 'large.hoi4');
    }
    const list = jest.spyOn(ownership, 'listForUser');
    const measure = jest.spyOn(results, 'measureArtifacts');
    await expect(service.storageStatus('large-user')).rejects.toBeInstanceOf(
      StorageUsageUnavailableError,
    );
    expect(list).toHaveBeenCalledWith(
      'large-user',
      STORAGE_MEASUREMENT_LIMIT + 1,
    );
    expect(measure).not.toHaveBeenCalled();
  });

  test('coalesces simultaneous same-account reads and releases both successful and rejected work', async () => {
    const list = jest.spyOn(ownership, 'listForUser');
    const first = service.storageStatus(A);
    expect(service.storageStatus(A)).toBe(first);
    const other = service.storageStatus(B);
    expect(other).not.toBe(first);
    await Promise.all([first, other]);
    expect(list).toHaveBeenCalledTimes(2);
    list.mockRejectedValueOnce(new Error('read failed'));
    const failure = service.storageStatus(A);
    expect(failure).not.toBe(first);
    expect(service.storageStatus(A)).toBe(failure);
    await expect(failure).rejects.toThrow('read failed');
    await expect(service.storageStatus(A)).resolves.toMatchObject({
      persistedAnalysisCount: 2,
    });
    expect(list).toHaveBeenCalledTimes(4);
  });

  test('storage and bulk cleanup include owned artifacts missing global Recent metadata', async () => {
    await expect(
      results.save(X, comparisonResult(), [
        ...[A1, B1, H, L].map((hash) => ({
          hash,
          pinned: false,
          analyzedAt: '2026-01-01T00:00:00.000Z',
        })),
        { hash: X, pinned: false, analyzedAt: '2026-01-01T00:00:00.000Z' },
      ]),
    ).resolves.toBe(true);
    await expect(shares.create(X)).resolves.not.toBeNull();
    ownership.own(A, X, 'detached.hoi4');

    expect((await service.list(A)).some((item) => item.hash === X)).toBe(true);
    const status = await service.storageStatus(A);
    expect(status.persistedAnalysisCount).toBe(3);
    expect(status.cleanupEligibleCount).toBe(3);
    expect(status.unknownCampaignAnalysisCount).toBe(1);
    await expect(service.clear(A)).resolves.toEqual(
      expect.arrayContaining([A1, H, X]),
    );
    await expect(service.getResult(A, X)).resolves.toBeNull();
  });

  test('pin state is per user and foreign hashes cannot be pinned', async () => {
    await expect(service.setPinned(A, H, true)).resolves.toBe(true);
    await expect(service.setPinned(A, B1, true)).resolves.toBe(false);

    expect(
      (await service.list(A)).find((item) => item.hash === H)?.pinned,
    ).toBe(true);
    expect(
      (await service.list(B)).find((item) => item.hash === H)?.pinned,
    ).toBe(false);
  });

  test('deleting shared ownership leaves the other owner and physical artifact intact', async () => {
    const share = await shares.create(H);
    await expect(service.delete(A, H)).resolves.toBe(true);
    await expect(service.delete(A, H)).resolves.toBe(false);

    await expect(service.getResult(A, H)).resolves.toBeNull();
    await expect(service.getResult(B, H)).resolves.not.toBeNull();
    await expect(results.exists(H)).resolves.toBe(true);
    await expect(shares.getResult(share!.id)).resolves.toBeNull();
    const replacement = await shares.create(H, () =>
      ownership.hasOwnership(B, H),
    );
    expect(replacement!.id).not.toBe(share!.id);
    await expect(shares.getResult(replacement!.id)).resolves.not.toBeNull();
    // Removing owner cannot recover/recreate the old public token.
    await expect(
      shares.create(H, () => ownership.hasOwnership(A, H)),
    ).resolves.toBeNull();
  });

  test('removing the final owner leaves physical lifecycle to global retention', async () => {
    await expect(service.delete(A, A1)).resolves.toBe(true);
    await expect(service.getResult(A, A1)).resolves.toBeNull();
    await expect(results.exists(A1)).resolves.toBe(true);
  });

  test('foreign deletion cannot revoke another owner public link', async () => {
    const share = await shares.create(B1);
    await expect(service.delete(A, B1)).resolves.toBe(false);
    await expect(shares.getResult(share!.id)).resolves.not.toBeNull();
  });

  test.each(['clear', 'campaign', 'unpinned'])(
    '%s cleanup revokes affected links globally but retains co-owner access',
    async (mode) => {
      const shared = await shares.create(H);
      const foreign = await shares.create(B1);
      if (mode === 'clear') await service.clear(A);
      else if (mode === 'campaign')
        await service.deleteCampaign(
          A,
          CAMPAIGN,
          true,
          (await service.previewCampaignDeletion(A, CAMPAIGN)).confirmation,
        );
      else await service.deleteUnpinned(A);
      await expect(shares.getResult(shared!.id)).resolves.toBeNull();
      await expect(shares.getResult(foreign!.id)).resolves.not.toBeNull();
      await expect(service.getResult(B, H)).resolves.not.toBeNull();
      await expect(results.exists(H)).resolves.toBe(true);
    },
  );

  test.each(['single', 'campaign'])(
    '%s revocation write failure preserves ownership, old link and both private artifacts',
    async (mode) => {
      const share = await shares.create(H);
      const preview =
        mode === 'campaign'
          ? await service.previewCampaignDeletion(A, CAMPAIGN)
          : null;
      const rename = files.rename;
      const failure = jest
        .spyOn(files, 'rename')
        .mockImplementation((from, to) =>
          to === process.env.HOI4_SHARED_ANALYSES_FILE
            ? Promise.reject(new Error('write failed'))
            : rename(from, to),
        );
      await expect(
        preview
          ? service.deleteCampaign(A, CAMPAIGN, true, preview.confirmation)
          : service.delete(A, H),
      ).rejects.toThrow();
      failure.mockRestore();
      await expect(service.getResult(A, H)).resolves.not.toBeNull();
      await expect(service.getResult(A, A1)).resolves.not.toBeNull();
      await expect(service.getResult(B, H)).resolves.not.toBeNull();
      await expect(shares.getResult(share!.id)).resolves.not.toBeNull();
    },
  );

  test('corrupt legacy store fails closed before removing owned history', async () => {
    await files.writeFile(process.env.HOI4_SHARED_ANALYSES_FILE!, '{broken');
    const unreadable = new SharedAnalysesService(results);
    const guarded = new UserAnalysesService(
      ownership as unknown as AnalysisOwnershipService,
      recent,
      results,
      unreadable,
    );
    await expect(guarded.delete(A, H)).rejects.toThrow(
      'Share store must be repaired',
    );
    await expect(service.getResult(A, H)).resolves.not.toBeNull();
    expect(
      await files.readFile(process.env.HOI4_SHARED_ANALYSES_FILE!, 'utf8'),
    ).toBe('{broken');
  });

  test('queued share creation checks membership after private removal, not before', async () => {
    const old = await shares.create(H);
    const deletion = service.delete(A, H);
    const creation = shares.create(H, () => ownership.hasOwnership(A, H));
    await expect(deletion).resolves.toBe(true);
    await expect(creation).resolves.toBeNull();
    await expect(shares.getResult(old!.id)).resolves.toBeNull();
    const restarted = new SharedAnalysesService(results);
    await expect(restarted.getResult(old!.id)).resolves.toBeNull();
  });

  test('campaign and unpinned cleanup affect only the requesting user and protect their pins', async () => {
    await service.setPinned(A, H, true);
    await expect(
      service.deleteCampaign(
        A,
        CAMPAIGN,
        false,
        (await service.previewCampaignDeletion(A, CAMPAIGN)).confirmation,
      ),
    ).rejects.toMatchObject({ pinnedCount: 1 });
    await expect(service.deleteUnpinned(A)).resolves.toEqual([A1]);
    expect((await service.list(A)).map((item) => item.hash)).toEqual([H]);
    expect((await service.list(B)).map((item) => item.hash).sort()).toEqual(
      [B1, H].sort(),
    );
    await expect(
      service.deleteCampaign(
        A,
        CAMPAIGN,
        true,
        (await service.previewCampaignDeletion(A, CAMPAIGN)).confirmation,
      ),
    ).resolves.toEqual([H]);
    await expect(service.getResult(B, H)).resolves.not.toBeNull();
  });

  test('campaign preview reconstructs a detached member and binds deletion to the full scope', async () => {
    const original = await service.previewCampaignDeletion(A, CAMPAIGN);
    expect(original.analysisCount).toBe(2);
    await expect(
      results.save(
        X,
        comparisonResult(),
        [A1, B1, H, L, X].map((hash) => ({
          hash,
          analyzedAt: '2026-01-01T00:00:00Z',
        })),
        {
          comparisonContext: { campaignId: CAMPAIGN, gameVersion: '1.0' },
        },
      ),
    ).resolves.toBe(true);
    ownership.own(A, X, 'detached.hoi4');
    const shared = await shares.create(H);
    expect(recent.metadataSnapshot().some((item) => item.hash === X)).toBe(
      false,
    );
    expect(
      (await ownership.listForUser(A)).find((row) => row.analysisHash === X)
        ?.historyMetadata,
    ).toBeUndefined();
    await expect(
      service.deleteCampaign(A, CAMPAIGN, true, original.confirmation),
    ).rejects.toBeInstanceOf(CampaignDeletionScopeChangedError);
    expect(await ownership.hasOwnership(A, A1)).toBe(true);
    expect(await ownership.hasOwnership(A, X)).toBe(true);
    await expect(shares.getResult(shared!.id)).resolves.not.toBeNull();

    const preview = await service.previewCampaignDeletion(A, CAMPAIGN);
    expect(preview.analysisCount).toBe(3);
    expect(preview.confirmation).not.toBe(original.confirmation);
    await expect(
      service.deleteCampaign(B, CAMPAIGN, true, preview.confirmation),
    ).rejects.toBeInstanceOf(CampaignDeletionScopeChangedError);
    await expect(
      service.deleteCampaign(A, CAMPAIGN, true, preview.confirmation),
    ).resolves.toEqual(expect.arrayContaining([A1, H, X]));
    await expect(shares.getResult(shared!.id)).resolves.toBeNull();
    expect(await ownership.hasOwnership(B, H)).toBe(true);
  });

  test('legacy storage resolves a readable detached campaign member before history has been opened', async () => {
    await results.save(X, comparisonResult(), references, {
      comparisonContext: context,
    });
    await ownership.remove(A, [H]);
    ownership.own(A, X, 'detached.hoi4');
    expect(recent.metadataSnapshot().some((item) => item.hash === X)).toBe(
      false,
    );
    const hydrate = jest.spyOn(ownership, 'setHistoryMetadata');
    await expect(service.storageStatus(A)).resolves.toMatchObject({
      recentAnalysisCount: 2,
      unknownCampaignAnalysisCount: 0,
      campaigns: [
        { campaignId: CAMPAIGN, analysisCount: 2, persistedAnalysisCount: 2 },
      ],
    });
    expect(hydrate).not.toHaveBeenCalled();
  });

  test.each(['stat', 'read'])(
    'EIO during %s on a detached member prevents a preview token and every destructive operation',
    async (phase) => {
      await results.save(X, comparisonResult(), references, {
        comparisonContext: context,
      });
      await ownership.remove(A, [H]);
      ownership.own(A, X, 'detached.hoi4', true);
      const share = await shares.create(A1);
      const preview = await service.previewCampaignDeletion(A, CAMPAIGN);
      expect(preview.analysisCount).toBe(2);
      const mutate = jest.spyOn(ownership, 'withLockedOwnership');
      const revoke = jest.spyOn(shares, 'withRemovalRevocation');
      const unreadable = join(directory, 'results', `${X}.json.gz`);
      const failure = () =>
        Promise.reject(
          Object.assign(new Error('fixture EIO'), { code: 'EIO' }),
        );
      if (phase === 'stat') {
        const lstat = files.lstat;
        jest
          .spyOn(files, 'lstat')
          .mockImplementation((path, options) =>
            path === unreadable ? failure() : lstat(path, options),
          );
      } else {
        const readFile = files.readFile;
        jest
          .spyOn(files, 'readFile')
          .mockImplementation((path, options) =>
            path === unreadable ? failure() : readFile(path, options),
          );
      }

      const message =
        phase === 'stat'
          ? 'fixture EIO'
          : 'Could not verify stored analysis history';
      await expect(
        service.previewCampaignDeletion(A, CAMPAIGN),
      ).rejects.toThrow(message);
      await expect(
        service.deleteCampaign(A, CAMPAIGN, true, preview.confirmation),
      ).rejects.toThrow(message);
      await expect(service.storageStatus(A)).rejects.toThrow(message);
      expect(mutate).not.toHaveBeenCalled();
      expect(revoke).not.toHaveBeenCalled();
      expect(
        (await ownership.listForUser(A)).map(({ analysisHash, pinned }) => [
          analysisHash,
          pinned,
        ]),
      ).toEqual([
        [A1, false],
        [X, true],
      ]);
      await expect(shares.getResult(share!.id)).resolves.not.toBeNull();
    },
  );

  test('unpinned preview remains authoritative beyond the measurement budget and rejects drift', async () => {
    for (let index = 0; index <= STORAGE_MEASUREMENT_LIMIT; index++)
      ownership.own(
        'bulk',
        digest(`bulk-${index}`),
        'fixture.hoi4',
        index === 0,
      );
    await expect(service.storageStatus('bulk')).rejects.toBeInstanceOf(
      StorageUsageUnavailableError,
    );
    const preview = await service.previewUnpinnedDeletion('bulk');
    expect(preview).toMatchObject({
      analysisCount: 1000,
      pinnedAnalysisCount: 1,
    });
    await ownership.setPinned('bulk', digest('bulk-1'), true);
    await expect(
      service.deleteUnpinned('bulk', preview.confirmation),
    ).rejects.toBeInstanceOf(CampaignDeletionScopeChangedError);
    expect(await ownership.listForUser('bulk')).toHaveLength(1001);
  });

  test.each([false, true])(
    'a full ten-connection pool can finish a campaign transaction (file changed: %s)',
    async (changed) => {
      const artifactReadStarted = barrier();
      const pinsQueued = barrier();
      const accountLocked = barrier();
      const transactionEnded = barrier();
      const artifactWaitingForConnection = barrier();
      let locked = false;
      let pinsWaiting = 0;
      let finalStatement = '';
      let deleted = false;
      const rows = [
        {
          analysisHash: A1,
          fileName: 'fixture.hoi4',
          analyzedAt: new Date('2026-01-01'),
          pinned: false,
        },
      ];
      const query = jest.fn(async (sql: string) => {
        if (
          sql.startsWith('SELECT DISTINCT') &&
          !sql.includes('WHERE pinned')
        ) {
          artifactReadStarted.release();
          await pinsQueued.wait;
          artifactWaitingForConnection.release();
          await transactionEnded.wait;
          return { rows: [{ analysisHash: A1 }] };
        }
        if (sql.startsWith('UPDATE analysis_ownership')) {
          expect(locked).toBe(true);
          if (++pinsWaiting === 9) pinsQueued.release();
          await transactionEnded.wait;
          return { rows: deleted ? [] : [{ analysisHash: A1 }] };
        }
        if (sql.includes('LEFT JOIN analyses')) return { rows };
        if (sql.includes('= ANY') && !sql.includes('WHERE pinned'))
          return { rows };
        return { rows: [] };
      });
      const transactionQuery = jest.fn(async (sql: string) => {
        if (sql.startsWith('SELECT 1 FROM analysis_ownership')) {
          locked = true;
          accountLocked.release();
          // Occupy all remaining connections before moving to revalidation.
          await artifactWaitingForConnection.wait;
        }
        if (sql.includes('LEFT JOIN analyses')) return { rows };
        if (sql.startsWith('DELETE')) return { rows: [{ analysisHash: A1 }] };
        if (sql === 'COMMIT' || sql === 'ROLLBACK') {
          finalStatement = sql;
          deleted = sql === 'COMMIT';
        }
        return { rows: [] };
      });
      const pool = {
        query,
        connect: () =>
          Promise.resolve({
            query: transactionQuery,
            release: () => {
              locked = false;
              transactionEnded.release();
            },
          }),
      };
      const database = new DatabaseService(
        { enabled: true, connectionString: 'mock' },
        () => pool as unknown as DatabasePool,
      );
      await database.onModuleInit();
      const dbOwnership = new AnalysisOwnershipService(
        new AnalysisOwnershipRepository(database),
      );
      const dbResults = new PersistedAnalysisResultService(dbOwnership);
      const users = new UserAnalysesService(
        dbOwnership,
        recent,
        dbResults,
        shares,
      );
      const share = await shares.create(A1);
      const preview = await users.previewCampaignDeletion(A, CAMPAIGN);
      if (changed) {
        const stat = dbResults.historyArtifactStat.bind(dbResults);
        jest
          .spyOn(dbResults, 'historyArtifactStat')
          .mockImplementation((hash) =>
            locked ? Promise.resolve(null) : stat(hash),
          );
      }
      const reconcile = dbResults.reconcile(references);
      await artifactReadStarted.wait;
      const removal = users.deleteCampaign(
        A,
        CAMPAIGN,
        false,
        preview.confirmation,
      );
      const outcome = changed
        ? expect(removal).rejects.toBeInstanceOf(
            CampaignDeletionScopeChangedError,
          )
        : expect(removal).resolves.toEqual([A1]);
      await accountLocked.wait;
      const pins = Array.from({ length: 9 }, () =>
        users.setPinned(A, A1, false),
      );
      await Promise.all([outcome, reconcile, ...pins]);
      expect(pinsWaiting).toBe(9);
      expect(finalStatement).toBe(changed ? 'ROLLBACK' : 'COMMIT');
      expect(
        transactionQuery.mock.calls.some(([sql]) => sql.startsWith('DELETE')),
      ).toBe(!changed);
      const publicResult = await shares.getResult(share!.id);
      if (changed) expect(publicResult).not.toBeNull();
      else expect(publicResult).toBeNull();
    },
  );

  test('rejects a pinned-state or ownership change without removing any other member', async () => {
    const preview = await service.previewCampaignDeletion(A, CAMPAIGN);
    await ownership.setPinned(A, H, true);
    await expect(
      service.deleteCampaign(A, CAMPAIGN, true, preview.confirmation),
    ).rejects.toBeInstanceOf(CampaignDeletionScopeChangedError);
    const afterPin = await service.previewCampaignDeletion(A, CAMPAIGN);
    await ownership.remove(A, [A1]);
    await expect(
      service.deleteCampaign(A, CAMPAIGN, true, afterPin.confirmation),
    ).rejects.toBeInstanceOf(CampaignDeletionScopeChangedError);
    expect(await ownership.hasOwnership(A, H)).toBe(true);
  });

  test('ownership database failure fails closed before private result access', async () => {
    jest
      .spyOn(ownership, 'hasOwnership')
      .mockRejectedValueOnce(new Error('database unavailable'));
    const get = jest.spyOn(results, 'getWithContext');

    await expect(service.getResult(A, A1)).rejects.toThrow(
      'database unavailable',
    );
    expect(get).not.toHaveBeenCalled();
  });
});
