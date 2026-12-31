import type { RulingIdeology } from "@/types";
import type { EconomyResource } from "@/types/economy";

export const BRIEFING_SECTIONS = [
  "context", "industry", "military", "manpower", "political", "resources", "international",
] as const;

export type BriefingSectionId = (typeof BRIEFING_SECTIONS)[number];
export type BriefingMode = "compact" | "detailed";

export interface BriefingOptions<Section extends string = BriefingSectionId> {
  mode: BriefingMode;
  sections: readonly Section[];
}

export interface BriefingSnapshot {
  country: { tag: string; name: string | null };
  date: string | null;
  gameVersion: string | null;
  industry: {
    civilian: number | null;
    military: number | null;
    dockyards: number | null;
    effectiveCivilian: number | null;
    effectiveMilitary: number | null;
    assignedDockyards: number | null;
    legacyEstimates: boolean;
    shipProduction: number | null;
    shipRepair: number | null;
  };
  military: {
    divisions: number | null;
    aircraft: number | null;
    ships: number | null;
  };
  manpower: {
    recordedByContributor: number | null;
    divisions: { current: number | null; required: number | null; missing: number | null };
  };
  ideology: RulingIdeology | null;
  resources: Array<{
    resource: EconomyResource;
    balance: number | null;
    available: number | null;
    projects: number | null;
    production: number | null;
  }>;
  stockpile: {
    entries: Array<{ name: string; amount: number }>;
    otherDefinitions: number;
    unresolvedEntries: number;
  };
}

export type BriefingTranslate = (key: string, options?: { count: number }) => string;
