import { getCountryDisplayName } from "@/lib/countryNames";
import { getKnownEquipmentDefinitionName } from "@/lib/equipmentNames";
import { BRIEFING_COUNTRY_NAMES_RU } from "./country-names-ru";
import { BRIEFING_EQUIPMENT_NAMES_RU } from "./equipment-names-ru";

export interface BriefingCatalogNames {
  name: string;
  nameRu?: string;
}

export function localizeBriefingName(name: string, nameRu: string | undefined, locale: string): string {
  return locale.startsWith("ru") ? nameRu ?? name : name;
}

export function briefingCountryName(tag: string, locale: string): string | null {
  const name = localizeBriefingName(getCountryDisplayName(tag), BRIEFING_COUNTRY_NAMES_RU[tag], locale);
  return name === tag ? null : name;
}

export function formatBriefingCountryLabel(tag: string, locale: string): string {
  const name = briefingCountryName(tag, locale);
  return name ? `${name} (${tag})` : tag;
}

export function briefingEquipmentNames(definition: string): BriefingCatalogNames | null {
  const name = getKnownEquipmentDefinitionName(definition);
  return name ? { name, nameRu: BRIEFING_EQUIPMENT_NAMES_RU[definition.trim().toLowerCase()] } : null;
}
