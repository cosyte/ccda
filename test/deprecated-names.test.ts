import { describe, expect, it } from "vitest";

import * as ccda from "../src/index.js";
import {
  CCDA_FATAL_CODES,
  CCDA_WARNING_CODES,
  CcdaParseError,
  FATAL_CODES,
  parseCcda,
  WARNING_CODES,
} from "../src/index.js";

/**
 * The deprecated names kept for one minor release beside the names that replace them. Each must
 * name exactly what its replacement names, so code written against the old names keeps reading
 * the codes and OIDs the package emits now.
 */

/** Each code registry, keyed by its codes' names without the prefix. */
function unprefixed(registry: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(registry).map(([key, value]) => [key.slice(5), value]));
}

describe("deprecated registry names", () => {
  it("keys WARNING_CODES by the old names and holds the current codes", () => {
    expect(WARNING_CODES).toStrictEqual(unprefixed(CCDA_WARNING_CODES));
    expect(WARNING_CODES.MISSING_DOSE_QUANTITY).toBe("CCDA_MISSING_DOSE_QUANTITY");
    expect(Object.keys(WARNING_CODES)).toHaveLength(Object.keys(CCDA_WARNING_CODES).length);
    expect(Object.isFrozen(WARNING_CODES)).toBe(true);
  });

  it("keys FATAL_CODES by the old names and holds the current codes", () => {
    expect(FATAL_CODES).toStrictEqual(unprefixed(CCDA_FATAL_CODES));
    expect(FATAL_CODES.NOT_WELL_FORMED_XML).toBe("CCDA_NOT_WELL_FORMED_XML");
    expect(Object.isFrozen(FATAL_CODES)).toBe(true);
  });

  it("matches what a parse throws, under the old key", () => {
    let thrown: unknown;
    try {
      parseCcda("<Foo/>");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CcdaParseError);
    expect((thrown as CcdaParseError).code).toBe(FATAL_CODES.NOT_A_CLINICAL_DOCUMENT);
  });
});

describe("deprecated code-system names", () => {
  const names = [
    "SNOMED_CT",
    "RXNORM",
    "ICD10_CM",
    "ICD10_PCS",
    "ICD9_CM_DX",
    "ICD9_CM_PROC",
    "LOINC",
    "NDC",
    "UNII",
    "NCI_ROUTE",
    "CVX",
    "INTERPRETATION",
  ] as const;

  it.each(names)("%s holds the same OID as %s_OID", (name) => {
    const exports = ccda as unknown as Record<string, unknown>;
    expect(exports[name]).toBe(exports[`${name}_OID`]);
    expect(exports[`${name}_OID`]).toMatch(/^\d+(\.\d+)+$/u);
  });
});
