import { afterEach, describe, expect, it } from "vitest";

import {
  applyProfile,
  ccdaProfiles,
  CcdaProfileDefinitionError,
  defineCcdaProfile,
  getCcdaProfile,
  getDefaultCcdaProfile,
  isSafetyCriticalCode,
  listCcdaProfiles,
  parseCcda,
  profileQuirkApplied,
  SAFETY_CRITICAL_CODES,
  setDefaultCcdaProfile,
  CCDA_WARNING_CODES,
  wrapEmitterWithProfile,
  type CcdaProfile,
  type CcdaWarning,
  type CcdaWarningCode,
} from "../src/index.js";
import { WARNING_MESSAGES } from "../src/parser/warnings.js";
import {
  buildCcda,
  NO_REQUIRED_SECTIONS_DOC_OID,
  POST_R21_STAMP,
  PROBLEMS_SECTION,
  RESULTS_SECTION,
  VITALS_SECTION,
} from "./__fixtures__/ccda.js";

const codes = (warnings: readonly CcdaWarning[]): string[] => warnings.map((w) => w.code);

/** A CCD whose only vital carries the deprecated BMI LOINC 41909-3. */
function deprecatedLoincCcd(): string {
  return buildCcda({ sections: RESULTS_SECTION }).replace('code="718-7"', 'code="41909-3"');
}

/** A CCD whose sole problem value uses the deprecated ICD-9 code system. */
function icd9ProblemCcd(): string {
  return buildCcda({ sections: PROBLEMS_SECTION }).replace(
    'code="59621000" codeSystem="2.16.840.1.113883.6.96"',
    'code="401.9" codeSystem="2.16.840.1.113883.6.103"',
  );
}

afterEach(() => {
  // The only mutable module-scoped state in the subsystem, clear it so a
  // default set in one test cannot bleed into the next.
  setDefaultCcdaProfile(null);
});

describe("defineCcdaProfile, construction & validation", () => {
  it("builds a frozen profile with lineage = [name] and describe()", () => {
    const p = defineCcdaProfile({ name: "acme", description: "desc" });
    expect(p.name).toBe("acme");
    expect(p.lineage).toEqual(["acme"]);
    expect(p.tolerate).toEqual([]);
    expect(Object.isFrozen(p)).toBe(true);
    expect(p.describe?.()).toContain("Profile 'acme'");
    expect(p.describe?.()).toContain("tolerates: nothing");
  });

  it("rejects a missing/blank name", () => {
    expect(() => defineCcdaProfile({ name: "" })).toThrow(CcdaProfileDefinitionError);
    expect(() => defineCcdaProfile({ name: "   " })).toThrow(/non-empty string/);
    // @ts-expect-error, exercise the runtime guard for a non-string name.
    expect(() => defineCcdaProfile({ name: 42 })).toThrow(CcdaProfileDefinitionError);
    // @ts-expect-error, exercise the null-options guard.
    expect(() => defineCcdaProfile(null)).toThrow(/options is required/);
  });

  it("rejects an unknown option key with a did-you-mean hint", () => {
    // @ts-expect-error, 'tolerated' is not a known key (near 'tolerate').
    expect(() => defineCcdaProfile({ name: "x", tolerated: [] })).toThrow(
      /Did you mean 'tolerate'/,
    );
    // A far-off key gets no hint but still throws.
    // @ts-expect-error, unknown key.
    expect(() => defineCcdaProfile({ name: "x", zzzzzzz: 1 })).toThrow(/unknown option key/);
  });

  it("rejects a tolerate entry with an unknown warning code", () => {
    expect(() =>
      // @ts-expect-error, not a real CcdaWarningCode.
      defineCcdaProfile({ name: "x", tolerate: [{ code: "NOPE", rationale: "r" }] }),
    ).toThrow(/unknown warning code/);
  });

  it("rejects a tolerate entry with an empty rationale", () => {
    expect(() =>
      defineCcdaProfile({
        name: "x",
        tolerate: [{ code: "CCDA_DEPRECATED_LOINC", rationale: "  " }],
      }),
    ).toThrow(/non-empty 'rationale'/);
  });

  it("REFUSES to tolerate a safety-critical warning code (the safety gate)", () => {
    for (const code of [
      "CCDA_MISSING_DOSE_QUANTITY",
      "CCDA_CODE_NARRATIVE_MISMATCH",
      "CCDA_NEGATION_VS_NULLFLAVOR_AMBIGUOUS",
      "CCDA_NON_UCUM_UNIT",
      "CCDA_MISSING_ASSIGNING_AUTHORITY",
      "CCDA_REQUIRED_SECTION_MISSING",
      "CCDA_UNEXPECTED_CODE_SYSTEM",
      "CCDA_MISSING_CODE_SYSTEM",
      "CCDA_MALFORMED_DATETIME",
    ] as const) {
      expect(() =>
        defineCcdaProfile({ name: "unsafe", tolerate: [{ code, rationale: "should throw" }] }),
      ).toThrow(/safety-critical/);
    }
  });
});

