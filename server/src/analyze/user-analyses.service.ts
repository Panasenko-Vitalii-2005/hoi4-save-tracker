import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { AnalyzeResult } from '../hoi4/hoi4-parser';
import { numericSaveGameVersion } from '../hoi4/save-comparison-context';
import { normalizeAnalysisHash } from './analysis-hash';
import {
  type AnalysisOwnership,
  AnalysisOwnershipService,
} from './analysis-ownership.service';
import type {
  AnalysisStorageCampaign,
  AnalysisStorageStatus,
  CampaignDeletionPreview,
  UnpinnedDeletionPreview,
} from './analysis-storage.types';
import { PersistedAnalysisResultService } from './persisted-analysis-result.service';
import {
  normalizeCampaignId,
  PinnedCampaignAnalysesError,
  type RecentAnalysis,
  RecentAnalysesService,
} from './recent-analyses.service';
import { SharedAnalysesService } from './shared-analyses.service';
import {
  historySummary,
  sameFingerprint,
  summaryFromResult,
  type OwnedHistorySummary,
} from './owned-analysis-history';

type GameDate = readonly [number, number, number];
type CampaignMember = Pick<
  RecentAnalysis,
  'hash' | 'gameDate' | 'playerCountryTag' | 'pinned'
>;
type StoredHistory = CampaignMember & Pick<RecentAnalysis, 'campaignId'>;

// A storage read fetches at most 11 indexed pages (including a sentinel row)
// and opens at most 1,000 artifacts. This is a measurement budget, not a quota.
export const STORAGE_MEASUREMENT_LIMIT = 1_000;
export class StorageUsageUnavailableError extends Error {}
export class CampaignDeletionScopeChangedError extends Error {}

function gameDate(value: string): GameDate | null {
  const match = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/.exec(value);
  if (!match) return null;
  const date = match.slice(1).map(Number) as [number, number, number];
  return date[0] > 0 &&
    date[1] >= 1 &&
    date[1] <= 12 &&
    date[2] >= 1 &&
    date[2] <= 31
    ? date
    : null;
}

