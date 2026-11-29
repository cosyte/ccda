/**
 * Tests for the bring-your-own {@link TerminologyAdapter}, the pluggable
 * semantic-validation contract.
 *
 * The invariants under test:
 *
 *   - **opt-in**, with no adapter, behavior is unchanged (recognize-only, no
 *     `CCDA_SEMANTIC_CODE_INVALID`);
 *   - **surfaced, never coerced**, a code the adapter rejects is flagged
 *     `CCDA_SEMANTIC_CODE_INVALID` while the code itself is preserved verbatim in the
 *     document (the builder never rewrites a value to satisfy the adapter);
 *   - **no opinion is silent**, an adapter that returns `undefined` (system out
 *     of its scope) adds no warning, so a partial-coverage adapter is not noisy;
 *   - **the adapter sees the wire coding**, the C-CDA `@codeSystem` OID, `@code`,
 *     and `@displayName`, exactly as the document carries them; and
 *   - **both entry points honor it**, `parseCcda` on existing XML and `buildCcda`
 *     on the document it emits.
 *
 * A second block covers the adapter's `translate` (`$translate`) path, `buildCcda`
 * consuming it to emit `<translation>` alternate codings:
 *
 *   - **opt-in / non-breaking**, no adapter, a validation-only adapter, a
 *     `translate` with no opinion (`undefined`), or an unmapped source
 *     (`unmapped: true`) all yield **byte-identical** output (no `<translation>`);
 *   - **additive, never a coercion**, a returned coding becomes a `<translation>`
 *     *beside* the primary `@code`/`@codeSystem`, which stay verbatim;
 *   - **never fabricated**, only a concrete adapter-supplied `"equivalent"` target
 *     produces one; a target with another relationship is not the same concept,
 *     and one missing a `system` is not a spec-clean CD, so both are skipped;
 *   - **round-trips**, the parser reads the primary code unchanged and surfaces
 *     the alternate in `CD.translation`;
 *   - **scoped to the recognized clinical slots**, problem value, allergen,
 *     medication drug + route, vaccine + route; structural act/section codes
 *     (`ASSERTION`, section LOINC) are never handed to `translate`.
 */

import { describe, expect, it } from "vitest";

import {
  buildCcda,
  parseCcda,
  serializeCcda,
  CCDA_WARNING_CODES,
  type BuildCcdaInit,
  type CcdaWarning,
  type TerminologyAdapter,
  type TerminologyCoding,
} from "../src/index.js";

const SNOMED_CT = "2.16.840.1.113883.6.96";
const RXNORM = "2.16.840.1.113883.6.88";

/** Hypertension (SNOMED CT), the problem code used across these fixtures. */
const HYPERTENSION = "38341003";

const INIT: BuildCcdaInit = {
  // Pinned, because four assertions in this file build the document TWICE and
  // compare the two serializations byte-for-byte. Left to default, each
  // `buildCcda` stamps its own `new Date()` at second resolution, so whenever
  // the two builds straddle a second boundary the documents differ by their
  // `effectiveTime` and the assertion fails on a race rather than on a defect.
  // The window is tens of milliseconds under a plain run and wider under
  // coverage instrumentation, which is why CI reddened here intermittently, on
  // a different one of the four each time. Nothing under test reads this value:
  // these tests are about whether an adapter injects `<translation>`, and a
  // fixed stamp is what makes "byte-identical" mean what it says.
  effectiveTime: "20240101120000+0000",
  patient: { mrn: "MRN001", given: ["Jane"], family: "Doe", gender: "F" },
  problems: [
    { problem: { code: HYPERTENSION, displayName: "Hypertensive disorder" }, status: "active" },
  ],
  medications: [
    {
      drug: { code: "314076", displayName: "Lisinopril 10 MG Oral Tablet" },
      dose: { value: 1, unit: "{tablet}" },
      route: { code: "C38288", displayName: "Oral" },
    },
  ],
};

const codes = (warnings: readonly CcdaWarning[]): string[] => warnings.map((w) => w.code);