describe("defineCcdaProfile, extends / merge", () => {
  it("merges lineage, tolerate, provenance and description from a single parent", () => {
    const parent = defineCcdaProfile({
      name: "base",
      description: "base desc",
      provenance: { source: "S", reference: "R" },
      tolerate: [{ code: "CCDA_DEPRECATED_LOINC", rationale: "parent" }],
    });
    const child = defineCcdaProfile({
      name: "child",
      extends: parent,
      tolerate: [{ code: "CCDA_TEMPLATE_EXTENSION_ABSENT", rationale: "child" }],
    });
    expect(child.lineage).toEqual(["base", "child"]);
    expect(child.tolerate.map((t) => t.code)).toEqual([
      "CCDA_DEPRECATED_LOINC",
      "CCDA_TEMPLATE_EXTENSION_ABSENT",
    ]);
    // Scalars inherit from the parent when the child omits them.
    expect(child.description).toBe("base desc");
    expect(child.provenance?.source).toBe("S");
  });

  it("child scalars win over parents; last parent wins otherwise", () => {
    const p1 = defineCcdaProfile({ name: "p1", description: "d1" });
    const p2 = defineCcdaProfile({
      name: "p2",
      description: "d2",
      provenance: { source: "S2", reference: "R2" },
    });
    const inheritLast = defineCcdaProfile({ name: "c", extends: [p1, p2] });
    expect(inheritLast.description).toBe("d2");
    expect(inheritLast.provenance?.source).toBe("S2");
    const childWins = defineCcdaProfile({ name: "c2", extends: [p1, p2], description: "own" });
    expect(childWins.description).toBe("own");
  });

  it("dedupes lineage and refines a same-code tolerance (last wins)", () => {
    const parent = defineCcdaProfile({
      name: "base",
      tolerate: [{ code: "CCDA_DEPRECATED_LOINC", rationale: "parent-reason" }],
    });
    const child = defineCcdaProfile({
      name: "base", // same name → deduped in lineage
      extends: parent,
      tolerate: [{ code: "CCDA_DEPRECATED_LOINC", rationale: "child-reason" }],
    });
    expect(child.lineage).toEqual(["base"]);
    expect(child.tolerate).toHaveLength(1);
    expect(child.tolerate[0]?.rationale).toBe("child-reason");
  });

  it("tolerates the same code in two sections as distinct entries", () => {
    const p = defineCcdaProfile({
      name: "multi",
      tolerate: [
        { code: "CCDA_DEPRECATED_LOINC", rationale: "vitals", match: { sectionCode: "8716-3" } },
        { code: "CCDA_DEPRECATED_LOINC", rationale: "results", match: { sectionCode: "30954-2" } },
      ],
    });
    expect(p.tolerate).toHaveLength(2);
    expect(p.describe?.()).toContain("@section 8716-3");
  });

  it("re-validates the merged set, a rogue parent cannot smuggle a safety-critical code", () => {
    const rogue: CcdaProfile = {
      name: "rogue",
      lineage: ["rogue"],
      tolerate: [{ code: "CCDA_MISSING_DOSE_QUANTITY", rationale: "hand-crafted bypass" }],
    };
    expect(() => defineCcdaProfile({ name: "child", extends: rogue })).toThrow(/safety-critical/);
  });

  it("defends against a hand-crafted parent with an empty lineage", () => {
    const bare: CcdaProfile = { name: "bare", lineage: [], tolerate: [] };
    const child = defineCcdaProfile({ name: "child", extends: bare });
    expect(child.lineage).toEqual(["bare", "child"]);
  });

  it("describe() renders provenance, template-scoped match, and lineage arrow", () => {
    const p = defineCcdaProfile({
      name: "d",
      extends: defineCcdaProfile({ name: "root" }),
      provenance: { source: "Src", reference: "Ref" },
      tolerate: [
        {
          code: "CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK",
          rationale: "tmpl",
          match: { templateId: "2.16.840.1.113883.10.20.22.2.5.1" },
        },
      ],
    });
    const text = p.describe?.() ?? "";
    expect(text).toContain("grounded in: Src (Ref)");
    expect(text).toContain("root → d");
    expect(text).toContain("@template 2.16.840.1.113883.10.20.22.2.5.1");
  });
});

