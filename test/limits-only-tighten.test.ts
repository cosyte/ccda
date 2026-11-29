import { describe, expect, it } from "vitest";

import { DEFAULT_LIMITS, CCDA_FATAL_CODES, parseCcda, resolveLimits } from "../src/index.js";
import { buildCcda } from "./__fixtures__/ccda.js";

/**
 * A safety limit only tightens. A caller may lower a cap below its default and can never raise
 * one: an option to relax a limit would turn the hardened parser into an exploitable one on a
 * deployment whose options someone else wrote. These cases pin each way a raise could get in.
 */
describe("parse limits only tighten", () => {
  const keys = ["maxInputBytes", "maxDepth", "maxNodeCount", "maxEntityExpansions"] as const;

  it.each(keys)("resolves a raised %s to its default", (key) => {
    expect(resolveLimits({ [key]: DEFAULT_LIMITS[key] * 10 })[key]).toBe(DEFAULT_LIMITS[key]);
    expect(resolveLimits({ [key]: Number.POSITIVE_INFINITY })[key]).toBe(DEFAULT_LIMITS[key]);
  });

  it.each(keys)("resolves a %s that is not a number to its default", (key) => {
    expect(resolveLimits({ [key]: Number.NaN })[key]).toBe(DEFAULT_LIMITS[key]);
  });

  it.each(keys)("keeps a lowered %s", (key) => {
    expect(resolveLimits({ [key]: 3 })[key]).toBe(3);
    expect(resolveLimits({ [key]: DEFAULT_LIMITS[key] })[key]).toBe(DEFAULT_LIMITS[key]);
  });

  it("keeps the defaults themselves out of reach", () => {
    expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
  });

  it("still refuses input over the default entity cap when a caller asked for more", () => {
    const over = "&a;".repeat(DEFAULT_LIMITS.maxEntityExpansions + 1);
    const xml = buildCcda().replace("</ClinicalDocument>", `${over}</ClinicalDocument>`);
    expect(() => parseCcda(xml, { limits: { maxEntityExpansions: 1_000_000 } })).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_ENTITY_EXPANSION_LIMIT }),
    );
  });

  it("still refuses nesting past the default depth cap when a caller asked for more", () => {
    const depth = DEFAULT_LIMITS.maxDepth + 1;
    const nested = `${"<a>".repeat(depth)}${"</a>".repeat(depth)}`;
    const xml = `<ClinicalDocument xmlns="urn:hl7-org:v3">${nested}</ClinicalDocument>`;
    expect(() => parseCcda(xml, { limits: { maxDepth: 1_000_000 } })).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED }),
    );
  });
});