/** An adapter that rejects one specific code and confirms everything else. */
function rejecting(badCode: string): TerminologyAdapter {
  return { validateCode: (c) => ({ valid: c.code !== badCode }) };
}

describe("bring-your-own terminology adapter, parse path", () => {
  const xml = serializeCcda(buildCcda(INIT));

  it("is opt-in: no adapter ⇒ no CCDA_SEMANTIC_CODE_INVALID", () => {
    const doc = parseCcda(xml);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
  });

  it("flags a code the adapter rejects, verbatim-preserved", () => {
    const doc = parseCcda(xml, { terminology: rejecting(HYPERTENSION) });
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
    // The rejected code is never coerced away, it survives in the model.
    expect(doc.getProblems()[0]?.problems[0]?.value?.code).toBe(HYPERTENSION);
    const w = doc.warnings.find((x) => x.code === CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
    // The message names the slot and nothing else. It used to carry the observed
    // `@codeSystem` OID, which is as sender-controlled as the code beside it.
    expect(w?.message).toContain("problem");
    expect(w?.message).not.toContain(SNOMED_CT);
    expect(w?.message).not.toContain(HYPERTENSION);
  });

  it("stays silent when every code is confirmed valid", () => {
    const doc = parseCcda(xml, { terminology: { validateCode: () => ({ valid: true }) } });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
  });

  it("stays silent when the adapter has no opinion (undefined)", () => {
    const doc = parseCcda(xml, { terminology: { validateCode: () => undefined } });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
  });

  it("only flags the slot the adapter rejects (partial coverage is not noisy)", () => {
    // An adapter that only covers RxNorm: it rejects the med code and declines
    // (undefined) on SNOMED, so exactly one CCDA_SEMANTIC_CODE_INVALID, for the med.
    const adapter: TerminologyAdapter = {
      validateCode: (c) => (c.system === RXNORM ? { valid: false } : undefined),
    };
    const doc = parseCcda(xml, { terminology: adapter });
    const invalids = doc.warnings.filter(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID,
    );
    expect(invalids).toHaveLength(1);
  });

  it("skips a coded value that has a system but no concrete code symbol", () => {
    // Strip the SNOMED problem's @code, leaving a codeSystem-only value. An
    // adapter that would reject any SNOMED code is never consulted for it, so no
    // CCDA_SEMANTIC_CODE_INVALID is raised, there is no membership claim to test.
    const noCodeXml = xml.replaceAll(`code="${HYPERTENSION}"`, "");
    const adapter: TerminologyAdapter = {
      validateCode: (c) => (c.system === SNOMED_CT ? { valid: false } : undefined),
    };
    const doc = parseCcda(noCodeXml, { terminology: adapter });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
  });

  it("hands the adapter the wire coding (OID system, code, display)", () => {
    const seen: TerminologyCoding[] = [];
    parseCcda(xml, {
      terminology: {
        validateCode: (c) => {
          seen.push(c);
          return { valid: true };
        },
      },
    });
    const problem = seen.find((c) => c.code === HYPERTENSION);
    expect(problem?.system).toBe(SNOMED_CT);
    expect(problem?.display).toBe("Hypertensive disorder");
  });
});

describe("bring-your-own terminology adapter, build path", () => {
  it("validates on build: a rejected code is flagged on the returned document", () => {
    const doc = buildCcda(INIT, { terminology: rejecting(HYPERTENSION) });
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
    // Never coerced: the emitted document still carries the verbatim code.
    expect(serializeCcda(doc)).toContain(`code="${HYPERTENSION}"`);
  });

  it("a clean build with a permissive adapter still produces zero warnings", () => {
    const doc = buildCcda(INIT, { terminology: { validateCode: () => ({ valid: true }) } });
    expect(doc.warnings).toHaveLength(0);
  });

  it("without options behaves exactly as before (clean build)", () => {
    expect(buildCcda(INIT).warnings).toHaveLength(0);
  });
});

/** ICD-10-CM code system OID, the translation target used across these fixtures. */
const ICD10CM = "2.16.840.1.113883.6.90";
/** Essential hypertension (ICD-10-CM), the alternate coding mapped from HYPERTENSION. */
const I10 = "I10";

/** A CCD carrying every wired clinical coded slot: problem, allergen, med drug + route, vaccine + route. */
const FULL_INIT: BuildCcdaInit = {
  patient: { mrn: "MRN001", given: ["Jane"], family: "Doe", gender: "F" },
  problems: [
    { problem: { code: HYPERTENSION, displayName: "Hypertensive disorder" }, status: "active" },
  ],
  allergies: [{ allergen: { code: "70618", displayName: "Penicillin" }, status: "active" }],
  medications: [
    {
      drug: { code: "314076", displayName: "Lisinopril 10 MG Oral Tablet" },
      dose: { value: 1, unit: "{tablet}" },
      route: { code: "C38288", displayName: "Oral" },
    },
  ],
  immunizations: [
    {
      vaccine: {
        code: "140",
        displayName: "Influenza, split virus, trivalent, injectable, preservative free",
      },
      effectiveTime: "20240101",
      route: { code: "C28161", displayName: "Intramuscular" },
    },
  ],
};

/** An adapter that confirms every code and maps `from` → a single fixed alternate coding. */
function translating(from: string, target: TerminologyCoding): TerminologyAdapter {
  return {
    validateCode: () => ({ valid: true }),
    translate: (c) =>
      c.code === from
        ? { unmapped: false, matches: [{ target, relationship: "equivalent" }] }
        : { unmapped: true },
  };
}

/** Count non-overlapping `<translation` element starts in a serialized document. */
const translationCount = (xml: string): number => xml.split("<translation").length - 1;

describe("bring-your-own terminology adapter, <translation> emit path", () => {
  const target: TerminologyCoding = {
    system: ICD10CM,
    code: I10,
    display: "Essential hypertension",
  };

  it("emits no <translation> without an adapter", () => {
    expect(serializeCcda(buildCcda(INIT))).not.toContain("<translation");
  });

  it("a validation-only adapter (no translate) is byte-identical", () => {
    const base = serializeCcda(buildCcda(INIT));
    const withValidator = serializeCcda(
      buildCcda(INIT, { terminology: { validateCode: () => ({ valid: true }) } }),
    );
    expect(withValidator).toBe(base);
  });

  it("translate returning undefined (no opinion) emits nothing, byte-identical", () => {
    const base = serializeCcda(buildCcda(INIT));
    const out = serializeCcda(
      buildCcda(INIT, {
        terminology: { validateCode: () => ({ valid: true }), translate: () => undefined },
      }),
    );
    expect(out).toBe(base);
  });

  it("translate returning an empty match set (unmapped) emits nothing, byte-identical", () => {
    const base = serializeCcda(buildCcda(INIT));
    const out = serializeCcda(
      buildCcda(INIT, {
        terminology: {
          validateCode: () => ({ valid: true }),
          translate: () => ({ unmapped: true }),
        },
      }),
    );
    expect(out).toBe(base);
  });

  it("emits a <translation> alternate beside the primary problem code (never a coercion)", () => {
    const xml = serializeCcda(buildCcda(INIT, { terminology: translating(HYPERTENSION, target) }));
    // The primary SNOMED code survives verbatim …
    expect(xml).toContain(`code="${HYPERTENSION}"`);
    expect(xml).toContain(`codeSystem="${SNOMED_CT}"`);
    // … and the alternate is an *additional* child coding, not a replacement.
    expect(xml).toContain("<translation");
    expect(xml).toContain(`code="${I10}"`);
    expect(xml).toContain(`codeSystem="${ICD10CM}"`);
  });

  it("round-trips: the parser reads the primary code unchanged and surfaces the alternate", () => {
    const doc = buildCcda(INIT, { terminology: translating(HYPERTENSION, target) });
    const value = doc.getProblems()[0]?.problems[0]?.value;
    // Primary code untouched.
    expect(value?.code).toBe(HYPERTENSION);
    expect(value?.codeSystem).toBe(SNOMED_CT);
    // Alternate surfaced in CD.translation.
    expect(value?.translation?.[0]?.code).toBe(I10);
    expect(value?.translation?.[0]?.codeSystem).toBe(ICD10CM);
    expect(value?.translation?.[0]?.displayName).toBe("Essential hypertension");
    // Clean build, a translation is spec-clean, so no new warnings.
    expect(doc.warnings).toHaveLength(0);
  });

  it("a match missing a system is skipped (conservative on emit)", () => {
    const base = serializeCcda(buildCcda(INIT));
    const out = serializeCcda(
      buildCcda(INIT, {
        terminology: {
          validateCode: () => ({ valid: true }),
          // A code without a codeSystem is not an unambiguous CD → dropped.
          translate: () => ({
            unmapped: false,
            matches: [{ target: { code: "X" }, relationship: "equivalent" }],
          }),
        },
      }),
    );
    expect(out).toBe(base);
  });

  it("writes only an equivalent target: a broader, narrower, related or unrelated one is dropped", () => {
    const base = serializeCcda(buildCcda(INIT));
    for (const relationship of [
      "source-is-broader-than-target",
      "source-is-narrower-than-target",
      "related-to",
      "not-related-to",
    ]) {
      const out = serializeCcda(
        buildCcda(INIT, {
          terminology: {
            validateCode: () => ({ valid: true }),
            translate: () => ({ unmapped: false, matches: [{ target, relationship }] }),
          },
        }),
      );
      expect(out, relationship).toBe(base);
    }
  });

  it("accepts what @cosyte/terminology's translate returns, extra fields and all", () => {
    // The shape of a TranslateMatched from that engine, written out by hand: this package does not
    // import it. The fields this library does not read ride along and change nothing.
    const fromEngine = {
      unmapped: false as const,
      matches: [
        { target, relationship: "equivalent", equivalence: "equivalent" },
        { target: { ...target, code: "I11" }, relationship: "source-is-narrower-than-target" },
      ],
      provenance: { url: "urn:synthetic:map", version: "1" },
    };
    const out = serializeCcda(
      buildCcda(INIT, {
        terminology: {
          validateCode: () => ({ valid: true, status: {} }),
          translate: (c) => (c.code === HYPERTENSION ? fromEngine : { unmapped: true }),
        },
      }),
    );
    expect(translationCount(out)).toBe(1);
  });

  it("translates every wired clinical slot (problem, allergen, med drug + route, vaccine + route)", () => {
    // Map every source to one fixed alternate; translate is called once per wired
    // slot, so the count of <translation> equals the number of wired slots present.
    const adapter: TerminologyAdapter = {
      validateCode: () => ({ valid: true }),
      translate: () => ({ unmapped: false, matches: [{ target, relationship: "equivalent" }] }),
    };
    const out = serializeCcda(buildCcda(FULL_INIT, { terminology: adapter }));
    // problem value + allergen + med drug + med route + vaccine + imm route = 6.
    expect(translationCount(out)).toBe(6);
  });

  it("never hands structural act/section codes to translate (scope discipline)", () => {
    const seen: string[] = [];
    buildCcda(FULL_INIT, {
      terminology: {
        validateCode: () => ({ valid: true }),
        translate: (c) => {
          seen.push(c.code);
          return { unmapped: true };
        },
      },
    });
    // The recognized clinical codes are consulted …
    expect(seen).toContain(HYPERTENSION); // problem
    expect(seen).toContain("70618"); // allergen
    expect(seen).toContain("314076"); // med drug
    expect(seen).toContain("C38288"); // med route
    expect(seen).toContain("140"); // vaccine
    expect(seen).toContain("C28161"); // imm route
    // … structural act/section codes are never handed to the adapter.
    expect(seen).not.toContain("ASSERTION");
    expect(seen).not.toContain("11450-4"); // Problems section LOINC
    expect(seen).not.toContain("48765-2"); // Allergies section LOINC
  });
});