describe("safety set", () => {
  it("classifies safety-critical vs tolerable codes", () => {
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MISSING_DOSE_QUANTITY)).toBe(true);
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED)).toBe(true);
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC)).toBe(false);
    expect(SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_CODE_NARRATIVE_MISMATCH)).toBe(true);
    expect(Object.isFrozen(SAFETY_CRITICAL_CODES)).toBe(true);
  });

  it("classifies the silent-clinical-data codes", () => {
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR)).toBe(true);
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE)).toBe(true);
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE)).toBe(true);
    // Deliberately tolerable, and the reason is conditional rather than
    // absolute: where this fires alone the alternate arm's code was selected and
    // read as any single-arm document's would be, so it flags known vendor shape
    // rather than lost clinical data; and where NO code was selected it is not
    // alone, because either CCDA_MEDICATION_PRODUCT_ARM_CONFLICT (the arms disagreed)
    // or CCDA_MISSING_PRODUCT_CODE (no arm carried a <code> at all, the shape a
    // name-only LabeledDrug produces) fires beside it, and both are asserted
    // untolerable here. Tolerating this one can never buy silence about a
    // missing drug.
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED)).toBe(
      false,
    );
    // Its sibling is not tolerable: arms naming different drugs means the
    // product is withheld, and CCDA_MISSING_PRODUCT_CODE is suppressed behind this,
    // so a profile quieting it would restore a fully silent drop.
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT)).toBe(
      true,
    );
    // A repeated arm carries the same conditional argument as the presence
    // warning above, for the same reason: where it fires alone a <code> was
    // selected and read exactly as any single-arm document's would be, and each
    // state where that would not be enough carries an unquietable companion
    // (CCDA_MEDICATION_PRODUCT_ARM_CONFLICT, CCDA_MISSING_PRODUCT_CODE, or
    // CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY).
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED)).toBe(
      false,
    );
    // A repeated <code> on ONE arm is the same cardinality fact one markup layer
    // in, and it lands on the OTHER side of the line from the repeated ARM. The
    // difference is selection: with two arms the one naming a product is read,
    // so the repeated-arm code never fires alone over a lost drug; with two
    // <code>s on one arm only the arm's LEAD <code> is selected, so a lead
    // asserting a nullFlavor beside a sibling naming an RxNorm product leaves
    // the slot empty over a document that names the drug, with this code as the
    // only signal. CCDA_MISSING_PRODUCT_CODE cannot fire (a <code> exists), the
    // conflict rule cannot (an exceptional value is not a rival drug), and
    // checkCodeSlot is quiet on a nullFlavor-only slot. That is
    // CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY's harm with a sibling <code> in
    // place of a <translation>, so it is classified the same way.
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED)).toBe(
      true,
    );
    expect(() =>
      defineCcdaProfile({
        name: "tolerate-repeated-code",
        tolerate: [
          {
            code: CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
            rationale: "should throw",
          },
        ],
      }),
    ).toThrow();
    // A product named only in a <translation> is the opposite case: selection
    // reads primaries only, so the product slot comes back empty over a
    // document that names the drug, and nothing else fires on that shape
    // (CCDA_MISSING_PRODUCT_CODE cannot, an arm did carry a <code>, and
    // checkCodeSlot is quiet by design on a nullFlavor-only slot). Quieting the
    // lone signal would restore a silent `drug === undefined`.
    expect(
      isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY),
    ).toBe(true);
  });

  /**
   * `Object.freeze(new Set(...))` seals own properties but leaves
   * `Set.prototype.delete` free to mutate the internal slot, so the old
   * `Object.isFrozen` assertion above proved nothing about the contents of the
   * set that guards every safety-critical code. These assertions do.
   */
  it("refuses every mutation of the safety set at runtime", () => {
    // The cast is the point of the test: it is exactly what a caller trying to
    // smuggle a code past the gate would write.
    const escaped = SAFETY_CRITICAL_CODES as unknown as Set<CcdaWarningCode>;
    expect(() => escaped.delete(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM)).toThrow(TypeError);
    expect(() => escaped.add(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC)).toThrow(TypeError);
    expect(() => escaped.clear()).toThrow(TypeError);
    // Nor can a mutator be bolted on to the frozen view.
    expect(() => {
      escaped.delete = () => true;
    }).toThrow(TypeError);

    // The guarantee that matters: the guarded codes are all still in there, and
    // a tolerable one is still absent.
    expect(SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM)).toBe(true);
    expect(SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC)).toBe(false);
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM)).toBe(true);
  });

  it("still reads as a set: size, iteration, and the rest of the read surface", () => {
    expect(SAFETY_CRITICAL_CODES.size).toBeGreaterThan(20);
    expect([...SAFETY_CRITICAL_CODES]).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect([...SAFETY_CRITICAL_CODES.values()]).toEqual([...SAFETY_CRITICAL_CODES.keys()]);
    expect([...SAFETY_CRITICAL_CODES.entries()][0]?.[0]).toBe(
      CCDA_WARNING_CODES.CCDA_MISSING_ASSIGNING_AUTHORITY,
    );
    const seen: CcdaWarningCode[] = [];
    SAFETY_CRITICAL_CODES.forEach((v, _v2, set) => {
      seen.push(v);
      expect(set).toBe(SAFETY_CRITICAL_CODES);
    });
    expect(seen).toHaveLength(SAFETY_CRITICAL_CODES.size);
  });
});

