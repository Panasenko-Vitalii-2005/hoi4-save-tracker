import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeSave } from "../../../server/src/hoi4/hoi4-parser";
import type { AnalyzeResult } from "../../src/types";
import { CAMPAIGN_BRIEFING_SAVE } from "./campaign-briefing.fixture";

export function analyzeBriefingFixture(content = CAMPAIGN_BRIEFING_SAVE): AnalyzeResult {
  const directory = mkdtempSync(join(tmpdir(), "hoi4-briefing-"));
  const file = join(directory, "private-fixture.hoi4");
  writeFileSync(file, content);
  try {
    return analyzeSave(file, { validateInput: true });
  } finally {
    unlinkSync(file);
    rmdirSync(directory);
  }
}
