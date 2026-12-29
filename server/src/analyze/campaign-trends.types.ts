export interface CampaignTrendMetrics {
  activeCountries: number | null;
  divisions: number | null;
  manpowerInField: number | null;
  aircraft: number | null;
  ships: number | null;
  militaryFactories: number | null;
  civilianFactories: number | null;
  dockyards: number | null;
}

export interface CountryTrendMetrics {
  divisions: number | null;
  manpowerInField: number | null;
  aircraft: number | null;
  ships: number | null;
  militaryFactories: number | null;
  civilianFactories: number | null;
  dockyards: number | null;
  calculatedCasualties: number | null;
}

export interface CampaignTrendCountry {
  tag: string;
  metrics: CountryTrendMetrics;
  economy?: import('./economy-ledger-projection').EconomyLedger;
}

export interface CampaignTrendSnapshot {
  hash: string;
  fileName: string;
  gameDate: string;
  analyzedAt: string;
  gameVersion: string | null;
  industryAccountingVersion?: 2;
  metrics: CampaignTrendMetrics;
  countries: CampaignTrendCountry[];
}

export interface CampaignTrend {
  key: string;
  campaignId: string | null;
  playerCountryTag: string | null;
  relationship: 'known' | 'unknown';
  snapshotCount: number;
  firstGameDate: string | null;
  latestGameDate: string | null;
  gameVersions: string[];
  snapshots: CampaignTrendSnapshot[];
}

export interface CampaignTrendsDto {
  snapshotCount: number;
  campaigns: CampaignTrend[];
}

export interface CampaignEquipmentTrendDefinition {
  equipmentDefinition: string;
  stockpileBalance: (number | null)[];
  activeFactories: (number | null)[];
  /** Legacy ID: saved-derived speed/cost rates; unknown/incomplete stays null. */
  currentItemsPerDay: (number | null)[];
  /** Saved-rate data coverage, not runtime validation. */
  productionRateComplete: (boolean | null)[];
}

export interface CampaignEquipmentTrendsDto {
  campaignKey: string;
  countryTag: string;
  snapshotHashes: string[];
  definitions: CampaignEquipmentTrendDefinition[];
}
