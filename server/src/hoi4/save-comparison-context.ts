import { readDirectScalar } from './naval-loss/global-history.parser';

export interface SaveComparisonContext {
  campaignId: string | null;
  gameVersion: string | null;
  playerCountryTag?: string | null;
}

const CONTEXT_PREFIX_BYTES = 64 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function unknownSaveComparisonContext(): SaveComparisonContext {
  return { campaignId: null, gameVersion: null };
}

function campaignId(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value)
    ? value.toLowerCase()
    : null;
}

function gameVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized &&
    normalized.length <= 256 &&
    !Array.from(normalized).some((character) => character.charCodeAt(0) < 32)
    ? normalized
    : null;
}

/** Expose the numeric version without the release name, build hash or checksum. */
export function numericSaveGameVersion(
  version: string | null,
): string | undefined {
  return /(?:^v?|\sv)(\d{1,6}(?:\.\d{1,6}){1,3})(?:\.[a-f\d]{4,16})?(?=$|[ \t(])/i.exec(
    version ?? '',
  )?.[1];
}

function playerCountryTag(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z][A-Z0-9]{2}$/.test(value)
    ? value
    : null;
}

/** Read immutable comparison context from the decoded save while it is in memory. */
export function parseSaveComparisonContext(
  saveText: string,
): SaveComparisonContext {
  const end = Math.min(saveText.length, CONTEXT_PREFIX_BYTES);
  return {
    campaignId: campaignId(
      readDirectScalar(saveText, 0, end, 'game_unique_id'),
    ),
    gameVersion: gameVersion(readDirectScalar(saveText, 0, end, 'version')),
    playerCountryTag: playerCountryTag(
      readDirectScalar(saveText, 0, end, 'player'),
    ),
  };
}

/** Strict persisted/Worker boundary validation. */
export function normalizeSaveComparisonContext(
  value: unknown,
): SaveComparisonContext | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const normalizedCampaignId =
    record.campaignId == null ? null : campaignId(record.campaignId);
  const normalizedGameVersion =
    record.gameVersion == null ? null : gameVersion(record.gameVersion);
  const hasPlayerCountryTag = Object.prototype.hasOwnProperty.call(
    record,
    'playerCountryTag',
  );
  const normalizedPlayerCountryTag =
    record.playerCountryTag == null
      ? null
      : playerCountryTag(record.playerCountryTag);
  if (
    (record.campaignId != null && normalizedCampaignId === null) ||
    (record.gameVersion != null && normalizedGameVersion === null) ||
    (record.playerCountryTag != null && normalizedPlayerCountryTag === null)
  ) {
    return null;
  }
  return {
    campaignId: normalizedCampaignId,
    gameVersion: normalizedGameVersion,
    ...(hasPlayerCountryTag
      ? { playerCountryTag: normalizedPlayerCountryTag }
      : {}),
  };
}
