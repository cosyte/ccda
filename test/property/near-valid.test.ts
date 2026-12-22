/**
 * What the nearly valid generator (`./_near-valid.ts`) promises, checked on a fixed seed so every
 * run reaches the same cases: the parser accepts most of what it makes, every kind of fault finds
 * somewhere to land, and nothing it writes after the root is text.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { CcdaParseError, parseCcda } from "../../src/index.js";

import { FAULT_KINDS, applyFault, nearValid, type FaultKind } from "./_near-valid.js";
import { propertyTimeout } from "./_property.js";

/** Whether the parser accepts a text; anything it throws but its own error escapes. */
function accepted(xml: string): boolean {
  try {
    parseCcda(xml);
    return true;
  } catch (err) {
    if (err instanceof CcdaParseError) return false;
    throw err;
  }
}

describe("the nearly valid generator", () => {
  const cases = fc.sample(nearValid(), { numRuns: 200, seed: 20261222 });

  it(
    "makes documents the parser mostly accepts, and some it refuses",
    () => {
      const kept = cases.filter(({ xml }) => accepted(xml)).length;
      expect(kept / cases.length).toBeGreaterThan(0.8);
      expect(kept).toBeLessThan(cases.length);
    },
    propertyTimeout(),
  );

  it("lands a fault of every kind", () => {
    const some = cases.slice(0, 20);
    const lands = (kind: FaultKind): boolean =>
      some.some(({ xml }, n) => applyFault(xml, { kind, at: n, pick: n }) !== xml);
    expect(FAULT_KINDS.filter((kind) => !lands(kind))).toEqual([]);
  });

  it("writes only comments, processing instructions and white space after the root", () => {
    for (const { xml } of cases) {
      const after = xml.slice(xml.lastIndexOf("</"));
      expect(after).toMatch(
        /^<\/(?:cda:)?ClinicalDocument>(?:\s|<!--(?:(?!-->)[\s\S])*-->|<\?(?:(?!\?>)[\s\S])*\?>)*$/u,
      );
    }
  });
});
