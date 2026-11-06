import type { RecentAnalysis } from './recent-analyses.service';

export interface AnalysisStorageCampaign {
  campaignId: string;
  playerCountryTag: string | null;
  analysisCount: number;
  persistedAnalysisCount: number;
  pinnedAnalysisCount: number;
  sharedAnalysisCount: number;
  resultBytes: number;
  firstGameDate: string | null;
  latestGameDate: string | null;
}

export type AnalysisStorageUserUsage =
  | {
      status: 'available';
      logicalBytes: number;
      artifactCount: number;
      missingCount: number;
    }
  | { status: 'unavailable' };

export type UnpinnedDeletionPreview = Pick<
  AnalysisStorageCampaign,
  'analysisCount' | 'pinnedAnalysisCount' | 'sharedAnalysisCount'
> & { confirmation: string; shareStatusReliable: boolean };

export type CampaignDeletionPreview = Omit<
  AnalysisStorageCampaign,
  'persistedAnalysisCount' | 'resultBytes'
> &
  UnpinnedDeletionPreview;

export interface AnalysisStorageStatus {
  /** Byte totals describe either the global store or the user's logical set. */
  storageAccounting: 'global_physical_artifacts' | 'owned_logical_artifacts';
  /** The configured ceiling applies to the shared deduplicated artifact store. */
  storageLimitScope: 'global_physical_artifacts';
  recentAnalysisCount: number;
  persistedAnalysisCount: number;
  persistedResultBytes: number;
  /** Logical sizes of owned compressed artifacts, independent of the global limit. */
  userUsage?: AnalysisStorageUserUsage;
  maxPersistedResultBytes: number;
  knownCampaignCount: number;
  unknownCampaignAnalysisCount: number;
  pinnedAnalysisCount: number;
  unpinnedAnalysisCount: number;
  sharedAnalysisCount: number;
  cleanupEligibleCount: number;
  shareStatusReliable: boolean;
  campaigns: AnalysisStorageCampaign[];
}

export interface AnalysisStorageMutationResult {
  deletedCount: number;
  items: RecentAnalysis[];
  storage: AnalysisStorageStatus | null;
}