describe("registry", () => {
  it("looks up built-ins by name and lists them", () => {
    expect(getCcdaProfile("smartScorecard")).toBe(ccdaProfiles.smartScorecard);
    expect(getCcdaProfile("nope")).toBeUndefined();
    expect(listCcdaProfiles()).toEqual(["default", "smartScorecard", "legacyR11"]);
  });

  it("set/get the process-scoped default and clear it", () => {
    expect(getDefaultCcdaProfile()).toBeUndefined();
    setDefaultCcdaProfile(ccdaProfiles.legacyR11);
    expect(getDefaultCcdaProfile()).toBe(ccdaProfiles.legacyR11);
    setDefaultCcdaProfile(null);
    expect(getDefaultCcdaProfile()).toBeUndefined();
  });

  it("every built-in except default carries provenance", () => {
    expect(ccdaProfiles.default.provenance).toBeUndefined();
    expect(ccdaProfiles.smartScorecard.provenance?.reference).toMatch(/JAMIA|scorecard/i);
    expect(ccdaProfiles.legacyR11.provenance?.reference).toMatch(/C-CDA-Examples|healthit/i);
  });
});

describe("profileQuirkApplied factory", () => {
  it("re-badges a warning while preserving the original code and message", () => {
    const src: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC,
      message: "BMI 41909-3 deprecated",
      position: { path: "code" },
    };
    const out = profileQuirkApplied(src, "smartScorecard");
    expect(out.code).toBe(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
    expect(out.toleratedCode).toBe(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
    // The tolerated deviation survives on `toleratedCode` / `profile`, never by
    // re-interpolating the original message: a re-badged warning is not a hole
    // in the registry rule.
    expect(out.message).toBe(WARNING_MESSAGES.CCDA_PROFILE_QUIRK_APPLIED);
    expect(out.message).not.toContain("41909-3");
    expect(out.position).toBe(src.position);
  });
});

describe("applyProfile, pure warning transform", () => {
  it("downgrades a tolerated warning to CCDA_PROFILE_QUIRK_APPLIED, preserving the original code", () => {
    const w: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC,
      message: "BMI 41909-3 deprecated",
      position: { path: "code" },
    };
    const out = applyProfile(ccdaProfiles.smartScorecard, w);
    expect(out.code).toBe(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
    expect(out.expected).toBe(true);
    expect(out.profile).toBe("smartScorecard");
    expect(out.toleratedCode).toBe(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
    expect(out.message).toBe(WARNING_MESSAGES.CCDA_PROFILE_QUIRK_APPLIED);
    expect(out.message).not.toContain("41909-3");
  });

  it("passes an un-tolerated warning through by identity", () => {
    const w: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_MISSING_DOSE_QUANTITY,
      message: "no dose",
      position: {},
    };
    expect(applyProfile(ccdaProfiles.smartScorecard, w)).toBe(w);
  });

  it("passes an already-expected warning through untouched", () => {
    const w: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED,
      message: "x",
      position: {},
      expected: true,
    };
    expect(applyProfile(ccdaProfiles.smartScorecard, w)).toBe(w);
  });

  it("respects structural match narrowing (section + template)", () => {
    const p = defineCcdaProfile({
      name: "scoped",
      tolerate: [
        {
          code: "CCDA_DEPRECATED_LOINC",
          rationale: "only vitals",
          match: { sectionCode: "8716-3" },
        },
      ],
    });
    const inVitals: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC,
      message: "m",
      position: { sectionCode: "8716-3" },
    };
    const inResults: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC,
      message: "m",
      position: { sectionCode: "30954-2" },
    };
    expect(applyProfile(p, inVitals).code).toBe(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
    expect(applyProfile(p, inResults).code).toBe(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);

    const pt = defineCcdaProfile({
      name: "scoped2",
      tolerate: [{ code: "CCDA_DEPRECATED_LOINC", rationale: "t", match: { templateId: "T1" } }],
    });
    const wrongTemplate: CcdaWarning = {
      code: CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC,
      message: "m",
      position: { templateId: "T2" },
    };
    expect(applyProfile(pt, wrongTemplate).code).toBe(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
  });

  it("wrapEmitterWithProfile returns the sink unchanged when no profile", () => {
    const sink = (): void => undefined;
    expect(wrapEmitterWithProfile(sink, undefined)).toBe(sink);
  });
});