function compareGameDates(left: string, right: string): number {
  const a = gameDate(left);
  const b = gameDate(right);
  if (!a) return b ? 1 : left.localeCompare(right);
  if (!b) return -1;
  for (let index = 0; index < a.length; index += 1)
    if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

function campaignSummary(
  campaignId: string,
  members: readonly CampaignMember[],
  shared: ReadonlySet<string>,
) {
  const tags = new Set(
    members.flatMap((member) =>
      member.playerCountryTag ? [member.playerCountryTag] : [],
    ),
  );
  const dates = members
    .map((member) => member.gameDate)
    .filter((date) => gameDate(date))
    .sort(compareGameDates);
  return {
    campaignId,
    playerCountryTag: tags.size === 1 ? [...tags][0] : null,
    analysisCount: members.length,
    pinnedAnalysisCount: members.filter((member) => member.pinned).length,
    sharedAnalysisCount: members.filter((member) => shared.has(member.hash))
      .length,
    firstGameDate: dates[0] ?? null,
    latestGameDate: dates.at(-1) ?? null,
  };
}

function deletionConfirmation(
  userId: string,
  scope: string,
  members: readonly Pick<CampaignMember, 'hash' | 'pinned'>[],
): string {
  const identities = members
    .map(({ hash, pinned }) => `${hash}:${Number(pinned)}`)
    .sort();
  return createHash('sha256')
    .update(JSON.stringify([userId, scope, identities]))
    .digest('hex');
}

function unpinnedMembers(rows: readonly AnalysisOwnership[]) {
  return rows
    .filter((row) => !row.pinned)
    .map(({ analysisHash, pinned }) => ({ hash: analysisHash, pinned }));
}

function sameArtifactStat(left: Stats | null, right: Stats | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

/** Builds the private, per-user view over globally deduplicated result storage. */
@Injectable()
export class UserAnalysesService {
  private readonly storageReads = new Map<
    string,
    Promise<AnalysisStorageStatus>
  >();
  constructor(
    private readonly ownership: AnalysisOwnershipService,
    private readonly recent: RecentAnalysesService,
    private readonly results: PersistedAnalysisResultService,
    private readonly shares: SharedAnalysesService,
  ) {}

  async list(userId: string): Promise<RecentAnalysis[]> {
    const [metadata, ownerships] = await Promise.all([
      this.recent.list(),
      this.ownership.listForUser(userId),
    ]);
    const items = await this.project(userId, metadata, ownerships);
    // Hydration never creates ownership. Re-check membership after filesystem work
    // so a concurrent private deletion cannot reappear through a stale list.
    const owned = await this.ownership.ownedHashes(
      userId,
      items.map((item) => item.hash),
    );
    return items.filter((item) => owned.has(item.hash));
  }

  private async project(
    userId: string,
    metadata: readonly RecentAnalysis[],
    ownerships: readonly AnalysisOwnership[],
  ): Promise<RecentAnalysis[]> {
    const byHash = new Map(metadata.map((item) => [item.hash, item]));
    const items: RecentAnalysis[] = [];
    // Sequential legacy hydration bounds inflation memory to one result at a time.
    // Warm discovery does only indexed metadata queries and per-owned-file stats.
    for (const owned of ownerships) {
      const recent = byHash.get(owned.analysisHash);
      let summary: OwnedHistorySummary | undefined =
        owned.historyMetadata?.summary ??
        (recent ? historySummary(recent) : undefined);
      let available = false;
      const fingerprint = await this.results.fingerprint(owned.analysisHash);
      if (
        fingerprint &&
        owned.historyMetadata &&
        sameFingerprint(fingerprint, owned.historyMetadata.fingerprint)
      ) {
        available = true;
      } else if (fingerprint) {
        const persisted = await this.results.getWithContext(owned.analysisHash);
        const after = await this.results.fingerprint(owned.analysisHash);
        if (persisted && after && sameFingerprint(fingerprint, after)) {
          const recovered = summaryFromResult(
            persisted.result,
            summary?.fileSizeBytes ?? owned.canonicalFileSizeBytes ?? null,
            persisted.comparisonContext,
          );
          if (recovered) {
            summary = recovered;
            if (
              !(await this.ownership.setHistoryMetadata(
                userId,
                owned.analysisHash,
                { version: 1, summary, fingerprint: after },
              ))
            )
              continue;
            available = true;
          }
        }
      }
      // Without either genuine metadata or a readable artifact there is nothing
      // truthful to put in a Recent row. Ownership remains in storage/cleanup counts.
      if (!summary) continue;
      items.push({
        ...summary,
        hash: owned.analysisHash,
        fileName: owned.fileName ?? 'Stored analysis',
        analyzedAt: owned.analyzedAt,
        pinned: owned.pinned,
        hasPersistedResult: available,
      });
    }
    return items;
  }

  private recentSummaries(
    rows: readonly AnalysisOwnership[],
  ): Map<string, OwnedHistorySummary> {
    const hashes = new Set(rows.map(({ analysisHash }) => analysisHash));
    return new Map(
      this.recent
        .metadataSnapshot()
        .filter(({ hash }) => hashes.has(hash))
        .map((item) => [item.hash, historySummary(item)]),
    );
  }

  private async resolveStoredHistory(
    rows: readonly AnalysisOwnership[],
    recent: ReadonlyMap<string, OwnedHistorySummary>,
  ) {
    const members: StoredHistory[] = [];
    const artifacts = new Map<string, Stats | null>();
    for (const row of rows) {
      const hash = row.analysisHash;
      const before = await this.results.historyArtifactStat(hash);
      artifacts.set(hash, before);
      let summary = row.historyMetadata?.summary ?? recent.get(hash);
      if (
        before &&
        (row.historyMetadata?.summary.campaignId === undefined ||
          !sameFingerprint(
            {
              bytes: before.size,
              mtimeMs: before.mtimeMs,
              ctimeMs: before.ctimeMs,
            },
            row.historyMetadata.fingerprint,
          ))
      ) {
        const persisted = await this.results.readHistoryArtifact(hash);
        const after = await this.results.historyArtifactStat(hash);
        summary =
          summaryFromResult(
            persisted.result,
            summary?.fileSizeBytes ?? row.canonicalFileSizeBytes ?? null,
            persisted.comparisonContext,
          ) ?? undefined;
        if (!summary || !sameArtifactStat(before, after))
          throw new StorageUsageUnavailableError(
            'Could not verify stored analysis history',
          );
      }
      if (summary)
        members.push({
          hash,
          pinned: row.pinned,
          campaignId: summary.campaignId,
          gameDate: summary.gameDate,
          playerCountryTag: summary.playerCountryTag,
        });
    }
    return { members, artifacts };
  }

  async getResult(userId: string, hash: string): Promise<AnalyzeResult | null> {
    if (!(await this.ownership.hasOwnership(userId, hash))) return null;
    const stored = await this.results.getWithContext(hash);
    if (!stored) return null;
    const { result, comparisonContext } = stored;
    if (result.gameVersion) return result;
    const gameVersion = numericSaveGameVersion(comparisonContext.gameVersion);
    return gameVersion ? { ...result, gameVersion } : result;
  }

  storageStatus(userId: string, fresh = false): Promise<AnalysisStorageStatus> {
    const pending = this.storageReads.get(userId);
    if (pending && !fresh) return pending;
    // Disconnecting one caller does not cancel the bounded work for others.
    // Only in-flight work is shared; never reuse a completed measurement.
    const read = this.readStorageStatus(userId).finally(() => {
      if (this.storageReads.get(userId) === read)
        this.storageReads.delete(userId);
    });
    this.storageReads.set(userId, read);
    return read;
  }

  private async readStorageStatus(
    userId: string,
  ): Promise<AnalysisStorageStatus> {
    const [ownershipRows, shareProtection] = await Promise.all([
      this.ownership.listForUser(userId, STORAGE_MEASUREMENT_LIMIT + 1),
      this.shares.protection(),
    ]);
    if (ownershipRows.length > STORAGE_MEASUREMENT_LIMIT)
      throw new StorageUsageUnavailableError(
        'Storage measurement budget exceeded',
      );
    const byHash = new Map<string, AnalysisOwnership>();
    for (const row of ownershipRows) {
      const hash = row.analysisHash;
      if (typeof hash === 'string' && normalizeAnalysisHash(hash) === hash)
        byHash.set(hash, row);
      else throw new StorageUsageUnavailableError('Invalid storage ownership');
    }

    const hashes = [...byHash.keys()];
    const { maxBytes, sizes } = await this.results.measureArtifacts(hashes);
    const candidates = [...byHash.values()];
    const { members, artifacts } = await this.resolveStoredHistory(
      candidates,
      this.recentSummaries(candidates),
    );
    // Do not report an artifact if ownership was removed during either read.
    const stillOwned = await this.ownership.ownedHashes(userId, hashes);
    const ownerships = candidates.filter(({ analysisHash }) =>
      stillOwned.has(analysisHash),
    );
    const resultFiles = new Map<string, number>();
    let resultBytes = 0;
    let missingCount = 0;
    for (const { analysisHash: hash } of ownerships) {
      const size = sizes.get(hash);
      const artifact = artifacts.get(hash);
      const historySize = artifact === null ? 'missing' : artifact?.size;
      if (historySize === undefined || size !== historySize)
        throw new StorageUsageUnavailableError(
          'Owned storage measurement unavailable',
        );
      if (size === 'missing') missingCount++;
      else {
        resultFiles.set(hash, size);
        resultBytes += size;
      }
    }
    if (!Number.isSafeInteger(resultBytes))
      throw new Error('Analysis storage total exceeds the supported range');

    const shared = new Set(
      shareProtection.references
        .filter((reference) => stillOwned.has(reference.hash))
        .map((reference) => reference.hash),
    );
    const groups = new Map<string, CampaignMember[]>();
    let recentAnalysisCount = 0;
    let knownCampaignAnalysisCount = 0;
    for (const member of members) {
      if (!stillOwned.has(member.hash)) continue;
      recentAnalysisCount++;
      if (!member.campaignId) continue;
      knownCampaignAnalysisCount++;
      const group = groups.get(member.campaignId) ?? [];
      group.push(member);
      groups.set(member.campaignId, group);
    }
    const campaigns: AnalysisStorageCampaign[] = [...groups.entries()]
      .map(([campaignId, group]) => ({
        ...campaignSummary(campaignId, group, shared),
        persistedAnalysisCount: group.filter((item) =>
          resultFiles.has(item.hash),
        ).length,
        resultBytes: group.reduce(
          (total, item) => total + (resultFiles.get(item.hash) ?? 0),
          0,
        ),
      }))
      .sort(
        (left, right) =>
          right.analysisCount - left.analysisCount ||
          left.campaignId.localeCompare(right.campaignId),
      );
    const pinnedAnalysisCount = ownerships.filter((item) => item.pinned).length;
    return {
      storageAccounting: 'owned_logical_artifacts',
      storageLimitScope: 'global_physical_artifacts',
      recentAnalysisCount,
      persistedAnalysisCount: resultFiles.size,
      persistedResultBytes: resultBytes,
      userUsage: {
        status: 'available',
        logicalBytes: resultBytes,
        artifactCount: resultFiles.size,
        missingCount,
      },
      maxPersistedResultBytes: maxBytes,
      knownCampaignCount: campaigns.length,
      unknownCampaignAnalysisCount:
        ownerships.length - knownCampaignAnalysisCount,
      pinnedAnalysisCount,
      unpinnedAnalysisCount: ownerships.length - pinnedAnalysisCount,
      sharedAnalysisCount: ownerships.filter((item) =>
        shared.has(item.analysisHash),
      ).length,
      cleanupEligibleCount: ownerships.length - pinnedAnalysisCount,
      shareStatusReliable: shareProtection.reliable,
      campaigns,
    };
  }

  async setPinned(
    userId: string,
    hash: string,
    pinned: boolean,
  ): Promise<boolean> {
    const found = await this.ownership.setPinned(userId, hash, pinned);
    if (found) await this.syncGlobalPins([hash]);
    return found;
  }

  async delete(userId: string, hash: string): Promise<boolean> {
    return (await this.remove(userId, [hash])).length === 1;
  }

  async clear(userId: string): Promise<string[]> {
    return this.remove(
      userId,
      (await this.ownership.listForUser(userId)).map(
        (item) => item.analysisHash,
      ),
    );
  }

  async deleteCampaign(
    userId: string,
    campaignId: string,
    includePinned: boolean,
    confirmation: string,
  ): Promise<string[]> {
    const key = normalizeCampaignId(campaignId);
    if (!key) throw new TypeError('Invalid campaign id');
    const snapshot = await this.ownership.listForUser(userId);
    const recent = this.recentSummaries(snapshot);
    const { members, artifacts } = await this.resolveStoredHistory(
      snapshot,
      recent,
    );
    const targets = members.filter((item) => item.campaignId === key);
    return this.removeConfirmed(userId, key, confirmation, async (rows) => {
      if (!isDeepStrictEqual(snapshot, rows))
        throw new CampaignDeletionScopeChangedError();
      // Direct stats cannot wait on the artifact queue or take a pool connection.
      for (const [hash, before] of artifacts) {
        if (
          !sameArtifactStat(
            before,
            await this.results.historyArtifactStat(hash),
          )
        )
          throw new CampaignDeletionScopeChangedError();
      }
      if (!isDeepStrictEqual(recent, this.recentSummaries(rows)))
        throw new CampaignDeletionScopeChangedError();
      const pinnedCount = targets.filter((item) => item.pinned).length;
      if (pinnedCount > 0 && !includePinned)
        throw new PinnedCampaignAnalysesError(pinnedCount);
      return targets;
    });
  }

  private async removeConfirmed(
    userId: string,
    scope: string,
    confirmation: string,
    select: (
      rows: AnalysisOwnership[],
    ) =>
      | readonly Pick<CampaignMember, 'hash' | 'pinned'>[]
      | Promise<readonly Pick<CampaignMember, 'hash' | 'pinned'>[]>,
  ): Promise<string[]> {
    const removed = await this.shares.withRemovalRevocation((revoke) =>
      this.ownership.withLockedOwnership(userId, async (rows, remove) => {
        const targets = await select(rows);
        if (
          !targets.length ||
          deletionConfirmation(userId, scope, targets) !== confirmation
        )
          throw new CampaignDeletionScopeChangedError();
        const hashes = targets.map((item) => item.hash);
        const deleted = await remove(hashes);
        if (deleted.length !== hashes.length)
          throw new CampaignDeletionScopeChangedError();
        // Ownership remains locked and the DELETE is invisible until commit.
        // A failed share revocation rolls back the ownership change.
        await revoke(hashes);
        return deleted;
      }),
    );
    await this.syncGlobalPins(removed);
    return removed;
  }

  async previewCampaignDeletion(
    userId: string,
    campaignId: string,
  ): Promise<CampaignDeletionPreview> {
    const key = normalizeCampaignId(campaignId);
    if (!key) throw new TypeError('Invalid campaign id');
    const rows = await this.ownership.listForUser(userId);
    const history = await this.resolveStoredHistory(
      rows,
      this.recentSummaries(rows),
    );
    const targets = history.members.filter((item) => item.campaignId === key);
    const owned = await this.ownership.ownedHashes(
      userId,
      targets.map((item) => item.hash),
    );
    const members = targets.filter((item) => owned.has(item.hash));
    const protection = await this.shares.protection();
    return {
      ...campaignSummary(
        key,
        members,
        new Set(protection.references.map(({ hash }) => hash)),
      ),
      confirmation: deletionConfirmation(userId, key, members),
      shareStatusReliable: protection.reliable,
    };
  }

  async previewUnpinnedDeletion(
    userId: string,
  ): Promise<UnpinnedDeletionPreview> {
    const rows = await this.ownership.listForUser(userId);
    const targets = unpinnedMembers(rows);
    const protection = await this.shares.protection();
    const shared = new Set(protection.references.map(({ hash }) => hash));
    return {
      analysisCount: targets.length,
      pinnedAnalysisCount: rows.length - targets.length,
      sharedAnalysisCount: targets.filter(({ hash }) => shared.has(hash))
        .length,
      shareStatusReliable: protection.reliable,
      confirmation: deletionConfirmation(userId, 'unpinned', targets),
    };
  }

  async deleteUnpinned(
    userId: string,
    confirmation?: string,
  ): Promise<string[]> {
    if (confirmation !== undefined)
      return this.removeConfirmed(
        userId,
        'unpinned',
        confirmation,
        unpinnedMembers,
      );
    return this.remove(
      userId,
      unpinnedMembers(await this.ownership.listForUser(userId)).map(
        ({ hash }) => hash,
      ),
    );
  }

  private async remove(
    userId: string,
    hashes: readonly string[],
  ): Promise<string[]> {
    const removed = await this.shares.revokeForRemoval(
      async () => [...(await this.ownership.ownedHashes(userId, hashes))],
      (owned) => this.ownership.remove(userId, owned),
    );
    await this.syncGlobalPins(removed);
    // Ownership deletion intentionally does not delete a globally deduplicated
    // blob. Existing retention/share reconciliation remains its lifecycle owner.
    return removed;
  }

  private async syncGlobalPins(hashes: readonly string[]): Promise<void> {
    if (hashes.length === 0) return;
    const pinned = await this.ownership.pinnedHashes(hashes);
    await this.recent.setPinnedStates(
      new Map(hashes.map((hash) => [hash, pinned.has(hash)])),
    );
  }
}