/**
 * `CcdaPosition.templateId` was declared and populated by nothing through
 * `0.0.4`, so a `QuirkTolerance` keyed on a template OID could never match and
 * such a profile entry silently tolerated nothing. **Three** codes carry it now
 * and each is pinned below, along with the two document-level codes that
 * deliberately carry none, and a tolerance that keys on the field: a test that
 * only checked the field is present would not have caught the inert-match half.
 */
describe("position.templateId, and the profile matching it enables", () => {
  const CCD_ROOT = "2.16.840.1.113883.10.20.22.1.2";
  const VENDOR_SECTION_ROOT = "2.16.840.1.113883.3.9999.1.1";

  /** A Problems section stamped with an unrecognized root, so LOINC fallback decides it. */
  const vendorStampedProblems = PROBLEMS_SECTION.replace(
    "2.16.840.1.113883.10.20.22.2.5.1",
    VENDOR_SECTION_ROOT,
  );

  const find = (warnings: readonly CcdaWarning[], code: CcdaWarningCode): CcdaWarning | undefined =>
    warnings.find((w) => w.code === code);

  it("CCDA_TEMPLATE_EXTENSION_ABSENT names the matched document-type root", () => {
    const doc = parseCcda(buildCcda({ extension: undefined, sections: VITALS_SECTION }));
    expect(
      find(doc.warnings, CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT)?.position.templateId,
    ).toBe(CCD_ROOT);
  });

  it("CCDA_UNKNOWN_DOCUMENT_TEMPLATE carries none: its subject is the whole set", () => {
    // The first rooted templateId here is the US Realm Header, which essentially
    // every real C-CDA carries, so populating the field would give a profile
    // author a `match` that reads like narrowing and tolerates the code
    // everywhere. Pinned so a later "finish the job" pass has to argue with it.
    const doc = parseCcda(buildCcda({ docTypeOid: "2.16.840.1.113883.3.9999.9" }));
    const w = find(doc.warnings, CCDA_WARNING_CODES.CCDA_UNKNOWN_DOCUMENT_TEMPLATE);
    expect(w).toBeDefined();
    expect(w?.position.templateId).toBeUndefined();
  });

  it("CCDA_MISSING_TEMPLATE_ID carries none: there is no template to name", () => {
    const doc = parseCcda(buildCcda({ includeHeaderTemplate: false, includeDocTemplate: false }));
    const w = find(doc.warnings, CCDA_WARNING_CODES.CCDA_MISSING_TEMPLATE_ID);
    expect(w).toBeDefined();
    expect(w?.position.templateId).toBeUndefined();
  });

  it("CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK names the section's own first root", () => {
    const doc = parseCcda(buildCcda({ sections: vendorStampedProblems }));
    const w = find(doc.warnings, CCDA_WARNING_CODES.CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK);
    expect(w?.position.templateId).toBe(VENDOR_SECTION_ROOT);
    expect(w?.position.sectionCode).toBe("11450-4");
  });

  it("CCDA_UNKNOWN_SECTION_CODE names it too, on a section neither signal recognizes", () => {
    // Same section stamp, but a LOINC code that is in no catalog either, so
    // recognition fails on both signals and the other of the two codes fires.
    const unrecognized = vendorStampedProblems.replace(`code="11450-4"`, `code="99999-9"`);
    const w = find(
      parseCcda(buildCcda({ sections: unrecognized })).warnings,
      CCDA_WARNING_CODES.CCDA_UNKNOWN_SECTION_CODE,
    );
    expect(w?.position.templateId).toBe(VENDOR_SECTION_ROOT);
    expect(w?.position.sectionCode).toBe("99999-9");
  });

  it("withholds a root that is not shaped like an HL7 v3 UID", () => {
    const doc = parseCcda(
      buildCcda({
        sections: PROBLEMS_SECTION.replace("2.16.840.1.113883.10.20.22.2.5.1", "Doe^Jane"),
      }),
    );
    expect(
      find(doc.warnings, CCDA_WARNING_CODES.CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK)?.position
        .templateId,
    ).toBe("<withheld>");
  });

  it("a tolerance keyed on templateId now matches, and still narrows", () => {
    const xml = buildCcda({ extension: undefined, sections: VITALS_SECTION });
    const onTheCcdRoot = defineCcdaProfile({
      name: "ccdRootOnly",
      tolerate: [
        {
          code: "CCDA_TEMPLATE_EXTENSION_ABSENT",
          match: { templateId: CCD_ROOT },
          rationale: "R1.1-origin CCDs carry the root without the R2.1 version stamp.",
        },
      ],
    });
    expect(codes(parseCcda(xml, { profile: onTheCcdRoot }).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    );

    const onAnotherRoot = defineCcdaProfile({
      name: "otherRootOnly",
      tolerate: [
        {
          code: "CCDA_TEMPLATE_EXTENSION_ABSENT",
          match: { templateId: "2.16.840.1.113883.10.20.22.1.14" },
          rationale: "A different document type's root, so this document is untouched.",
        },
      ],
    });
    expect(codes(parseCcda(xml, { profile: onAnotherRoot }).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    );
  });
});

describe("end-to-end parse with a profile", () => {
  it("smartScorecard re-badges a deprecated LOINC as an expected quirk", () => {
    const xml = deprecatedLoincCcd();
    const bare = parseCcda(xml);
    expect(codes(bare.warnings)).toContain(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
    expect(bare.profile).toBeUndefined();

    const doc = parseCcda(xml, { profile: ccdaProfiles.smartScorecard });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
    const quirk = doc.warnings.find(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED,
    );
    expect(quirk?.expected).toBe(true);
    expect(quirk?.toleratedCode).toBe(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
    expect(doc.profile).toEqual({ name: "smartScorecard", lineage: ["smartScorecard"] });
  });

  it("smartScorecard tolerates a deprecated ICD-9 code system", () => {
    const doc = parseCcda(icd9ProblemCcd(), { profile: ccdaProfiles.smartScorecard });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_DEPRECATED_CODE_SYSTEM);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
  });

  it("legacyR11 tolerates an absent R2.1 version stamp", () => {
    const xml = buildCcda({ extension: undefined, sections: VITALS_SECTION });
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    );
    const doc = parseCcda(xml, { profile: ccdaProfiles.legacyR11 });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
  });

  /**
   * AC11. `legacyR11` is receive-tolerance for documents from the PAST. A stamp
   * naming a LATER release is a different fact about a different document, and
   * an R1.1 profile that silenced it would restore the exact silence the stamp split
   * removed, on the exact document the SVAP date makes lawful to send.
   */
  it("legacyR11 does NOT tolerate an unmodelled-release stamp", () => {
    const xml = buildCcda({ extension: POST_R21_STAMP, sections: VITALS_SECTION });
    const doc = parseCcda(xml, { profile: ccdaProfiles.legacyR11 });
    const stamp = doc.warnings.filter(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
    );
    expect(stamp).toHaveLength(1);
    expect(stamp[0]?.expected).toBeUndefined();
    // Not merely un-quieted: it was never re-badged, so nothing on the document
    // reports it as an expected quirk either.
    const rebadged = doc.warnings.filter(
      (w) =>
        w.code === CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED &&
        w.toleratedCode === CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
    );
    expect(rebadged).toEqual([]);
    // And the profile's declared tolerance set says so directly, so the check
    // survives a future document shape that stops reaching this branch.
    expect(ccdaProfiles.legacyR11.tolerate.map((t) => t.code)).not.toContain(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
    );
    expect(ccdaProfiles.legacyR11.tolerate.map((t) => t.code)).toContain(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    );
  });

  it("no built-in profile tolerates the unmodelled-release stamp", () => {
    // Discovered from the registry, so a profile added later is covered the day
    // it is added rather than the day someone remembers to list it here.
    const names = listCcdaProfiles();
    expect(names.length).toBeGreaterThan(1);
    for (const name of names) {
      const tolerated = (getCcdaProfile(name)?.tolerate ?? []).map((t) => t.code);
      expect(tolerated, name).not.toContain(
        CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
      );
      expect(tolerated, name).not.toContain(
        CCDA_WARNING_CODES.CCDA_REQUIRED_SECTIONS_NOT_EVALUATED,
      );
    }
  });

  it("still lets a consumer write their own profile for the new codes", () => {
    // No new refusal: neither code is safety-critical, so `defineCcdaProfile`
    // accepts a grounded tolerance for it exactly as it does for any Tier-2
    // deviation. What the stamp split forbids is the SHIPPED R1.1 profile quieting it,
    // not a consumer making an informed choice with their own provenance.
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE)).toBe(
      false,
    );
    expect(isSafetyCriticalCode(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTIONS_NOT_EVALUATED)).toBe(
      false,
    );
    expect(() =>
      defineCcdaProfile({
        name: "svapReceiver",
        tolerate: [
          {
            code: CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
            rationale: "this receiver has read C-CDA 5.0.0 itself",
          },
        ],
      }),
    ).not.toThrow();
  });

  it("a profile NEVER changes extracted clinical values, only warning behaviour", () => {
    const xml = deprecatedLoincCcd();
    const bare = parseCcda(xml);
    const withProfile = parseCcda(xml, { profile: ccdaProfiles.smartScorecard });
    expect(JSON.stringify(withProfile.results)).toEqual(JSON.stringify(bare.results));
    expect(withProfile.getMrn()).toEqual(bare.getMrn());
  });

  it("the default profile tolerates nothing", () => {
    const xml = deprecatedLoincCcd();
    const doc = parseCcda(xml, { profile: ccdaProfiles.default });
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
  });

  it("applies the process-scoped default, and honours an explicit opt-out", () => {
    setDefaultCcdaProfile(ccdaProfiles.smartScorecard);
    const xml = deprecatedLoincCcd();
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED);
    // Explicit null opts out of the default for this call.
    expect(codes(parseCcda(xml, { profile: null }).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC,
    );
  });

  it("strict mode: an expected quirk does not throw, but a real deviation still does", () => {
    // A recognized doc type with no SHALL sections + an assigning authority, so
    // the deprecated LOINC is the ONLY warning the document produces.
    const xml = buildCcda({
      docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID,
      sections: RESULTS_SECTION,
      mrnAssigningAuthority: true,
    }).replace('code="718-7"', 'code="41909-3"');
    expect(codes(parseCcda(xml).warnings)).toEqual([CCDA_WARNING_CODES.CCDA_DEPRECATED_LOINC]);
    // With the tolerating profile the sole deviation is expected → no throw.
    expect(() =>
      parseCcda(xml, { profile: ccdaProfiles.smartScorecard, strict: true }),
    ).not.toThrow();
    // Without it, strict mode escalates the deviation.
    expect(() => parseCcda(xml, { strict: true })).toThrow();
  });
});
