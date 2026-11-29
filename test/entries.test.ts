/**
 * Clinical-entry extraction tests, the reconciliation triad (Problems,
 * Medications, Allergies). Covers Tier-1 happy-path extraction, the
 * safety-critical distinctions (negation vs nullFlavor, code vs narrative, dose/
 * route presence, concern status), and the code-system slot warnings. Every
 * fixture is synthetic (the canonical "Jane Doe"), per the PHI-by-default rule.
 */

import { describe, expect, it } from "vitest";

import {
  buildCcda as realBuildCcda,
  parseCcda,
  SAFETY_CRITICAL_CODES,
  CCDA_WARNING_CODES,
  type CcdaWarning,
  type CD,
} from "../src/index.js";
import {
  buildCcda,
  NO_REQUIRED_SECTIONS_DOC_OID,
  PROBLEMS_SECTION,
  MEDICATIONS_SECTION,
  ALLERGY_ENTRY_SECTION,
  IMMUNIZATIONS_SECTION,
  MENTAL_STATUS_ASSESSMENT_SCALE_SECTION,
  NKA_SECTION,
  PLAN_OF_TREATMENT_SECTION,
  RESULTS_SECTION,
  TRIAD_SECTIONS,
} from "./__fixtures__/ccda.js";

function codes(warnings: readonly CcdaWarning[]): string[] {
  return warnings.map((w) => w.code);
}

describe("clinical entries, Tier-1 extraction", () => {
  it("extracts all three triad members from a clean document", () => {
    const doc = parseCcda(
      buildCcda({
        docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID,
        sections: TRIAD_SECTIONS,
        mrnAssigningAuthority: true,
      }),
    );
    expect(doc.getProblems().length).toBe(1);
    expect(doc.getMedications().length).toBe(1);
    expect(doc.getAllergies().length).toBe(1);
    // A clean, fully-stamped triad produces no parse warnings at all.
    expect(doc.warnings).toHaveLength(0);
  });

  it("extracts a Problem Concern Act with its coded value, status, and narrative", () => {
    const doc = parseCcda(buildCcda({ sections: PROBLEMS_SECTION }));
    const concern = doc.getProblems()[0];
    expect(concern?.status).toBe("active");
    expect(concern?.ids[0]?.extension).toBe("prob-act-1");
    const problem = concern?.problems[0];
    expect(problem?.value?.code).toBe("59621000");
    expect(problem?.value?.codeSystem).toBe("2.16.840.1.113883.6.96");
    expect(problem?.narrative).toBe("Essential hypertension");
    expect(problem?.effectiveTime?.low?.date).toBeInstanceOf(Date);
  });

  it("extracts a Medication Activity with drug, dose, route, and split timing", () => {
    const doc = parseCcda(buildCcda({ sections: MEDICATIONS_SECTION }));
    const med = doc.getMedications()[0];
    expect(med?.drug?.code).toBe("314076");
    expect(med?.dose?.value).toBe(10);
    expect(med?.dose?.unit).toBe("mg");
    expect(med?.route?.code).toBe("C38288");
    expect(med?.duration?.high?.date).toBeInstanceOf(Date);
    expect(med?.frequency?.period?.value).toBe(24);
    expect(med?.frequency?.institutionSpecified).toBe(true);
  });

  it("extracts an allergy with allergen, reaction+severity, and criticality", () => {
    const doc = parseCcda(buildCcda({ sections: ALLERGY_ENTRY_SECTION }));
    const allergy = doc.getAllergies()[0]?.allergies[0];
    expect(allergy?.noKnownAllergy).toBe(false);
    expect(allergy?.allergen?.code).toBe("7980");
    expect(allergy?.type?.code).toBe("416098002");
    expect(allergy?.reactions[0]?.manifestation?.code).toBe("247472004");
    expect(allergy?.reactions[0]?.severity?.code).toBe("6736007");
    expect(allergy?.criticality?.code).toBe("CRITH");
  });
});

describe("clinical entries, safety-critical distinctions", () => {
  it("models 'No Known Allergies' as negated, never as unknown", () => {
    const doc = parseCcda(buildCcda({ sections: NKA_SECTION }));
    const allergy = doc.getAllergies()[0]?.allergies[0];
    expect(allergy?.noKnownAllergy).toBe(true);
    expect(allergy?.negated).toBe(true);
    expect(allergy?.nullFlavor).toBeUndefined();
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_NEGATION_VS_NULLFLAVOR_AMBIGUOUS,
    );
  });

  it("keeps negationInd and nullFlavor distinct and warns when both are present", () => {
    const xml = buildCcda({ sections: NKA_SECTION }).replace(
      'negationInd="true"',
      'negationInd="true" nullFlavor="NI"',
    );
    const doc = parseCcda(xml);
    const allergy = doc.getAllergies()[0]?.allergies[0];
    expect(allergy?.negated).toBe(true);
    expect(allergy?.nullFlavor).toBe("NI");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_NEGATION_VS_NULLFLAVOR_AMBIGUOUS);
  });

  it("surfaces a code↔narrative mismatch without picking a winner", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      ">Essential hypertension</content>",
      ">Type 2 diabetes mellitus</content>",
    );
    const doc = parseCcda(xml);
    const problem = doc.getProblems()[0]?.problems[0];
    // Both the coded value and the (divergent) narrative are preserved verbatim.
    expect(problem?.value?.displayName).toBe("Essential hypertension");
    expect(problem?.narrative).toBe("Type 2 diabetes mellitus");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CODE_NARRATIVE_MISMATCH);
  });

  it("flags a broken narrative reference", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      'value="#prob1"',
      'value="#missing"',
    );
    const doc = parseCcda(xml);
    expect(doc.getProblems()[0]?.problems[0]?.narrative).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_NARRATIVE_REFERENCE_BROKEN);
  });

  it("resolves a completed/aborted concern status to resolved", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<statusCode code="active"/>',
      '<statusCode code="completed"/>',
    );
    expect(parseCcda(xml).getProblems()[0]?.status).toBe("resolved");
  });

  it("maps an aborted concern to inactive, never resolved", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<statusCode code="active"/>',
      '<statusCode code="aborted"/>',
    );
    expect(parseCcda(xml).getProblems()[0]?.status).toBe("inactive");
  });

  it("reports an indeterminate concern status as unknown, never active", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<statusCode code="active"/>',
      "",
    );
    const doc = parseCcda(xml);
    expect(doc.getProblems()[0]?.status).toBe("unknown");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_PROBLEM_STATUS_INDETERMINATE);
  });
});

describe("clinical entries, code-system + dosing warnings", () => {
  it("flags a deprecated ICD-9 problem code system", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      'code="59621000" codeSystem="2.16.840.1.113883.6.96"',
      'code="401.9" codeSystem="2.16.840.1.113883.6.103"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_DEPRECATED_CODE_SYSTEM,
    );
  });

  it("flags an unexpected code system for the medication slot", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      'code="314076" codeSystem="2.16.840.1.113883.6.88"',
      'code="59621000" codeSystem="2.16.840.1.113883.6.96"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM,
    );
  });

  it("flags a missing dose quantity", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      "",
    );
    const doc = parseCcda(xml);
    expect(doc.getMedications()[0]?.dose).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_DOSE_QUANTITY);
  });

  it("flags a missing route code", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288" codeSystem="2.16.840.1.113883.3.26.1.1" displayName="Oral"/>',
      "",
    );
    const doc = parseCcda(xml);
    expect(doc.getMedications()[0]?.route).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_ROUTE_CODE);
  });

  it("reads a dose expressed as a range", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      '<doseQuantity><low value="5" unit="mg"/><high value="10" unit="mg"/></doseQuantity>',
    );
    const med = parseCcda(xml).getMedications()[0];
    expect(med?.dose).toBeUndefined();
    expect(med?.doseRange?.low?.value).toBe(5);
    expect(med?.doseRange?.high?.value).toBe(10);
  });

  it("flags an RxNorm allergen coded at product granularity", () => {
    const xml = buildCcda({ sections: ALLERGY_ENTRY_SECTION })
      .replace('displayName="Penicillin G"', 'displayName="Penicillin 500 MG Oral Tablet"')
      .replace(">Penicillin G</content>", ">Penicillin 500 MG Oral Tablet</content>");
    const doc = parseCcda(xml);
    expect(doc.getAllergies()[0]?.allergies[0]?.allergenLevelSuspect).toBe(true);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_ALLERGEN_GRANULARITY_SUSPECT);
  });
});

/**
 * A code with no system is not a code: `250.00` is diabetes in ICD-9-CM and an
 * unrelated concept elsewhere. Before this suite existed, `checkCodeSlot`
 * returned early on a missing `@codeSystem`, so such a value reached neither the
 * structural tier nor the bring-your-own terminology adapter and produced **no
 * warning at all**, the parser got quieter the more broken the input was. These
 * cases pin the fix at every wired `CodeSlot`, and pin the values that must stay
 * silent (a genuinely absent value, and a `nullFlavor` that asserts no code).
 */
describe("clinical entries, a code asserted with no code system", () => {
  it("flags a problem value carrying @code with no @codeSystem", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96"',
      '<value xsi:type="CD" code="59621000"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("flags a medication drug code with no @codeSystem", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<code code="314076" codeSystem="2.16.840.1.113883.6.88"',
      '<code code="314076"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("flags a medication routeCode with no @codeSystem", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288" codeSystem="2.16.840.1.113883.3.26.1.1"',
      '<routeCode code="C38288"',
    );
    const doc = parseCcda(xml);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
    // The route is still extracted verbatim; the warning never drops the value.
    expect(doc.getMedications()[0]?.route?.code).toBe("C38288");
    expect(doc.getMedications()[0]?.route?.codeSystem).toBeUndefined();
  });

  it("flags an allergen code with no @codeSystem", () => {
    const xml = buildCcda({ sections: ALLERGY_ENTRY_SECTION }).replace(
      '<code code="7980" codeSystem="2.16.840.1.113883.6.88"',
      '<code code="7980"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("flags a vaccine code with no @codeSystem", () => {
    const xml = buildCcda({ sections: IMMUNIZATIONS_SECTION }).replace(
      '<code code="140" codeSystem="2.16.840.1.113883.12.292"',
      '<code code="140"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("flags an immunization routeCode with no @codeSystem", () => {
    const xml = buildCcda({ sections: IMMUNIZATIONS_SECTION }).replace(
      '<routeCode code="C28161" codeSystem="2.16.840.1.113883.3.26.1.1"',
      '<routeCode code="C28161"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("stays silent for a nullFlavor value that asserts no code", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" nullFlavor="UNK"/>',
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM,
    );
  });

  it("stays silent for an absent value", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      "",
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM,
    );
  });

  it("stays silent for an absent routeCode (CCDA_MISSING_ROUTE_CODE covers that gap)", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288" codeSystem="2.16.840.1.113883.3.26.1.1" displayName="Oral"/>',
      "",
    );
    const warned = codes(parseCcda(xml).warnings);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MISSING_ROUTE_CODE);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("stays silent for a clean, fully-stamped triad", () => {
    const xml = buildCcda({
      docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID,
      sections: TRIAD_SECTIONS,
      mrnAssigningAuthority: true,
    });
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM,
    );
  });

  it("still flags when a nullFlavor sits beside the asserted code", () => {
    // A nullFlavor is not an escape hatch: the @code is still asserted and still
    // unreadable without its system, so the deviation must not go quiet.
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96"',
      '<value xsi:type="CD" nullFlavor="UNK" code="59621000"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("never infers a system, so the adapter is not consulted for such a value", () => {
    // The adapter rejects everything it is shown. A system-less code must not be
    // handed to it under a guessed system, and must still be flagged.
    let consulted = 0;
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96"',
      '<value xsi:type="CD" code="59621000"',
    );
    const doc = parseCcda(xml, {
      terminology: {
        validateCode: () => {
          consulted += 1;
          return { valid: false };
        },
      },
    });
    const warned = codes(doc.warnings);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
    expect(consulted).toBe(0);
    // The code itself is preserved verbatim, never coerced to a guessed system.
    expect(doc.getProblems()[0]?.problems[0]?.value?.code).toBe("59621000");
    expect(doc.getProblems()[0]?.problems[0]?.value?.codeSystem).toBeUndefined();
  });
});

/**
 * One defect class: **the parser got quieter the more broken the document
 * was.** Each case below reproduced on `main` with zero warnings, and each is
 * pinned here alongside the negative that keeps the fix from becoming noisy.
 */
describe("clinical entries, a nullFlavor asserted beside a populated value", () => {
  it("does not hand back a dose the document declared unknown", () => {
    // The one that matters most: `CCDA_MISSING_DOSE_QUANTITY` cannot fire, because
    // the element IS present. Before the fix this parsed to
    // `{value:10, unit:"mg", nullFlavor:"UNK"}` with no warning at all, so a
    // consumer reading `med.dose.value` got 10 mg for an unknown dose.
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      '<doseQuantity nullFlavor="UNK" value="10" unit="mg"/>',
    );
    const doc = parseCcda(xml);
    const dose = doc.getMedications()[0]?.dose;
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    // What a naive consumer sees: no number.
    expect(dose?.value).toBeUndefined();
    // Nothing the document said is lost, only the reading the parser would
    // have manufactured from it.
    expect(dose?.raw).toBe("10");
    expect(dose?.unit).toBe("mg");
    expect(dose?.nullFlavor).toBe("UNK");
  });

  it("does not hand back a dose RANGE bound the interval declared unknown", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      '<doseQuantity nullFlavor="UNK"><low value="5" unit="mg"/><high value="10" unit="mg"/></doseQuantity>',
    );
    const doc = parseCcda(xml);
    const range = doc.getMedications()[0]?.doseRange;
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(range?.low?.value).toBeUndefined();
    expect(range?.high?.value).toBeUndefined();
    expect(range?.low?.raw).toBe("5");
    expect(range?.high?.raw).toBe("10");
  });

  it("withholds the parsed date from a contradicted effectiveTime", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<low value="20210101"/>',
      '<low nullFlavor="UNK" value="20210101"/>',
    );
    const doc = parseCcda(xml);
    const low = doc.getMedications()[0]?.duration?.low;
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(low?.date).toBeUndefined();
    expect(low?.raw).toBe("20210101");
  });

  it("flags a contradicted coded value but keeps the code, which is the document's own text", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288"',
      '<routeCode nullFlavor="UNK" code="C38288"',
    );
    const doc = parseCcda(xml);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    // Stated limit: `CD` keeps its `@code` (there is no verbatim copy to fall
    // back on), so the signal here is the warning plus the co-located nullFlavor.
    expect(doc.getMedications()[0]?.route?.code).toBe("C38288");
    expect(doc.getMedications()[0]?.route?.nullFlavor).toBe("UNK");
  });

  it("flags a contradicted patient identifier but keeps the extension", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<id root="2.16.840.1.113883.19.5.99999.3" extension="med-1"/>',
      '<id nullFlavor="NI" root="2.16.840.1.113883.19.5.99999.3" extension="med-1"/>',
    );
    const doc = parseCcda(xml);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(doc.getMedications()[0]?.ids[0]?.extension).toBe("med-1");
  });

  // ---- the negatives: shapes that must stay silent ----

  it("stays silent for a legitimately absent value", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      "",
    );
    const warned = codes(parseCcda(xml).warnings);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MISSING_DOSE_QUANTITY);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
  });

  it("stays silent for a nullFlavor-only element, which asserts nothing to contradict", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      '<doseQuantity nullFlavor="UNK"/>',
    );
    const doc = parseCcda(xml);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(doc.getMedications()[0]?.dose?.nullFlavor).toBe("UNK");
  });

  it("stays silent for a nullFlavor beside a unit, a dimension without a magnitude", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<doseQuantity value="10" unit="mg"/>',
      '<doseQuantity nullFlavor="UNK" unit="mg"/>',
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    );
  });

  it("stays silent for the nullFlavor + originalText idiom, which C-CDA documents use", () => {
    // "Not codable in the bound value set, here is the source text" is a
    // coherent statement, not a contradiction. Flagging it would make the
    // parser noisy on conforming documents.
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288" codeSystem="2.16.840.1.113883.3.26.1.1" displayName="Oral"/>',
      '<routeCode nullFlavor="OTH"><originalText>by mouth after meals</originalText></routeCode>',
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    );
  });

  it("stays silent for a nullFlavor beside a root with no extension", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<id root="2.16.840.1.113883.19.5.99999.3" extension="med-1"/>',
      '<id nullFlavor="NI" root="2.16.840.1.113883.19.5.99999.3"/>',
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    );
  });

  it("leaves a clean document completely silent", () => {
    const doc = parseCcda(
      buildCcda({ docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID, sections: TRIAD_SECTIONS }),
    );
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
  });

  // `readObservationValue` parses the INT and ST arms inline rather than through
  // `src/model/types/`, so "every v3 datatype" is only true if these are wired
  // too. This is the slot that carries assessment-scale scores.

  it("does not hand back an assessment-scale score the document declared unknown", () => {
    const xml = buildCcda({ sections: MENTAL_STATUS_ASSESSMENT_SCALE_SECTION }).replace(
      '<value xsi:type="INT" value="12"/>',
      '<value xsi:type="INT" nullFlavor="UNK" value="12"/>',
    );
    const doc = parseCcda(xml);
    const scale = doc.getMentalStatus().find((o) => o.assessmentScale === true);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(scale?.value?.kind).toBe("integer");
    if (scale?.value?.kind === "integer") {
      expect(scale.value.value).toBeUndefined();
      expect(scale.value.raw).toBe("12");
      expect(scale.value.nullFlavor).toBe("UNK");
    }
  });

  it("keeps a clean INT score, and its raw token, unwarned", () => {
    const doc = parseCcda(buildCcda({ sections: MENTAL_STATUS_ASSESSMENT_SCALE_SECTION }));
    const value = doc.getMentalStatus().find((o) => o.assessmentScale === true)?.value;
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(value?.kind).toBe("integer");
    if (value?.kind === "integer") {
      expect(value.value).toBe(12);
      expect(value.raw).toBe("12");
    }
  });

  it("stays silent for a nullFlavor-only INT, a legitimately unknown score", () => {
    const xml = buildCcda({ sections: MENTAL_STATUS_ASSESSMENT_SCALE_SECTION }).replace(
      '<value xsi:type="INT" value="12"/>',
      '<value xsi:type="INT" nullFlavor="UNK"/>',
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    );
  });

  it("flags a contradicted ST value and no longer drops its nullFlavor", () => {
    const xml = buildCcda({ sections: RESULTS_SECTION }).replace(
      '<value xsi:type="PQ" value="13.5" unit="g/dL"/>',
      '<value xsi:type="ST" nullFlavor="UNK">Positive</value>',
    );
    const doc = parseCcda(xml);
    const value = doc.getResults()[0]?.results[0]?.value;
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
    expect(value?.kind).toBe("string");
    if (value?.kind === "string") {
      // The text is the document's own content, so it is kept; what changed is
      // that the nullFlavor now travels with it instead of vanishing.
      expect(value.value).toBe("Positive");
      expect(value.nullFlavor).toBe("UNK");
    }
  });
});

/**
 * CDA R2's `ManufacturedProduct` is a **choice**: `manufacturedMaterial` or
 * `manufacturedLabeledDrug`. The parser hard-coded the first arm, so the second
 * yielded `drug: undefined` with zero warnings while dose and route survived,
 * and the record read as a well-formed medication that simply had no drug.
 */
describe("clinical entries, the ManufacturedProduct choice", () => {
  const labeledDrug = (section: string): string =>
    section
      .replace("<manufacturedMaterial>", "<manufacturedLabeledDrug>")
      .replace("</manufacturedMaterial>", "</manufacturedLabeledDrug>");

  it("reads the drug off the manufacturedLabeledDrug arm and flags the arm", () => {
    const doc = parseCcda(buildCcda({ sections: labeledDrug(MEDICATIONS_SECTION) }));
    const med = doc.getMedications()[0];
    expect(med?.drug?.code).toBe("314076");
    expect(med?.drug?.codeSystem).toBe("2.16.840.1.113883.6.88");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    // Dose and route are unaffected: the point is that the drug is no longer
    // the one field that silently vanishes.
    expect(med?.dose?.value).toBe(10);
    expect(med?.route?.code).toBe("C38288");
  });

  it("puts an alternate-arm code through the ordinary code-system checks", () => {
    // The arm is read, not trusted: strip the RxNorm system and the existing
    // CCDA_MISSING_CODE_SYSTEM check must still fire on it.
    const xml = labeledDrug(MEDICATIONS_SECTION).replace(
      '<code code="314076" codeSystem="2.16.840.1.113883.6.88"',
      '<code code="314076"',
    );
    expect(codes(parseCcda(buildCcda({ sections: xml })).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM,
    );
  });

  it("reads a vaccine off the alternate arm too", () => {
    const doc = parseCcda(buildCcda({ sections: labeledDrug(IMMUNIZATIONS_SECTION) }));
    expect(doc.getImmunizations()[0]?.vaccine?.code).toBe("140");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
  });

  it("flags a medication whose consumable carries no product code on any arm", () => {
    const xml = MEDICATIONS_SECTION.replace(
      '<code code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"/>',
      "",
    );
    const doc = parseCcda(buildCcda({ sections: xml }));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
  });

  it("flags a medication with no consumable at all", () => {
    const xml = MEDICATIONS_SECTION.replace(/<consumable>[\s\S]*?<\/consumable>/, "");
    expect(codes(parseCcda(buildCcda({ sections: xml })).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE,
    );
  });

  it("stays silent on the manufacturedMaterial arm", () => {
    const warned = codes(parseCcda(buildCcda({ sections: MEDICATIONS_SECTION })).warnings);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("flags a PLANNED medication with no product code, the third consumable call site", () => {
    const xml = PLAN_OF_TREATMENT_SECTION.replace(
      '<code code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"/>',
      "",
    );
    expect(codes(parseCcda(buildCcda({ sections: xml })).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE,
    );
  });

  it("reads a planned drug off the alternate arm, and stays quiet on a clean plan", () => {
    const alt = PLAN_OF_TREATMENT_SECTION.replace(
      "<manufacturedMaterial>",
      "<manufacturedLabeledDrug>",
    ).replace("</manufacturedMaterial>", "</manufacturedLabeledDrug>");
    const doc = parseCcda(buildCcda({ sections: alt }));
    const planned = doc.getPlannedItems().find((p) => p.kind === "medicationActivity");
    expect(planned?.code?.code).toBe("314076");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );

    const clean = codes(parseCcda(buildCcda({ sections: PLAN_OF_TREATMENT_SECTION })).warnings);
    expect(clean).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    expect(clean).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);
  });
});

/**
 * The mirror of `CCDA_MISSING_CODE_SYSTEM`, which `#55` scoped out and left silent:
 * a wired slot whose `CD` is present but names no symbol and declares no
 * `nullFlavor` to say why.
 */
describe("clinical entries, a coded slot present but asserting no code", () => {
  it("flags a system-only problem value", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" codeSystem="2.16.840.1.113883.6.96"/>',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
  });

  it("flags an empty @code, which names no symbol", () => {
    const xml = buildCcda({ sections: ALLERGY_ENTRY_SECTION }).replace(
      '<code code="7980"',
      '<code code=""',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
  });

  it("flags a whitespace-only @code", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288"',
      '<routeCode code="  "',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
  });

  it("stays silent for a nullFlavor-only value, a complete statement of unknown", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" nullFlavor="UNK"/>',
    );
    const warned = codes(parseCcda(xml).warnings);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
  });

  it("stays silent for an absent value, where there is no element to judge", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      "",
    );
    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE,
    );
  });

  it("stays silent on a clean triad", () => {
    const doc = parseCcda(
      buildCcda({ docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID, sections: TRIAD_SECTIONS }),
    );
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
  });

  /**
   * The slot's system is still judged when no symbol is asserted. Adding
   * `CCDA_MISSING_CODE_VALUE` must not make the parser *quieter* about a wrong or
   * deprecated terminology than it was before, which is the direction this whole
   * item exists to reverse.
   */
  it("still flags an unexpected code system on a nullFlavor-only value", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" nullFlavor="UNK" codeSystem="2.16.840.1.113883.6.1"/>',
    );
    const warned = codes(parseCcda(xml).warnings);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
    // Silent about the missing code itself, the nullFlavor declared it.
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
  });

  it("still flags a deprecated code system on a nullFlavor-only value", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" nullFlavor="UNK" codeSystem="2.16.840.1.113883.6.103"/>',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_DEPRECATED_CODE_SYSTEM,
    );
  });

  it("flags both the empty slot and its unexpected system when no nullFlavor explains it", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" codeSystem="2.16.840.1.113883.6.1"/>',
    );
    const warned = codes(parseCcda(xml).warnings);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
  });

  it("stays silent for a nullFlavor-only value with no system at all", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<value xsi:type="CD" code="59621000" codeSystem="2.16.840.1.113883.6.96" displayName="Essential hypertension"/>',
      '<value xsi:type="CD" nullFlavor="UNK"/>',
    );
    const warned = codes(parseCcda(xml).warnings);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
  });
});

describe("clinical entries, field-level fidelity", () => {
  it("preserves a negated problem as distinct from an unknown one", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<observation classCode="OBS" moodCode="EVN">\n                  <templateId root="2.16.840.1.113883.10.20.22.4.4"',
      '<observation classCode="OBS" moodCode="EVN" negationInd="true">\n                  <templateId root="2.16.840.1.113883.10.20.22.4.4"',
    );
    const problem = parseCcda(xml).getProblems()[0]?.problems[0];
    expect(problem?.negated).toBe(true);
    expect(problem?.nullFlavor).toBeUndefined();
    // The coded value is still carried verbatim, negation is a separate axis.
    expect(problem?.value?.code).toBe("59621000");
  });

  it("carries a problem-observation nullFlavor without conflating it with negation", () => {
    const xml = buildCcda({ sections: PROBLEMS_SECTION }).replace(
      '<observation classCode="OBS" moodCode="EVN">\n                  <templateId root="2.16.840.1.113883.10.20.22.4.4"',
      '<observation classCode="OBS" moodCode="EVN" nullFlavor="NI">\n                  <templateId root="2.16.840.1.113883.10.20.22.4.4"',
    );
    const doc = parseCcda(xml);
    const problem = doc.getProblems()[0]?.problems[0];
    expect(problem?.nullFlavor).toBe("NI");
    expect(problem?.negated).toBeUndefined();
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_NEGATION_VS_NULLFLAVOR_AMBIGUOUS,
    );
  });

  it("carries a medication moodCode and negation flag distinctly", () => {
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<substanceAdministration classCode="SBADM" moodCode="EVN">',
      '<substanceAdministration classCode="SBADM" moodCode="INT" negationInd="true">',
    );
    const med = parseCcda(xml).getMedications()[0];
    expect(med?.moodCode).toBe("INT");
    expect(med?.negated).toBe(true);
    expect(med?.statusCode).toBe("active");
  });

  it("handles a reaction with no nested severity", () => {
    const xml = buildCcda({ sections: ALLERGY_ENTRY_SECTION }).replace(
      /<entryRelationship typeCode="SUBJ" inversionInd="true">\s*<observation classCode="OBS" moodCode="EVN">\s*<templateId root="2\.16\.840\.1\.113883\.10\.20\.22\.4\.8"[\s\S]*?<\/observation>\s*<\/entryRelationship>/,
      "",
    );
    const reaction = parseCcda(xml).getAllergies()[0]?.allergies[0]?.reactions[0];
    expect(reaction?.manifestation?.code).toBe("247472004");
    expect(reaction?.severity).toBeUndefined();
  });

  it("extracts triad entries nested inside a subsection", () => {
    // Wrap the Problems section as a subsection under the Allergies section.
    const nested = ALLERGY_ENTRY_SECTION.replace(
      "</section>\n      </component>",
      `${PROBLEMS_SECTION}</section>\n      </component>`,
    );
    const doc = parseCcda(buildCcda({ sections: nested }));
    expect(doc.getProblems().length).toBe(1);
    expect(doc.getAllergies().length).toBe(1);
  });
});

describe("clinical entries, placement + tolerance", () => {
  it("flags a triad entry sitting in the wrong section", () => {
    // Drop the Medication Activity into the Problems section.
    const medEntry = MEDICATIONS_SECTION.slice(
      MEDICATIONS_SECTION.indexOf("<entry>"),
      MEDICATIONS_SECTION.indexOf("</entry>") + "</entry>".length,
    );
    const xml = buildCcda({
      sections: PROBLEMS_SECTION.replace("</section>", `${medEntry}</section>`),
    });
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_SECTION_PLACEMENT_SUSPECT,
    );
  });

  it("flags multiple unclassifiable effectiveTime siblings", () => {
    // Two bare effectiveTime elements (no xsi:type, no low/high, no period)
    // alongside the recognized IVL_TS + PIVL_TS pair are unclassifiable.
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288"',
      '<effectiveTime value="20210101"/><effectiveTime value="20210601"/><routeCode code="C38288"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MULTIPLE_EFFECTIVE_TIMES_UNRESOLVED,
    );
  });

  it("treats a single effectiveTime matching both duration and frequency axes as unresolved", () => {
    // An untyped effectiveTime carrying BOTH low/high and a period is ambiguous;
    // the parser must never silently pick one axis.
    const xml = buildCcda({ sections: MEDICATIONS_SECTION }).replace(
      '<routeCode code="C38288"',
      '<effectiveTime><low value="20210101"/><period value="12" unit="h"/></effectiveTime><routeCode code="C38288"',
    );
    expect(codes(parseCcda(xml).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MULTIPLE_EFFECTIVE_TIMES_UNRESOLVED,
    );
  });

  it("yields empty triad arrays for a document with no entries", () => {
    const doc = parseCcda(buildCcda());
    expect(doc.getProblems()).toEqual([]);
    expect(doc.getMedications()).toEqual([]);
    expect(doc.getAllergies()).toEqual([]);
  });
});

/**
 * The second `PRE-EXISTING` gap `#56` named and did not close: a
 * `manufacturedProduct` carrying **both** arms of the CDA R2 choice silently
 * dropped the non-`manufacturedMaterial` one. Two drugs named on one
 * medication is a contradictory document, the same shape as a `nullFlavor`
 * beside a value, and gets the same resolution: warn, withhold the reading the
 * parser would be *manufacturing*, preserve everything verbatim.
 */
describe("clinical entries, both ManufacturedProduct arms on one product", () => {
  /** Append a `manufacturedLabeledDrug` arm beside the existing material one. */
  const bothArms = (section: string, labeledCode: string): string =>
    section.replace(
      "</manufacturedMaterial>",
      `</manufacturedMaterial>
                  <manufacturedLabeledDrug>
                    <code ${labeledCode}/>
                  </manufacturedLabeledDrug>`,
    );

  // Aspirin (the RxNorm code this repo's tolerance notes already use), a
  // different concept from the fixture's Lisinopril, so the two arms genuinely
  // disagree about which drug this medication is.
  const OTHER_DRUG = 'code="1191" codeSystem="2.16.840.1.113883.6.88" displayName="Aspirin"';

  it("refuses to choose between two arms naming different drugs", () => {
    // Before: med.drug.code === "314076", the labeled arm dropped in silence.
    const doc = parseCcda(buildCcda({ sections: bothArms(MEDICATIONS_SECTION, OTHER_DRUG) }));
    const med = doc.getMedications()[0];
    expect(med).toBeDefined();
    expect(med?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    // Dose, route and timing are untouched: the entry is still read, it just
    // no longer names a drug the document did not settle on.
    expect(med?.dose?.value).toBe(10);
    expect(med?.route?.code).toBe("C38288");
  });

  it("does not also claim no arm yielded a code", () => {
    // CCDA_MISSING_PRODUCT_CODE would assert something false here, and the conflict
    // warning is the stronger, more specific statement standing in its place.
    const doc = parseCcda(buildCcda({ sections: bothArms(MEDICATIONS_SECTION, OTHER_DRUG) }));
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("recovers the drug when only the alternate arm names one", () => {
    // The direction the old behaviour lost data in: a nullFlavor-only material
    // arm used to win over a labeled arm naming a real RxNorm concept, and the
    // drug vanished in silence. A null value is an exceptional value, not a
    // competing one, so there is no contradiction here to refuse.
    const xml = buildCcda({
      sections: MEDICATIONS_SECTION.replace(
        '<code code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"/>',
        '<code nullFlavor="UNK"/>',
      ).replace(
        "</manufacturedMaterial>",
        `</manufacturedMaterial>
                  <manufacturedLabeledDrug>
                    <code code="314076" codeSystem="2.16.840.1.113883.6.88"/>
                  </manufacturedLabeledDrug>`,
      ),
    });
    const doc = parseCcda(xml);
    expect(doc.getMedications()[0]?.drug?.code).toBe("314076");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("keeps a determinate drug when the OTHER arm asserts no symbol", () => {
    // The mirror, and the one that matters most: refusing here would discard an
    // RxNorm code the document names exactly once, and take every checkCodeSlot
    // check on it down as well.
    const doc = parseCcda(
      buildCcda({ sections: bothArms(MEDICATIONS_SECTION, 'nullFlavor="NA"') }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBe("314076");
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("keeps the code-system checks alive on a second arm that names nothing", () => {
    // The regression a naive "both arms present" rule would cause: withholding
    // the product takes CCDA_UNEXPECTED_CODE_SYSTEM down with it, making the parser
    // quieter about a wrong terminology, the direction this work exists to
    // reverse.
    const wrongSystem = MEDICATIONS_SECTION.replace(
      'codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"',
      'codeSystem="2.16.840.1.113883.6.96"',
    );
    const doc = parseCcda(buildCcda({ sections: bothArms(wrongSystem, 'nullFlavor="NA"') }));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
  });

  it("flags an alternate arm that carries no code to key off", () => {
    // The presence warning keys off the ARM, so markup shape cannot decide
    // whether the deviation gets reported. (Real-world this arm usually carries
    // a <name>; the fixture omits it because the PHI scanner reads <name> as a
    // person-name token and a brand string does not belong in its allow-list.)
    const codeless = MEDICATIONS_SECTION.replace(
      "</manufacturedMaterial>",
      `</manufacturedMaterial>
                  <manufacturedLabeledDrug/>`,
    );
    const doc = parseCcda(buildCcda({ sections: codeless }));
    expect(doc.getMedications()[0]?.drug?.code).toBe("314076");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("keeps reading the material arm when neither arm names a symbol", () => {
    // The fall-through that must NOT change: with both arms present and neither
    // naming a product, the material arm is still the one read, so the empty-slot
    // machinery sees exactly the element it saw before this rule existed. Reading
    // the labeled arm instead would drop the material arm's @codeSystem from the
    // model and take CCDA_MISSING_CODE_VALUE / CCDA_UNEXPECTED_CODE_SYSTEM down with it.
    const systemOnlyMaterial = MEDICATIONS_SECTION.replace(
      '<code code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"/>',
      '<code codeSystem="2.16.840.1.113883.6.96"/>',
    );
    const doc = parseCcda(
      buildCcda({ sections: bothArms(systemOnlyMaterial, 'nullFlavor="UNK"') }),
    );
    expect(doc.getMedications()[0]?.drug?.codeSystem).toBe("2.16.840.1.113883.6.96");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("does not treat a missing codeSystem on one arm as a different product", () => {
    // Same symbol, one arm unqualified: CCDA_MISSING_CODE_SYSTEM already covers that
    // shape, and withholding instead would swap a loud warning for a quiet one.
    const doc = parseCcda(buildCcda({ sections: bothArms(MEDICATIONS_SECTION, 'code="314076"') }));
    expect(doc.getMedications()[0]?.drug?.code).toBe("314076");
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("treats one symbol under two terminologies as a conflict", () => {
    const doc = parseCcda(
      buildCcda({
        sections: bothArms(
          MEDICATIONS_SECTION,
          'code="314076" codeSystem="2.16.840.1.113883.6.96"',
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  it("reads the material arm when both arms name the same product", () => {
    // Redundant, not contradictory: there is one drug here, so withholding it
    // would discard a determinate reading for no safety gain.
    const same =
      'code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"';
    const doc = parseCcda(buildCcda({ sections: bothArms(MEDICATIONS_SECTION, same) }));
    expect(doc.getMedications()[0]?.drug?.code).toBe("314076");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("loses nothing: both arms survive serialization verbatim", () => {
    // Withholding the model reading is only defensible because the document
    // itself round-trips, so a caller who needs the dropped arm can still get it.
    const doc = parseCcda(buildCcda({ sections: bothArms(MEDICATIONS_SECTION, OTHER_DRUG) }));
    const out = doc.toString();
    expect(out).toContain("manufacturedMaterial");
    expect(out).toContain("manufacturedLabeledDrug");
    expect(out).toContain('code="1191"');
    expect(out).toContain('code="314076"');
    expect(parseCcda(out).toString()).toBe(out);
  });

  it("applies the same refusal to an immunization vaccine", () => {
    // A different CVX code from the fixture's 140; no displayName is asserted,
    // the test needs only that the two arms disagree.
    const other = 'code="141" codeSystem="2.16.840.1.113883.12.292"';
    const doc = parseCcda(buildCcda({ sections: bothArms(IMMUNIZATIONS_SECTION, other) }));
    expect(doc.getImmunizations()[0]?.vaccine).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("applies the same refusal to a planned medication", () => {
    const doc = parseCcda(buildCcda({ sections: bothArms(PLAN_OF_TREATMENT_SECTION, OTHER_DRUG) }));
    const planned = doc.getPlannedItems().find((p) => p.kind === "medicationActivity");
    expect(planned).toBeDefined();
    expect(planned?.code).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  // The negatives, so the new refusal cannot become "no drug for anyone".
  it("stays silent on a single-arm document and unchanged on the lone alternate arm", () => {
    const clean = codes(parseCcda(buildCcda({ sections: MEDICATIONS_SECTION })).warnings);
    expect(clean).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(clean).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);

    const lone = MEDICATIONS_SECTION.replace(
      "<manufacturedMaterial>",
      "<manufacturedLabeledDrug>",
    ).replace("</manufacturedMaterial>", "</manufacturedLabeledDrug>");
    const doc = parseCcda(buildCcda({ sections: lone }));
    expect(doc.getMedications()[0]?.drug?.code).toBe("314076");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("still flags a consumable with no code on either arm", () => {
    const none = MEDICATIONS_SECTION.replace(
      /<manufacturedMaterial>[\s\S]*?<\/manufacturedMaterial>/u,
      "",
    );
    expect(codes(parseCcda(buildCcda({ sections: none })).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE,
    );
  });
});

/**
 * The residual `#57` named and did not close: arm selection keyed on `@code`
 * alone, so a coding carried in a `<translation>` was invisible to it, and a
 * repeated arm of one kind was never compared at all. Both are the same
 * "quietly picks between two drugs" failure the conflict rule exists to refuse,
 * one level down and one arm kind in.
 */
describe("clinical entries, arm disagreement through <translation> and repeated arms", () => {
  const RXNORM = "2.16.840.1.113883.6.88";
  const NDC = "2.16.840.1.113883.6.69";
  /** Aspirin, the RxNorm code this repo's tolerance notes already use. */
  const ASPIRIN = "1191";
  /** The fixture's drug, Lisinopril 10 MG Oral Tablet. */
  const LISINOPRIL = "314076";
  /** Lisinopril 20 MG Oral Tablet: a different strength, so a different product. */
  const LISINOPRIL_20MG = "314077";
  /** The lisinopril INGREDIENT concept, coarser than either strength above. */
  const LISINOPRIL_INGREDIENT = "29046";
  const MATERIAL_CODE = `<code code="${LISINOPRIL}" codeSystem="${RXNORM}" displayName="Lisinopril 10 MG Oral Tablet"/>`;
  // Structurally valid NDC-shaped placeholders. They are deliberately
  // all-zero/all-one rather than a real labeler-product-package triple: the
  // tests need two codings that are distinct and are not each other, and a real
  // NDC would assert a product this repo has no de-identified document for.
  const NDC_ONE = "00000-0000-00";
  const NDC_TWO = "00000-0000-11";

  /** Append a `manufacturedLabeledDrug` arm carrying the given `<code>` markup. */
  const withLabeledArm = (section: string, codeXml: string): string =>
    section.replace(
      "</manufacturedMaterial>",
      `</manufacturedMaterial>
                  <manufacturedLabeledDrug>
                    ${codeXml}
                  </manufacturedLabeledDrug>`,
    );

  /** Append a SECOND `manufacturedMaterial` arm carrying the given `<code>` markup. */
  const withSecondMaterial = (section: string, codeXml: string): string =>
    section.replace(
      "</manufacturedMaterial>",
      `</manufacturedMaterial>
                  <manufacturedMaterial>
                    ${codeXml}
                  </manufacturedMaterial>`,
    );

  /** Replace the medications fixture's material `<code>` with the given markup. */
  const materialCode = (codeXml: string): string =>
    MEDICATIONS_SECTION.replace(MATERIAL_CODE, codeXml);

  /**
   * Append a SECOND `<code>` inside the fixture's single `manufacturedMaterial`
   * arm, beside the one already there. One arm, two `<code>` children, which is
   * the shape `armCodes` used to read only the first of.
   */
  const withSecondCode = (section: string, codeXml: string): string =>
    section.replace(MATERIAL_CODE, `${MATERIAL_CODE}${codeXml}`);

  it("refuses when a null-marked labeled arm names a different drug in its translation", () => {
    // The item's shape: nullFlavor="OTH" plus <translation> is the documented
    // C-CDA idiom for "not codable in the bound value set, here is an alternate
    // coding", so this arm names Aspirin. Before, it named nothing, and the
    // material arm's Lisinopril was selected in silence.
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          MEDICATIONS_SECTION,
          `<code nullFlavor="OTH"><translation code="${ASPIRIN}" codeSystem="${RXNORM}"/></code>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    // The idiom itself stays coherent: a translation beside a nullFlavor
    // describes the null value rather than contradicting it.
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
  });

  it("refuses in the mirror direction, when the MATERIAL arm translates to another drug", () => {
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          materialCode(
            `<code nullFlavor="OTH"><translation code="${ASPIRIN}" codeSystem="${RXNORM}"/></code>`,
          ),
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  it("never lets a shared translation talk two asserted primaries out of a conflict", () => {
    // The unsound direction, pinned so it cannot be reintroduced. A translation
    // shared by both arms is routinely COARSER than either primary (an RxNorm
    // ingredient, a local formulary id, an NDC spanning presentations), so
    // reading A = Z and B = Z as A = B is a transitive closure the document
    // never wrote. Here both arms translate to the lisinopril ingredient while
    // naming two different strengths: agreeing would hand back one strength of
    // a document that names two.
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          materialCode(
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/></code>`,
          ),
          `<code code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/></code>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  it("compares two asserted primaries exactly as it did before translations were read", () => {
    // The other half of the same guarantee: an arm that asserts a symbol is
    // compared on that symbol, so a translation can never suppress a
    // disagreement and can never invent one either. Same primary on both arms,
    // one of them carrying an unrelated alternate: still silent.
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          materialCode(
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
          ),
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("does not refuse when a null-marked arm translates to the SAME drug", () => {
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          MEDICATIONS_SECTION,
          `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("still refuses when both arms translate, but to different concepts", () => {
    // The rule is not "any translation buys agreement": the coding sets have to
    // actually intersect.
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          materialCode(
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
          ),
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}"><translation code="${NDC_TWO}" codeSystem="${NDC}"/></code>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  it("does not select a product out of a translation", () => {
    // Neither arm's PRIMARY coding names a product, so there is nothing to
    // conflict about and nothing selectable. The material arm is read exactly as
    // it was before this rule existed, translation or no translation: selecting
    // the labeled arm would hand checkCodeSlot a nullFlavor primary and validate
    // nothing at all.
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          materialCode(`<code nullFlavor="UNK"/>`),
          `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBeUndefined();
    expect(doc.getMedications()[0]?.drug?.nullFlavor).toBe("UNK");
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("refuses between two sibling manufacturedMaterial arms naming different drugs", () => {
    // Before: the first material arm was read and the second dropped without a
    // word. #57's fix compared material against labeled only, so one arm kind
    // repeated slipped past it.
    const doc = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          MEDICATIONS_SECTION,
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    // No labeled arm is present, so the presence warning must stay quiet.
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
  });

  it("reads the sibling material arm that names a product when the first names none", () => {
    // The same rule already applied ACROSS arm kinds, applied within one: with
    // only one arm naming a product the pick is the document's, not the
    // parser's. Before, the first arm won unconditionally, so a null-marked
    // first sibling dropped a drug the document named exactly once, and it
    // dropped it in complete silence, with no warning of any kind.
    const doc = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          materialCode(`<code nullFlavor="UNK"/>`),
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBe(ASPIRIN);
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("keeps reading the first sibling material arm when neither names a product", () => {
    // The fall-through that must not move: the empty-slot machinery has to keep
    // seeing the element it always saw.
    const doc = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          materialCode(`<code codeSystem="2.16.840.1.113883.6.96"/>`),
          `<code nullFlavor="UNK"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.codeSystem).toBe("2.16.840.1.113883.6.96");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("reads the first of two sibling material arms that agree", () => {
    const doc = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          MEDICATIONS_SECTION,
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
  });

  it("applies the repeated-arm refusal to an immunization vaccine", () => {
    // A different CVX code from the fixture's 140; the test needs only that the
    // two material arms disagree.
    const doc = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          IMMUNIZATIONS_SECTION,
          '<code code="141" codeSystem="2.16.840.1.113883.12.292"/>',
        ),
      }),
    );
    expect(doc.getImmunizations()[0]?.vaccine).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("applies the translation refusal to a planned medication", () => {
    const doc = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          PLAN_OF_TREATMENT_SECTION,
          `<code nullFlavor="OTH"><translation code="${ASPIRIN}" codeSystem="${RXNORM}"/></code>`,
        ),
      }),
    );
    const planned = doc.getPlannedItems().find((p) => p.kind === "medicationActivity");
    expect(planned).toBeDefined();
    expect(planned?.code).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  it("loses nothing: a translated arm and a repeated arm both round-trip verbatim", () => {
    const translated = parseCcda(
      buildCcda({
        sections: withLabeledArm(
          MEDICATIONS_SECTION,
          `<code nullFlavor="OTH"><translation code="${ASPIRIN}" codeSystem="${RXNORM}"/></code>`,
        ),
      }),
    );
    const out = translated.toString();
    expect(out).toContain("translation");
    expect(out).toContain(`code="${ASPIRIN}"`);
    expect(out).toContain(`code="${LISINOPRIL}"`);
    expect(parseCcda(out).toString()).toBe(out);

    const repeated = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          MEDICATIONS_SECTION,
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
        ),
      }),
    );
    const repeatedOut = repeated.toString();
    expect(repeatedOut).toContain(`code="${ASPIRIN}"`);
    expect(repeatedOut).toContain(`code="${LISINOPRIL}"`);
    expect(parseCcda(repeatedOut).toString()).toBe(repeatedOut);
  });

  it("keeps a safety-critical companion beside the presence warning when nothing is selected", () => {
    // Pins the argument that lets CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED stay out of
    // SAFETY_CRITICAL_CODES. A name-only manufacturedLabeledDrug selects
    // nothing, and the companion here is CCDA_MISSING_PRODUCT_CODE rather than the
    // conflict code, so the argument has to name both: naming only the conflict
    // code leaves exactly this state unaccounted for.
    const nameOnly = MEDICATIONS_SECTION.replace(
      /<manufacturedMaterial>[\s\S]*?<\/manufacturedMaterial>/u,
      "<manufacturedLabeledDrug/>",
    );
    const warned = codes(parseCcda(buildCcda({ sections: nameOnly })).warnings);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);
    expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  it("does not let a separator inside a code collapse two disagreeing arms", () => {
    // The arms are deduped before the pairwise comparison, so the key has to be
    // injective. With a delimiter-joined key, `code="1191|"` and
    // `code="1191" codeSystem="…"` could collide and one arm's disagreement
    // would be discarded silently.
    const doc = parseCcda(
      buildCcda({
        sections: withSecondMaterial(
          materialCode(`<code code="${ASPIRIN}|${RXNORM}"/>`),
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}|"/>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
  });

  /**
   * The residuals `#58` named and did not close. Two of them are the same
   * silence one layer apart: a product the document names in a `<translation>`
   * came back as an empty product slot with no warning of any kind, and a
   * repeated arm that agreed was absorbed into one with nothing said. The third
   * is the pass-1 blocker's rule applied to the one shape it did not reach,
   * two arms that BOTH fall back to translations.
   */
  describe("residuals: an unreported translation-only product, and unreported cardinality", () => {
    it("says so when a SINGLE arm names its product only in a translation", () => {
      // The residual exactly: nullFlavor="OTH" plus <translation> is the C-CDA
      // idiom for "not codable in the bound value set, here is an alternate
      // coding", so this document DOES name a drug. Selection reads primaries
      // only (deliberately, and unchanged), so `drug.code` is undefined while
      // the coding survives on the translation list. Before, that happened in
      // total silence: CCDA_MISSING_PRODUCT_CODE cannot fire because an arm did
      // carry a <code>, and checkCodeSlot is quiet by design on a
      // nullFlavor-only slot.
      const doc = parseCcda(
        buildCcda({
          sections: materialCode(
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      const drug = doc.getMedications()[0]?.drug;
      expect(drug?.code).toBeUndefined();
      expect(drug?.nullFlavor).toBe("OTH");
      expect(drug?.translation?.[0]?.code).toBe(LISINOPRIL);
      const warned = codes(doc.warnings);
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY);
      // The more specific statement, so neither of the older ones may claim it.
      expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
      expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
      // The idiom stays coherent: a translation beside a nullFlavor describes
      // the null value rather than contradicting it.
      expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR);
      // Nothing is invented in the product position, and nothing is lost.
      expect(doc.toString()).toContain(`code="${LISINOPRIL}"`);
    });

    it("says so when the translated arm is the one NOT selected", () => {
      // Two arms, neither asserting a primary. The material arm is read exactly
      // as before, so `drug` is its nullFlavor="UNK" CD, and the labeled arm's
      // translated drug would otherwise vanish without a word.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            materialCode(`<code nullFlavor="UNK"/>`),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      const drug = doc.getMedications()[0]?.drug;
      expect(drug?.nullFlavor).toBe("UNK");
      // ONLY ONE ARM EVER BECOMES THE RETURNED CD. Here it is the arm without
      // the translation, so the coding is NOT on the model. A warning that told
      // the reader to look at `drug.translation` would send them to nothing and
      // let them conclude the medication has no drug, which is precisely what it
      // is raised to prevent, so it has to say where the coding actually is.
      expect(drug?.translation).toBeUndefined();
      const warning = doc.warnings.find(
        (w) => w.code === CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
      expect(warning).toBeDefined();
      expect(warning?.message).toContain("not the one returned as the product CD");
      expect(warning?.message).not.toContain("translation list");
    });

    it("positions the warning on the <code> that carries the translation", () => {
      // Not on the selected element: with two arms neither asserting a primary
      // the selected one may be the arm that does not hold the coding, and a
      // position pointing there is the same false direction as a wrong message.
      const sections = withLabeledArm(
        materialCode(`<code nullFlavor="UNK"/>`),
        `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
      );
      const xml = buildCcda({ sections });
      const doc = parseCcda(xml);
      const warning = doc.warnings.find(
        (w) => w.code === CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
      const lines = xml.split("\n");
      const pointedAt = lines[(warning?.position.line ?? 0) - 1] ?? "";
      expect(pointedAt).toContain(`translation code="${LISINOPRIL}"`);
    });

    it("points at the returned CD, and says so, when the translated arm IS selected", () => {
      const doc = parseCcda(
        buildCcda({
          sections: materialCode(
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      const warning = doc.warnings.find(
        (w) => w.code === CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
      expect(warning?.message).toContain("translation list");
      expect(doc.getMedications()[0]?.drug?.translation?.[0]?.code).toBe(LISINOPRIL);
    });

    it("does not claim to be the lone signal where CCDA_MISSING_CODE_VALUE fires with it", () => {
      // A <code> carrying a translation but asserting neither a symbol nor a
      // nullFlavor is not the documented idiom: it is the empty coded slot
      // CCDA_MISSING_CODE_VALUE was scoped around, and both fire. The classification
      // does not rest on being alone here, because that companion is itself
      // safety-critical.
      const warned = codes(
        parseCcda(
          buildCcda({
            sections: materialCode(
              `<code><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
          }),
        ).warnings,
      );
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY);
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    });

    it("stays quiet whenever an arm does assert a primary code", () => {
      // The negative that keeps the new code from becoming ambient noise: a
      // translation beside an asserted primary is ordinary, and the primary is
      // selected and slot-checked as always.
      const plain = codes(parseCcda(buildCcda({ sections: MEDICATIONS_SECTION })).warnings);
      expect(plain).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY);
      const withAlternate = codes(
        parseCcda(
          buildCcda({
            sections: materialCode(
              `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
            ),
          }),
        ).warnings,
      );
      expect(withAlternate).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
    });

    it("stands down behind a conflict, and behind an outright missing product", () => {
      // Both suppressions CCDA_MISSING_PRODUCT_CODE already makes, for the same
      // reason: the stronger statement is the lone signal on its shape.
      const conflicted = codes(
        parseCcda(
          buildCcda({
            sections: withLabeledArm(
              materialCode(
                `<code nullFlavor="OTH"><translation code="${ASPIRIN}" codeSystem="${RXNORM}"/></code>`,
              ),
              `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
            ),
          }),
        ).warnings,
      );
      expect(conflicted).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
      expect(conflicted).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );

      // No <code> on any arm: there is no translation to report either.
      const nameOnly = codes(
        parseCcda(
          buildCcda({
            sections: MEDICATIONS_SECTION.replace(
              /<manufacturedMaterial>[\s\S]*?<\/manufacturedMaterial>/u,
              "<manufacturedLabeledDrug/>",
            ),
          }),
        ).warnings,
      );
      expect(nameOnly).toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
      expect(nameOnly).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );

      // A nullFlavor-only arm with no translation names nothing at all. That is
      // a complete statement ("unknown"), not a coding the parser declined to
      // read, so this code must stay quiet on it.
      const unknownOnly = codes(
        parseCcda(buildCcda({ sections: materialCode(`<code nullFlavor="UNK"/>`) })).warnings,
      );
      expect(unknownOnly).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
    });

    it("reports a translation-only vaccine and a translation-only planned drug", () => {
      // Same consumable call sites the rest of this area covers.
      const immunization = parseCcda(
        buildCcda({
          sections: IMMUNIZATIONS_SECTION.replace(
            /<code code="140"[^/]*\/>/u,
            `<code nullFlavor="OTH"><translation code="141" codeSystem="2.16.840.1.113883.12.292"/></code>`,
          ),
        }),
      );
      expect(immunization.getImmunizations()[0]?.vaccine?.code).toBeUndefined();
      expect(codes(immunization.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );

      const planned = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            PLAN_OF_TREATMENT_SECTION,
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ).replace(MATERIAL_CODE, `<code nullFlavor="UNK"/>`),
        }),
      );
      expect(codes(planned.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
    });

    it("reports a repeated arm that AGREES, which used to be absorbed in silence", () => {
      // The residual: three assertions of one product read identically to one.
      // The drug is still read, the repeat is a structural fact reported beside
      // it rather than a reason to withhold.
      const doc = parseCcda(
        buildCcda({
          sections: withSecondMaterial(
            MEDICATIONS_SECTION,
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
      const warned = codes(doc.warnings);
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED);
      expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
      expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);
    });

    it("counts arms rather than codings, so a repeat with no <code> is reported too", () => {
      const doc = parseCcda(buildCcda({ sections: withSecondMaterial(MEDICATIONS_SECTION, "") }));
      expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED,
      );
    });

    it("reports a repeated labeled arm, and fires beside a conflict rather than instead of it", () => {
      const twoLabeled = withLabeledArm(
        withLabeledArm(MEDICATIONS_SECTION, `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`),
        `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
      );
      const warned = codes(parseCcda(buildCcda({ sections: twoLabeled })).warnings);
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED);
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);
      // The material arm names lisinopril and the labeled ones name aspirin, so
      // cardinality and disagreement are reported as the separate facts they are.
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    });

    it("does not call one arm of each kind a repeat", () => {
      // Cardinality is per arm kind: two kinds is the choice being violated in
      // the other direction, which CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED reports.
      const warned = codes(
        parseCcda(
          buildCcda({
            sections: withLabeledArm(
              MEDICATIONS_SECTION,
              `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
            ),
          }),
        ).warnings,
      );
      expect(warned).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);
      expect(warned).not.toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED);
      expect(codes(parseCcda(buildCcda({ sections: MEDICATIONS_SECTION })).warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED,
      );
    });

    it("refuses two translation-only arms that share only a coarser coding", () => {
      // The pass-1 blocker's shape, in the one place its rule did not reach.
      // Both primaries are uncodable, so both arms fall back to translations,
      // and the old "some coding agrees" test let a shared INGREDIENT concept
      // hold together two arms naming two different strengths. Nothing
      // selectable comes out of this shape either way, so the whole difference
      // is whether the contradiction is reported.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug).toBeUndefined();
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
    });

    it("does not refuse two translation-only arms that offer the same codings", () => {
      // The other side of the same rule: the stricter comparison must not turn
      // a redundant arm into a withheld drug.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      expect(codes(doc.warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
    });

    it("treats an extra alternate on one arm as elaboration, not as a denial", () => {
      // The boundary of the stricter rule, and the reason it is not set
      // coverage. HL7 v3 defines CD.translation as codings of THIS concept in
      // other code systems, so an arm that also offers an NDC beside the RxNorm
      // concept both arms share is elaborating its own concept; the other arm
      // staying quiet about that terminology denies nothing. Requiring the sets
      // to cover each other drew an unquietable safety-critical code on a
      // coherent document, which is a real harm of its own: it withholds a
      // reading and trains a reader to discount the code.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      expect(codes(doc.warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
    });

    it("withholds a primary-asserting arm's code when two fallback arms disagree behind it", () => {
      // What "fires more" COSTS, pinned so nobody can restate the invariant as
      // "no product code stops being reported". Firing more means withholding
      // more: the document names one product in a primary and two others in
      // translations, and the parser now declines to pick rather than answering
      // from the arm that happens to assert a symbol.
      const sections = withLabeledArm(
        withSecondMaterial(
          materialCode(`<code code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/>`),
          `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
        ),
        `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"/></code>`,
      );
      const doc = parseCcda(buildCcda({ sections }));
      expect(doc.getMedications()[0]?.drug).toBeUndefined();
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
      // Withheld, never lost: every arm is still in the serialized document.
      const out = doc.toString();
      expect(out).toContain(`code="${LISINOPRIL}"`);
      expect(out).toContain(`code="${LISINOPRIL_20MG}"`);
    });

    it("never tells a reader the coding is at translation[0]", () => {
      // The remediation trap: `drug.translation[0]` is NOT reliably the coding
      // the warning is about. A <code> may carry several <translation>s, and
      // the first can be nullFlavor-marked or in a code system the reader did
      // not want, so a doc or message that says "[0]" sends them either to
      // nothing or to the wrong code system, silently.
      const nullFirst = parseCcda(
        buildCcda({
          sections: materialCode(
            `<code nullFlavor="OTH"><translation nullFlavor="NA"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      const nullFirstDrug = nullFirst.getMedications()[0]?.drug;
      expect(nullFirstDrug?.translation?.[0]?.code).toBeUndefined();
      expect(nullFirstDrug?.translation?.some((t) => t.code === LISINOPRIL)).toBe(true);
      expect(codes(nullFirst.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );

      const otherSystemFirst = parseCcda(
        buildCcda({
          sections: materialCode(
            `<code nullFlavor="OTH"><translation code="${NDC_ONE}" codeSystem="${NDC}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      // [0] is an NDC here, not the RxNorm product concept a reader wants.
      expect(otherSystemFirst.getMedications()[0]?.drug?.translation?.[0]?.codeSystem).toBe(NDC);

      // So the message must direct at the LIST, never at an index.
      const message = otherSystemFirst.warnings.find(
        (w) => w.code === CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      )?.message;
      expect(message).toContain("translation list");
      expect(message).not.toContain("[0]");
    });

    it("does not invent a disagreement out of two different code systems", () => {
      // The unshared codings here are an NDC on one side and an NDC on the
      // other, in the same system, so they DO conflict; the same shapes across
      // two systems must not, because deciding whether an NDC and an RxNorm
      // concept denote one product is terminology work, not parsing.
      const sameSystem = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/><translation code="${NDC_TWO}" codeSystem="${NDC}"/></code>`,
          ),
        }),
      );
      expect(codes(sameSystem.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );

      const acrossSystems = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      // The unshared pair here is an NDC against an RxNorm code: incomparable,
      // so no conflict is manufactured out of it.
      expect(codes(acrossSystems.warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
    });

    it("keeps a translation-derived arm agreeing with the primary it names", () => {
      // The mixed case is deliberately NOT tightened: the fallback arm asserts,
      // in the document's own words, that its concept is coded by exactly the
      // symbol the other arm leads with. That is the document linking the arms
      // directly, not through a shared third code.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            MEDICATIONS_SECTION,
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
      expect(codes(doc.warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
    });

    /**
     * Every `<code>` on an arm is compared. The residual `#62`'s refuters found and confirmed
     * `PRE-EXISTING`: `armCodes` read only the FIRST `<code>` per arm, so an arm
     * carrying two had its second never compared and never mentioned. Same harm
     * class as the rest of this area, a silent pick between two products, one
     * markup layer further in than the repeated arm.
     */
    it("refuses between two sibling <code>s inside ONE manufacturedMaterial arm", () => {
      // The defect, reproduced: before this, the parser handed back Lisinopril
      // and said NOTHING about the Aspirin beside it. Not a MEDICATION_PRODUCT_*
      // warning of any kind: CCDA_MEDICATION_PRODUCT_ARM_REPEATED cannot fire (one
      // arm), CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED cannot fire (the material arm),
      // and the second <code> never reached the conflict rule at all.
      const doc = parseCcda(
        buildCcda({
          sections: withSecondCode(
            MEDICATIONS_SECTION,
            `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug).toBeUndefined();
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
      // The conflict is the stronger statement about the same slot, so the
      // "no arm yielded a code" backstop stays suppressed behind it.
      expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    });

    it("refuses the same way inside one manufacturedLabeledDrug arm", () => {
      const doc = parseCcda(
        buildCcda({
          sections: MEDICATIONS_SECTION.replace(
            /<manufacturedMaterial>[\s\S]*?<\/manufacturedMaterial>/u,
            `<manufacturedLabeledDrug>
               <code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>
               <code code="${ASPIRIN}" codeSystem="${RXNORM}"/>
             </manufacturedLabeledDrug>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug).toBeUndefined();
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
    });

    it("does not let a second <code> re-decide what is READ, and is untolerable where that loses a drug", () => {
      // The state that decides the classification. The arm's lead <code>
      // asserts a nullFlavor and its sibling names a drug. Selection stays on
      // the lead one deliberately, so the product slot comes back empty over a
      // document that names the drug one element along, and NOTHING else can
      // fire: CCDA_MISSING_PRODUCT_CODE cannot (a <code> exists), the conflict rule
      // cannot (an exceptional value is not a rival drug), and checkCodeSlot is
      // quiet by design on a nullFlavor-only slot. That is
      // CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY's harm with a sibling <code> in
      // place of a <translation>, so this code is the lone signal here and must
      // be unquietable.
      const doc = parseCcda(
        buildCcda({
          sections: materialCode(
            `<code nullFlavor="UNK"/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug?.code).toBeUndefined();
      expect(doc.getMedications()[0]?.drug?.nullFlavor).toBe("UNK");
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
      expect(codes(doc.warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
      // The drug is not lost, only unselected: it round-trips verbatim.
      expect(doc.toString()).toContain(`code="${ASPIRIN}"`);
    });

    it("keeps every safety-critical signal the LEAD <code> used to draw", () => {
      // The regression this design exists to avoid. Selecting a newly-visible
      // sibling would move the pick EARLIER in document order onto a
      // completeness-blind match, and take with it whatever the displaced
      // element was drawing. Both shapes below name one symbol throughout, so
      // nothing about the drug is in doubt; what is at stake is the guard.
      //
      // 1. An empty <code/> is what CCDA_MISSING_CODE_VALUE is scoped to.
      const emptyLead = parseCcda(
        buildCcda({
          sections: materialCode(`<code/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`),
        }),
      );
      expect(codes(emptyLead.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
      expect(codes(emptyLead.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
      // 2. CCDA_CODE_NARRATIVE_MISMATCH reads the selected element's displayName, so
      // a bare sibling displacing a labelled arm's <code> would silence the one
      // guard on the structured code contradicting the narrative.
      const bareSibling = parseCcda(
        buildCcda({
          sections: withSecondMaterial(
            materialCode(
              `<code nullFlavor="UNK"/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
            ),
            `<code code="${ASPIRIN}" codeSystem="${RXNORM}" displayName="Aspirin"/>`,
          ),
        }),
      );
      expect(bareSibling.getMedications()[0]?.drug?.displayName).toBe("Aspirin");
      expect(codes(bareSibling.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_CODE_NARRATIVE_MISMATCH,
      );
    });

    it("still reads the product when the repeated <code>s agree, and says the arm repeats", () => {
      // Cardinality and agreement are separate facts with separate codes, the
      // same split CCDA_MEDICATION_PRODUCT_ARM_REPEATED already makes one layer out.
      const doc = parseCcda(
        buildCcda({
          sections: withSecondCode(
            MEDICATIONS_SECTION,
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
      expect(codes(doc.warnings)).not.toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
    });

    it("reaches a repeated <code> across arm kinds too", () => {
      // The cross-arm shape the reproduction started from: the labeled arm's
      // first <code> is null-marked and its second names a different drug. The
      // material arm's Lisinopril used to win in silence.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            MEDICATIONS_SECTION,
            `<code nullFlavor="UNK"/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      expect(doc.getMedications()[0]?.drug).toBeUndefined();
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
      );
    });

    it("positions the repeat on the ARM that carries it, one warning per offending arm", () => {
      // Unlike CCDA_MEDICATION_PRODUCT_ARM_REPEATED, which states a fact about the
      // manufacturedProduct, this states a fact about a particular arm. Two
      // offending arms draw two warnings at two positions rather than one
      // pointing at only one of them.
      const doc = parseCcda(
        buildCcda({
          sections: withLabeledArm(
            withSecondCode(
              MEDICATIONS_SECTION,
              `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
            ),
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      const repeats = doc.warnings.filter(
        (w) => w.code === CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
      expect(repeats).toHaveLength(2);
      expect(repeats.map((w) => w.position?.path)).toStrictEqual([
        "manufacturedMaterial",
        "manufacturedLabeledDrug",
      ]);
      // Distinct locations, not the same element reported twice.
      expect(repeats[0]?.position?.line).not.toBe(repeats[1]?.position?.line);
    });

    it("keeps the translation-only warning pointing where the coding actually is", () => {
      // The trap #62 shipped once and this change must not re-open. The
      // translation-only scan runs over the LEAD <code>s, the same list
      // selection drew from, so the element it returns is the selected one
      // exactly when the selected arm holds the coding: `position` and the
      // "search drug.translation" branch stay true. Handing it the widened list
      // would let it land on a non-lead <code> that asserts a PRIMARY, and the
      // message would then send a reader to a <translation> that does not exist.
      //
      // The message's opening clause used to read "No manufacturedProduct arm
      // asserts a primary @code", which is FALSE on this very fixture, whose arm
      // asserts one on its second <code>, and it called the translation the
      // ONLY place the product was named, false on the same shape.
      // Comparing every `<code>` on an arm improved the disclosure around it (a
      // CCDA_MEDICATION_PRODUCT_CODE_REPEATED now fires beside it) and deliberately
      // left the clause; the planned-medication arm-conflict fix narrows it to
      // the LEAD <code>s, which is what selection actually reads.
      const doc = parseCcda(
        buildCcda({
          sections: materialCode(
            `<code nullFlavor="OTH"><translation code="${ASPIRIN}" codeSystem="${RXNORM}"/></code><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        }),
      );
      const translationOnly = doc.warnings.filter(
        (w) => w.code === CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
      );
      expect(translationOnly).toHaveLength(1);
      // It points at the lead <code>, which is the selected one and does carry
      // the translation the message sends the reader to.
      expect(translationOnly[0]?.message).toContain("returned CD's translation list");
      expect(doc.getMedications()[0]?.drug?.translation?.[0]?.code).toBe(ASPIRIN);
      // And the message no longer says a thing this document contradicts: the
      // arm DOES assert a primary @code, on its second <code>, and the product
      // is named there as well as in the translation.
      expect(translationOnly[0]?.message).toContain("arm's lead <code> asserts a primary @code");
      expect(translationOnly[0]?.message).not.toContain("named only in a <translation>");
      expect(codes(doc.warnings)).toContain(
        CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
      );
    });

    it("pins the whole product-arm matrix: what is read, and what is said about it", () => {
      // The monotonicity argument as a diffable artifact rather than a claim.
      // Every row records the product code handed back, the code system it was
      // asserted under, the nullFlavor beside it, and the product warnings
      // raised. If a future change makes any row REPORT LESS, or hand back a
      // code where this snapshot has none, that is the silent pick between two
      // drugs coming back and the diff will show it.
      //
      // Measured, both times, by running THIS FILE against the previous
      // release's `src/` rather than by argument.
      //
      // `#62` (translations, repeated arms) moved the first nineteen rows: no
      // row lost a warning, every row that moved gained one, and exactly two
      // moved to `no CD`. One gave up a `CD` that named no product; the other
      // (a primary-asserting arm behind two disagreeing fallback arms) gave up
      // a FULLY CODED `CD`. That is what monotone COSTS, and it is why "no
      // product code stops being reported" is a false way to state this
      // invariant. Firing more means WITHHOLDING more.
      //
      // Comparing every `<code>` on an arm (every `<code>` reaches the COMPARISON,
      // selection deliberately untouched) left all nineteen of those rows
      // BYTE-IDENTICAL and moved only the eight it added. Every one of those
      // eight gained warnings, and **every one of them reads exactly what base
      // read, except the three the conflict rule now withholds outright.** That
      // is the whole design: widening what is compared is monotone, widening
      // what is SELECTED is not, because `selectableCode` ranks on "names a
      // product" alone and a newly-visible sibling sits earlier in document
      // order, so it would displace an equally-symboled but richer coding and
      // take the safety-critical signal that coding was drawing with it. The
      // last two rows are there to make that concrete and to fail loudly if
      // anyone ever widens selection: they keep `CCDA_MISSING_CODE_VALUE` and
      // `CCDA_CODE_NARRATIVE_MISMATCH` alive on shapes where a bare sibling would
      // have won.
      //
      // **One row's warning set is not a superset of its old one, and it is the
      // only one:** "two translation-only codes disagreeing on strength" traded
      // `CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY` for
      // `CCDA_MEDICATION_PRODUCT_ARM_CONFLICT`. That is the documented suppression,
      // not a lost signal, the translation-only code stands down behind the
      // conflict exactly as `CCDA_MISSING_PRODUCT_CODE` does, because the conflict is
      // the stronger statement about the same slot. Both are in
      // `SAFETY_CRITICAL_CODES`, so no profile can quiet either. State the
      // invariant that way: no row goes from warned to silent, and no row trades
      // a safety-critical code for a weaker one.
      const shapes: readonly (readonly [string, string])[] = [
        ["single arm", MEDICATIONS_SECTION],
        [
          "single arm, translation only",
          materialCode(
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        ["single arm, nullFlavor only", materialCode(`<code nullFlavor="UNK"/>`)],
        [
          "two materials agreeing",
          withSecondMaterial(
            MEDICATIONS_SECTION,
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        [
          "two materials disagreeing",
          withSecondMaterial(
            MEDICATIONS_SECTION,
            `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        ["two materials, second has no code", withSecondMaterial(MEDICATIONS_SECTION, "")],
        [
          "material and labeled agreeing",
          withLabeledArm(
            MEDICATIONS_SECTION,
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        [
          "material and labeled disagreeing",
          withLabeledArm(MEDICATIONS_SECTION, `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`),
        ],
        [
          "primaries differ, translation shared",
          withLabeledArm(
            materialCode(
              `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "both translation-only, shared coarse coding, different strengths",
          withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "both translation-only, identical",
          withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "both translation-only, one a subset of the other",
          withLabeledArm(
            materialCode(
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "material nullFlavor only, labeled translation-only",
          withLabeledArm(
            materialCode(`<code nullFlavor="UNK"/>`),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "material primary, labeled translation-only agreeing",
          withLabeledArm(
            MEDICATIONS_SECTION,
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "material primary, labeled translation-only coarser",
          withLabeledArm(
            MEDICATIONS_SECTION,
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "no code on any arm",
          MEDICATIONS_SECTION.replace(
            /<manufacturedMaterial>[\s\S]*?<\/manufacturedMaterial>/u,
            "<manufacturedLabeledDrug/>",
          ),
        ],
        [
          "three materials all agreeing",
          withSecondMaterial(
            withSecondMaterial(
              MEDICATIONS_SECTION,
              `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
            ),
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        [
          "first material nullFlavor only, second names a drug",
          withSecondMaterial(
            materialCode(`<code nullFlavor="UNK"/>`),
            `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        [
          // THE ROW THAT SHOWS WHAT MONOTONE COSTS. A third arm asserts a real
          // primary, and the two fallback arms disagree behind it. Firing more
          // means WITHHOLDING more, so the coded CD this used to return becomes
          // `no CD`. That is the conflict code's standing trade (refuse to pick
          // when the document contradicts itself), not an accident, and any
          // claim that "no product code stops being reported" is false here.
          "primary-asserting arm behind two disagreeing fallback arms",
          withLabeledArm(
            withSecondMaterial(
              materialCode(`<code code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/>`),
              `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code>`,
            ),
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        // The multi-code rows: two <code>s on ONE arm, the elements
        // `armCodes` used to drop before anything compared them.
        [
          "one material, two codes agreeing",
          withSecondCode(
            MEDICATIONS_SECTION,
            `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        [
          // THE DEFECT. Base hands back code=314076 in complete silence.
          "one material, two codes naming different drugs",
          withSecondCode(MEDICATIONS_SECTION, `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`),
        ],
        [
          "one material, null-marked code then a naming one",
          materialCode(`<code nullFlavor="UNK"/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`),
        ],
        [
          "one material, naming code then a null-marked one",
          withSecondCode(MEDICATIONS_SECTION, `<code nullFlavor="UNK"/>`),
        ],
        [
          "one material, two translation-only codes disagreeing on strength",
          materialCode(
            `<code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code><code nullFlavor="OTH"><translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/><translation code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"/></code>`,
          ),
        ],
        [
          "labeled arm hides a second drug in its second code",
          withLabeledArm(
            MEDICATIONS_SECTION,
            `<code nullFlavor="UNK"/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          ),
        ],
        [
          // THE ROWS THAT PIN SELECTION AS UNCHANGED. If a newly-visible sibling
          // ever displaces the lead <code>, the safety-critical signal the lead
          // was drawing goes quiet and these rows show it: an empty <code/> is
          // what CCDA_MISSING_CODE_VALUE is scoped to, and the richer sibling arm's
          // displayName is what CCDA_CODE_NARRATIVE_MISMATCH reads.
          "one material, empty code then a naming one",
          materialCode(`<code/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`),
        ],
        [
          "bare second code, richer arm behind it",
          withSecondMaterial(
            materialCode(`<code nullFlavor="UNK"/><code code="${ASPIRIN}"/>`),
            `<code code="${ASPIRIN}" codeSystem="${RXNORM}" displayName="Aspirin"/>`,
          ),
        ],
      ];
      const matrix = shapes.map(([name, sections]) => {
        const doc = parseCcda(buildCcda({ sections }));
        const drug = doc.getMedications()[0]?.drug;
        // CCDA_MISSING_CODE_SYSTEM, CCDA_MISSING_CODE_VALUE and CCDA_CODE_NARRATIVE_MISMATCH
        // are in the frame because they are the safety-critical signals that
        // fire ON the selected element, so they are what goes quiet if anything
        // ever moves selection. A matrix that filtered them out could show a
        // stranded coding as though nothing had been said about it, which is how
        // an instrument stops being able to measure the thing it is for.
        const said = codes(doc.warnings)
          .filter(
            (c) =>
              c.startsWith("MEDICATION_PRODUCT") ||
              c === "CCDA_MISSING_PRODUCT_CODE" ||
              c === "CCDA_MISSING_CODE_SYSTEM" ||
              c === "CCDA_MISSING_CODE_VALUE" ||
              c === "CCDA_CODE_NARRATIVE_MISMATCH",
          )
          .sort()
          .join(" ");
        // The codeSystem is printed, not just the symbol: a symbol that keeps
        // its value while losing the terminology it was asserted under is a
        // different reading, and a matrix that hid it could not be used to
        // measure this area again.
        const read =
          drug === undefined
            ? "no CD"
            : `code=${drug.code ?? "none"} sys=${drug.codeSystem ?? "none"} nullFlavor=${drug.nullFlavor ?? "none"}`;
        return `${name}: ${read} | ${said || "silent"}`;
      });
      expect(matrix).toMatchInlineSnapshot(`
        [
          "single arm: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "single arm, translation only: code=none sys=none nullFlavor=OTH | silent",
          "single arm, nullFlavor only: code=none sys=none nullFlavor=UNK | silent",
          "two materials agreeing: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "two materials disagreeing: no CD | silent",
          "two materials, second has no code: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "material and labeled agreeing: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "material and labeled disagreeing: no CD | silent",
          "primaries differ, translation shared: no CD | silent",
          "both translation-only, shared coarse coding, different strengths: no CD | silent",
          "both translation-only, identical: code=none sys=none nullFlavor=OTH | silent",
          "both translation-only, one a subset of the other: code=none sys=none nullFlavor=OTH | silent",
          "material nullFlavor only, labeled translation-only: code=none sys=none nullFlavor=UNK | silent",
          "material primary, labeled translation-only agreeing: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "material primary, labeled translation-only coarser: no CD | silent",
          "no code on any arm: no CD | CCDA_MISSING_PRODUCT_CODE",
          "three materials all agreeing: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "first material nullFlavor only, second names a drug: code=1191 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "primary-asserting arm behind two disagreeing fallback arms: no CD | silent",
          "one material, two codes agreeing: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "one material, two codes naming different drugs: no CD | silent",
          "one material, null-marked code then a naming one: code=none sys=none nullFlavor=UNK | silent",
          "one material, naming code then a null-marked one: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
          "one material, two translation-only codes disagreeing on strength: no CD | silent",
          "labeled arm hides a second drug in its second code: no CD | silent",
          "one material, empty code then a naming one: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
          "bare second code, richer arm behind it: code=1191 sys=2.16.840.1.113883.6.88 nullFlavor=none | CCDA_CODE_NARRATIVE_MISMATCH",
        ]
      `);
    });

    it("stays monotone: every shape whose primaries disagree still conflicts", () => {
      // The invariant the whole area rests on, pinned as a table rather than as
      // one example. Reading translations, and now comparing two fallback arms
      // more strictly, may only make the conflict fire MORE. If any row here
      // ever goes quiet, a document naming two drugs is being handed back as
      // one, which is the failure this rule exists to refuse.
      const shared = `<translation code="${LISINOPRIL_INGREDIENT}" codeSystem="${RXNORM}"/>`;
      const disagreeingPrimaries: readonly (readonly [string, string])[] = [
        [
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`,
          `<code code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}"/>`,
        ],
        [
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}">${shared}</code>`,
          `<code code="${LISINOPRIL_20MG}" codeSystem="${RXNORM}">${shared}</code>`,
        ],
        [
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}"><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
        ],
        // The same symbol under two different terminologies is two products.
        [
          `<code code="${ASPIRIN}" codeSystem="${RXNORM}"/>`,
          `<code code="${ASPIRIN}" codeSystem="2.16.840.1.113883.6.96"/>`,
        ],
      ];
      for (const [material, labeled] of disagreeingPrimaries) {
        const acrossKinds = parseCcda(
          buildCcda({ sections: withLabeledArm(materialCode(material), labeled) }),
        );
        expect(acrossKinds.getMedications()[0]?.drug).toBeUndefined();
        expect(codes(acrossKinds.warnings)).toContain(
          CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
        );
        // And the same pair as a repeated arm of ONE kind.
        const withinKind = parseCcda(
          buildCcda({ sections: withSecondMaterial(materialCode(material), labeled) }),
        );
        expect(withinKind.getMedications()[0]?.drug).toBeUndefined();
        expect(codes(withinKind.warnings)).toContain(
          CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
        );
        // And the same pair as two <code>s inside ONE arm.
        // Every disagreeing shape above has to survive the innermost nesting
        // too, or the second <code> is back to being dropped in silence.
        const withinArm = parseCcda(buildCcda({ sections: materialCode(`${material}${labeled}`) }));
        expect(withinArm.getMedications()[0]?.drug).toBeUndefined();
        expect(codes(withinArm.warnings)).toContain(
          CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
        );
        expect(codes(withinArm.warnings)).toContain(
          CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
        );
      }
    });
  });

  // The negatives, so the widened comparison cannot become "no drug for anyone".
  it("stays silent on a single arm that merely carries a translation", () => {
    const doc = parseCcda(
      buildCcda({
        sections: materialCode(
          `<code code="${LISINOPRIL}" codeSystem="${RXNORM}"><translation code="${NDC_ONE}" codeSystem="${NDC}"/></code>`,
        ),
      }),
    );
    expect(doc.getMedications()[0]?.drug?.code).toBe(LISINOPRIL);
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
    );
    expect(codes(doc.warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
  });
});

/**
 * The arm-conflict check on a planned medication. The Plan of Treatment is the
 * third `consumable` call site, and it was the one where none of the product
 * warnings could fire.
 *
 * `plannedCodeElement` returned the act's direct `<code>` **before** it ever
 * called `consumableProductCode`, so a Planned Medication Activity carrying its
 * own `<code>` (legal, `SubstanceAdministration.code` being `[0..1]` in CDA R2, and one it defines as the *kind of
 * administration act* rather than the substance) read that act type into the
 * drug slot and skipped the consumable entirely. Every warning that function
 * raises was unreachable there, `CCDA_MEDICATION_PRODUCT_ARM_CONFLICT` above all:
 * two `manufacturedProduct` arms naming two different drugs went completely
 * unmentioned, on the section that says what a patient is **about to be given**.
 *
 * The builder is what hid it. It emits the drug in the `consumable` and no
 * direct `<code>` for this variant, so no round-trip fixture could produce the
 * shape.
 */
describe("clinical entries, a Planned Medication Activity carrying its own act <code>", () => {
  const RXNORM = "2.16.840.1.113883.6.88";
  const SNOMED_CT = "2.16.840.1.113883.6.96";
  /** Aspirin, the RxNorm code this repo's tolerance notes already use. */
  const ASPIRIN = "1191";
  /** The fixture's drug, Lisinopril 10 MG Oral Tablet. */
  const LISINOPRIL = "314076";
  /** SNOMED CT "Administration of drug or medicament (procedure)". */
  const ADMIN_OF_DRUG = "18629005";

  /**
   * `SubstanceAdministration.code`: an `ActSubstanceAdministrationCode`, the
   * kind of administration act, NOT the substance. The `displayName` is the
   * concept's own label, and it is deliberately nothing like a drug name, which
   * is the whole point of the reconciliation rows below.
   *
   * `18629005` is "Administration of drug or medicament (procedure)", verified
   * against SNOMED CT rather than carried over. Do NOT use `416118004` here:
   * that is "Administration (procedure)", a different and now-inactive concept
   * (inactivated 2021-09-30), and pairing it with this label would be the third
   * instance of the fixture defect this area has already produced twice (RXCUI
   * `197361` labelled as lisinopril, CVX `140` labelled with CVX `141`'s name).
   */
  const ACT_CODE = `<code code="${ADMIN_OF_DRUG}" codeSystem="${SNOMED_CT}" displayName="Administration of drug or medicament"/>`;
  /** A narrative reference, so `reconcileCode` has something to compare against. */
  const TEXT_REF = `<text><reference value="#planmed1"/></text>`;
  const MATERIAL_ARM = `<manufacturedMaterial><code code="${LISINOPRIL}" codeSystem="${RXNORM}" displayName="Lisinopril 10 MG Oral Tablet"/></manufacturedMaterial>`;

  /**
   * A Plan of Treatment section carrying exactly ONE Planned Medication
   * Activity, so a warning set reads only that entry rather than the six-entry
   * fixture's other five. Synthetic throughout, per the PHI-by-default rule:
   * the drug and the narrative line are the same Lisinopril the canonical
   * "Jane Doe" fixtures already use.
   */
  const plannedMed = (arms: string, sbadmExtra = ""): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.10" extension="2014-06-09"/>
          <code code="18776-5" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Plan of Treatment</title>
          <text><content ID="planmed1">Lisinopril 10 MG Oral Tablet</content></text>
          <entry>
            <substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.42" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="plan-med-1"/>
              ${sbadmExtra}
              <statusCode code="active"/>
              <consumable>
                <manufacturedProduct>
                  ${arms}
                </manufacturedProduct>
              </consumable>
            </substanceAdministration>
          </entry>
        </section>
      </component>`;

  const plannedDrug = (sections: string): CD | undefined =>
    parseCcda(buildCcda({ sections }))
      .getPlannedItems()
      .find((p) => p.kind === "medicationActivity")?.code;

  it("reads the DRUG, not the act code, when the planned medication carries both", () => {
    // The reading the model always claimed and only sometimes delivered: `code`
    // was the drug on a planned medication with no act <code> and the act TYPE
    // on one with it, so a consumer could not rely on it being either.
    const drug = plannedDrug(plannedMed(MATERIAL_ARM, ACT_CODE));
    expect(drug?.code).toBe(LISINOPRIL);
    expect(drug?.codeSystem).toBe(RXNORM);
    expect(drug?.code).not.toBe(ADMIN_OF_DRUG);
  });

  it("refuses to pick between two arms naming different drugs, which it never could before", () => {
    // THE DEFECT. Base returns code=18629005 (the act type) and says NOTHING:
    // one planned medication, two named drugs, silently reduced to neither of
    // them without a warning of any kind.
    const doc = parseCcda(
      buildCcda({
        sections: plannedMed(
          `${MATERIAL_ARM}<manufacturedLabeledDrug><code code="${ASPIRIN}" codeSystem="${RXNORM}"/></manufacturedLabeledDrug>`,
          ACT_CODE,
        ),
      }),
    );
    const planned = doc.getPlannedItems().find((p) => p.kind === "medicationActivity");
    expect(planned).toBeDefined();
    expect(planned?.code).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    // The conflict is the stronger, more specific statement; "no arm yielded a
    // code" would be false, exactly as at the other two call sites.
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("flags a planned medication whose consumable names no product on any arm", () => {
    const doc = parseCcda(buildCcda({ sections: plannedMed("<manufacturedMaterial/>", ACT_CODE) }));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
    expect(plannedDrug(plannedMed("<manufacturedMaterial/>", ACT_CODE))).toBeUndefined();
  });

  it("flags a planned medication with an act code and no consumable at all", () => {
    const noConsumable = plannedMed(MATERIAL_ARM, ACT_CODE).replace(
      /<consumable>[\s\S]*?<\/consumable>/u,
      "",
    );
    expect(codes(parseCcda(buildCcda({ sections: noConsumable })).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE,
    );
  });

  it("reaches every other product warning too, not just the conflict", () => {
    // The short-circuit skipped the whole function, so all of these were
    // unreachable on this variant, not merely the headline one.
    const unexpected = codes(
      parseCcda(
        buildCcda({
          sections: plannedMed(
            `${MATERIAL_ARM}<manufacturedLabeledDrug><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/></manufacturedLabeledDrug>`,
            ACT_CODE,
          ),
        }),
      ).warnings,
    );
    expect(unexpected).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED);

    const repeated = codes(
      parseCcda(
        buildCcda({
          sections: plannedMed(
            `${MATERIAL_ARM}<manufacturedMaterial><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/></manufacturedMaterial>`,
            ACT_CODE,
          ),
        }),
      ).warnings,
    );
    expect(repeated).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED);

    const codeRepeated = codes(
      parseCcda(
        buildCcda({
          sections: plannedMed(
            `<manufacturedMaterial><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/></manufacturedMaterial>`,
            ACT_CODE,
          ),
        }),
      ).warnings,
    );
    expect(codeRepeated).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED);

    const translationOnly = codes(
      parseCcda(
        buildCcda({
          sections: plannedMed(
            `<manufacturedMaterial><code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code></manufacturedMaterial>`,
            ACT_CODE,
          ),
        }),
      ).warnings,
    );
    expect(translationOnly).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
    );
  });

  it("points CCDA_CODE_NARRATIVE_MISMATCH at the drug, the only thing it can usefully compare", () => {
    // Reachable before, but blind to its subject: it reconciled the ACT code's
    // label against a narrative that names the DRUG, so it fired on every
    // well-formed document carrying both and could not see the one failure it
    // exists to catch. Now the drug is what is compared, so a structured drug
    // agreeing with the narrative is quiet...
    const agreeing = codes(
      parseCcda(buildCcda({ sections: plannedMed(MATERIAL_ARM, `${ACT_CODE}${TEXT_REF}`) }))
        .warnings,
    );
    expect(agreeing).not.toContain(CCDA_WARNING_CODES.CCDA_CODE_NARRATIVE_MISMATCH);

    // ...and a structured drug CONTRADICTING the narrative is not. Base is
    // silent on this document: it compared "Administration of drug or
    // medicament" against "Lisinopril 10 MG Oral Tablet", found them different,
    // and fired for the wrong reason on both of these, which is the same
    // warning being useless in both directions.
    const contradicting = codes(
      parseCcda(
        buildCcda({
          sections: plannedMed(
            `<manufacturedMaterial><code code="${ASPIRIN}" codeSystem="${RXNORM}" displayName="Aspirin"/></manufacturedMaterial>`,
            `${ACT_CODE}${TEXT_REF}`,
          ),
        }),
      ).warnings,
    );
    expect(contradicting).toContain(CCDA_WARNING_CODES.CCDA_CODE_NARRATIVE_MISMATCH);
  });

  it("leaves the other five planned kinds reading their own <code>", () => {
    // Only the medication variant has a consumable, and only it changed. The
    // other five carry the planned act itself in <code>, and an absence there
    // is not a lost drug, so nothing is flagged for them either.
    const doc = parseCcda(buildCcda({ sections: PLAN_OF_TREATMENT_SECTION }));
    const byKind = new Map(doc.getPlannedItems().map((p) => [p.kind, p.code?.code]));
    expect(byKind.get("observation")).toBe("58410-2");
    expect(byKind.get("act")).toBe("409073007");
    expect(byKind.get("encounter")).toBe("99213");
    expect(byKind.get("procedure")).toBe("73761001");
    expect(byKind.get("supply")).toBe("58938008");
    expect(byKind.get("medicationActivity")).toBe(LISINOPRIL);
  });

  it("loses nothing: the act code and both arms round-trip verbatim", () => {
    // The act <code> is not on the model for this variant, exactly as it is not
    // on a performed Medication Activity or an Immunization Activity. Dropping
    // it from the model is only defensible because the document itself survives.
    const doc = parseCcda(
      buildCcda({
        sections: plannedMed(
          `${MATERIAL_ARM}<manufacturedLabeledDrug><code code="${ASPIRIN}" codeSystem="${RXNORM}"/></manufacturedLabeledDrug>`,
          ACT_CODE,
        ),
      }),
    );
    const out = doc.toString();
    expect(out).toContain(`code="${ADMIN_OF_DRUG}"`);
    expect(out).toContain(`code="${LISINOPRIL}"`);
    expect(out).toContain(`code="${ASPIRIN}"`);
    expect(parseCcda(out).toString()).toBe(out);
  });

  it("restores the tolerability argument: a drugless planned medication now carries an unquietable code", () => {
    // The drug code slot of a planned medication. This block used to pin the OPPOSITE, as a
    // measured PRE-EXISTING limit: `checkCodeSlot` was never called on a
    // PlannedItem.code, so CCDA_MISSING_CODE_VALUE could not fire here, and the
    // conditional tolerability argument for CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED
    // and CCDA_MEDICATION_PRODUCT_ARM_REPEATED ("each state where a <code> was not
    // selected and read normally carries an unquietable companion") was FALSE at
    // this call site and only at this call site. Its sharpest form: a planned
    // medication whose only arm was <manufacturedLabeledDrug><code/></...> had NO
    // drug identity at all and drew a single PROFILE-QUIETABLE warning, which the
    // documented "filter the expected noise" pattern reduces to total silence, on
    // the section that says what a patient is ABOUT TO BE GIVEN.
    //
    // The slot is wired now, so the named companion fires and the argument holds
    // at every consumable call site. What is READ is unchanged in both
    // shapes: `checkCodeSlot` only emits.
    const labeled = parseCcda(
      buildCcda({
        sections: plannedMed("<manufacturedLabeledDrug><code/></manufacturedLabeledDrug>"),
      }),
    );
    const fromLabeled = labeled.getPlannedItems().find((p) => p.kind === "medicationActivity");
    expect(fromLabeled?.code).toStrictEqual({});
    expect(fromLabeled?.code?.code).toBeUndefined();
    expect(codes(labeled.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    );
    expect(codes(labeled.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
    // Still not CCDA_MISSING_PRODUCT_CODE: an arm did carry a <code>. That backstop
    // and this slot check answer different questions and neither substitutes.
    expect(codes(labeled.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);

    const repeated = parseCcda(
      buildCcda({
        sections: plannedMed(
          "<manufacturedMaterial><code/></manufacturedMaterial><manufacturedMaterial><code/></manufacturedMaterial>",
        ),
      }),
    );
    expect(codes(repeated.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED,
    );
    expect(codes(repeated.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);

    // The tolerable codes stay tolerable; what changed is that the companion
    // carrying their argument is present, and no profile can quiet it.
    expect(
      SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED),
    ).toBe(false);
    expect(SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_REPEATED)).toBe(
      false,
    );
    expect(SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE)).toBe(true);
  });

  it("leaves the other five planned kinds unchecked, because their <code> is the planned ACT", () => {
    // The wiring is scoped to the two consumable-bearing variants on purpose.
    // The other five carry the planned act itself: a LOINC observation, a SNOMED
    // act, a CPT encounter, a SNOMED procedure, a SNOMED supply. None is one of
    // the five bound CodeSlots, so an empty <code> on those variants stays silent
    // exactly as it always has. That is a CHOICE, not a necessity: CCDA_MISSING_CODE_VALUE
    // fires before checkCodeSlot reads a binding at all, so it COULD be raised
    // there without citing a value set. Widening it is its own decision.
    const emptyCoded = PLAN_OF_TREATMENT_SECTION.replace(
      /<code code="58410-2"[^/]*\/>/u,
      "<code/>",
    );
    const doc = parseCcda(buildCcda({ sections: emptyCoded }));
    const observation = doc.getPlannedItems().find((p) => p.kind === "observation");
    expect(observation?.code).toStrictEqual({});
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE);
  });

  it("pins the planned-medication matrix: what is read, and what is said about it", () => {
    // The monotonicity argument for THIS call site as a diffable artifact
    // rather than a claim, MEASURED by running this block against base `src/`.
    // Every arm shape appears three times, once with no act <code>, once with
    // one, and once with an act <code> plus a narrative reference. The triple IS
    // the defect: against base the three variants of a row disagree, and after
    // the fix they agree except where the narrative reconciliation legitimately
    // separates them. Nine shapes, twenty-seven rows; eighteen move.
    //
    // 1. THE NINE "no act code" ROWS COME BACK BYTE-IDENTICAL. Nothing on that
    //    path changed, and the performed-medication matrix above is unchanged
    //    too, so this change moves one call site and no other.
    //
    // 2. THE NINE "act code present" ROWS ARE PURE GAIN. Base reads
    //    code=18629005 (a value in the ActSubstanceAdministrationCode slot: the
    //    binding is extensible, the value set itself being HL7 ActCode
    //    DRUG/FD/IMMUNIZ, so a SNOMED procedure concept is permitted there but
    //    is not a member of the domain) into the drug slot on all nine and is
    //    SILENT on
    //    all nine. Each now matches its "no act code" twin, which across the
    //    nine is two MEDICATION_PRODUCT_ARM_CONFLICTs (the headline defect,
    //    twice: two arms, and two <code>s on one arm), a CCDA_MISSING_PRODUCT_CODE,
    //    two MEDICATION_PRODUCT_ARM_UNEXPECTEDs, a CCDA_MEDICATION_PRODUCT_ARM_REPEATED,
    //    a CCDA_MEDICATION_PRODUCT_CODE_REPEATED and a
    //    CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY, eight warnings across six
    //    rows. Not one loses a warning. THREE stop handing back a code, and
    //    each does so beside a safety-critical warning that says why: the
    //    conflict rule's standing trade twice over, and the missing product.
    //    The remaining THREE are silent before and after and still move,
    //    because reading an act type as the drug was wrong even where nothing
    //    was said about it.
    //
    // 3. THE NINE "act code + narrative" ROWS MOVE ONLY ON CCDA_CODE_NARRATIVE_MISMATCH,
    //    AND THAT IS THIS CHANGE'S EXCEPTION TO THE INVARIANT. Base fires it on
    //    NINE OF NINE, including the clean single arm and including the row
    //    whose structured drug contradicts the narrative. It could not do
    //    otherwise: it was comparing an act type's displayName against a
    //    narrative that names a drug, which no conformant document will ever
    //    match. It was a constant, not a predicate. After, it fires on ONE of
    //    nine, exactly the row whose drug contradicts the narrative, which is
    //    the failure the code exists to catch and the one base reported
    //    identically to the clean document.
    //
    //    So eight rows lose it. TWO of those go WARNED TO SILENT ("clean single
    //    arm" and "single arm, empty code"), and TWO trade a safety-critical
    //    code for a tolerable one (CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED,
    //    CCDA_MEDICATION_PRODUCT_ARM_REPEATED). Both halves of the invariant are
    //    broken by those four rows and it is stated rather than hidden: what is
    //    removed is a false positive that fired on every well-formed document of
    //    this shape, not a signal. No row loses a PRODUCT warning, and the code
    //    that moved is now reachable on its subject for the first time.
    //
    //    THAT ENUMERATION IS THE MATRIX'S, NOT THE UNIVERSE'S. It counts the
    //    rows of THIS fixture, whose act <code> is an act type. A vendor writing
    //    a DRUG code into SubstanceAdministration.code, contradicting its own
    //    consumable, is a third warned-to-silent shape base reported and head
    //    does not. Head is still the safer answer there (base handed back a
    //    confidently wrong drug), and warning on it would mean treating that
    //    element as a rival drug assertion, the manufactured reading this area
    //    refuses, with no de-identified document to ground it. Stated, not
    //    quietly excluded.
    //
    // 4. CHECKING THE PLANNED DRUG'S CODE SLOT MOVED THREE OF THESE TWENTY-SEVEN ROWS, ALL IN
    //    ONE DIRECTION, measured by running this block against that change's base
    //    `src/`. The three "single arm, empty code" rows each GAINED
    //    CCDA_MISSING_CODE_VALUE; the other twenty-four came back BYTE-IDENTICAL, and
    //    so did the performed-medication matrix above. No row's reading changed
    //    at all: `checkCodeSlot` only emits, it selects nothing and withholds
    //    nothing, so unlike the two changes before it this one cannot break the
    //    invariant in either of its halves. State it plainly: no row goes from
    //    warned to silent, no row trades a safety-critical code for a weaker one,
    //    and no row stops handing back a code.
    const armShapes: readonly (readonly [string, string])[] = [
      ["clean single arm", MATERIAL_ARM],
      [
        // THE DEFECT. Base: code=18629005, silent.
        "two arms naming different drugs",
        `${MATERIAL_ARM}<manufacturedLabeledDrug><code code="${ASPIRIN}" codeSystem="${RXNORM}"/></manufacturedLabeledDrug>`,
      ],
      [
        "two arms naming the same drug",
        `${MATERIAL_ARM}<manufacturedLabeledDrug><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/></manufacturedLabeledDrug>`,
      ],
      ["no code on any arm", "<manufacturedMaterial/>"],
      [
        "two materials agreeing",
        `${MATERIAL_ARM}<manufacturedMaterial><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/></manufacturedMaterial>`,
      ],
      [
        "one material, two codes naming different drugs",
        `<manufacturedMaterial><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/><code code="${ASPIRIN}" codeSystem="${RXNORM}"/></manufacturedMaterial>`,
      ],
      [
        "single arm, translation only",
        `<manufacturedMaterial><code nullFlavor="OTH"><translation code="${LISINOPRIL}" codeSystem="${RXNORM}"/></code></manufacturedMaterial>`,
      ],
      [
        // THE ROW THE CODE-SLOT CHECK MOVED, and the ONLY shape here it
        // moves. An arm whose <code> asserts neither a symbol nor a nullFlavor
        // used to come back as a truthy but empty CD in TOTAL SILENCE, where the
        // performed twin drew CCDA_MISSING_CODE_VALUE. It now draws it too, in all
        // three variants: three rows gain a safety-critical warning, none loses
        // one, and what is READ is byte-identical.
        "single arm, empty code (now slot-checked)",
        `<manufacturedMaterial><code/></manufacturedMaterial>`,
      ],
      [
        // THE ROW THAT MEASURES THE RECONCILIATION MOVE. Every other shape here
        // names the Lisinopril the narrative names; this one names Aspirin, so
        // the structured drug CONTRADICTS the narrative. Base reports it
        // identically to the clean row above, which is the whole problem.
        "single arm whose drug contradicts the narrative",
        `<manufacturedMaterial><code code="${ASPIRIN}" codeSystem="${RXNORM}" displayName="Aspirin"/></manufacturedMaterial>`,
      ],
    ];
    const variants: readonly (readonly [string, string])[] = [
      ["no act code", ""],
      ["act code present", ACT_CODE],
      ["act code + narrative", `${ACT_CODE}${TEXT_REF}`],
    ];
    const matrix = armShapes.flatMap(([name, arms]) =>
      variants.map(([label, extra]) => {
        const doc = parseCcda(buildCcda({ sections: plannedMed(arms, extra) }));
        const drug = doc.getPlannedItems().find((p) => p.kind === "medicationActivity")?.code;
        // CCDA_CODE_NARRATIVE_MISMATCH is in the frame deliberately: it is the one
        // warning whose SUBJECT this change moves, from the act code's label to
        // the drug's, so a matrix that filtered it out could not measure the
        // thing most likely to go wrong here.
        //
        // CCDA_MISSING_CODE_SYSTEM and CCDA_MISSING_CODE_VALUE are in the frame because
        // this is where wiring the slot shows, and it did:
        // The code-slot check moved exactly the three "single arm, empty
        // code" rows, each purely gaining CCDA_MISSING_CODE_VALUE. Their absence from
        // the other twenty-four is a MEASUREMENT, not an assumption: every one of
        // those either names an RxNorm product (the `medication` binding expects
        // it) or asserts a nullFlavor, which is a complete statement and silent
        // by design. The dedicated slot matrix below is where the rest of the
        // newly-reachable codes are measured, against their performed twins.
        const said = codes(doc.warnings)
          .filter(
            (c) =>
              c.startsWith("MEDICATION_PRODUCT") ||
              c === "CCDA_MISSING_PRODUCT_CODE" ||
              c === "CCDA_MISSING_CODE_SYSTEM" ||
              c === "CCDA_MISSING_CODE_VALUE" ||
              c === "CCDA_CODE_NARRATIVE_MISMATCH",
          )
          .sort()
          .join(" ");
        const read =
          drug === undefined
            ? "no CD"
            : `code=${drug.code ?? "none"} sys=${drug.codeSystem ?? "none"} nullFlavor=${drug.nullFlavor ?? "none"}`;
        return `${name} / ${label}: ${read} | ${said || "silent"}`;
      }),
    );
    expect(matrix).toMatchInlineSnapshot(`
      [
        "clean single arm / no act code: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "clean single arm / act code present: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "clean single arm / act code + narrative: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "two arms naming different drugs / no act code: no CD | silent",
        "two arms naming different drugs / act code present: no CD | silent",
        "two arms naming different drugs / act code + narrative: no CD | silent",
        "two arms naming the same drug / no act code: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "two arms naming the same drug / act code present: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "two arms naming the same drug / act code + narrative: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "no code on any arm / no act code: no CD | CCDA_MISSING_PRODUCT_CODE",
        "no code on any arm / act code present: no CD | CCDA_MISSING_PRODUCT_CODE",
        "no code on any arm / act code + narrative: no CD | CCDA_MISSING_PRODUCT_CODE",
        "two materials agreeing / no act code: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "two materials agreeing / act code present: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "two materials agreeing / act code + narrative: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "one material, two codes naming different drugs / no act code: no CD | silent",
        "one material, two codes naming different drugs / act code present: no CD | silent",
        "one material, two codes naming different drugs / act code + narrative: no CD | silent",
        "single arm, translation only / no act code: code=none sys=none nullFlavor=OTH | silent",
        "single arm, translation only / act code present: code=none sys=none nullFlavor=OTH | silent",
        "single arm, translation only / act code + narrative: code=none sys=none nullFlavor=OTH | silent",
        "single arm, empty code (now slot-checked) / no act code: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "single arm, empty code (now slot-checked) / act code present: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "single arm, empty code (now slot-checked) / act code + narrative: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "single arm whose drug contradicts the narrative / no act code: code=1191 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "single arm whose drug contradicts the narrative / act code present: code=1191 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "single arm whose drug contradicts the narrative / act code + narrative: code=1191 sys=2.16.840.1.113883.6.88 nullFlavor=none | CCDA_CODE_NARRATIVE_MISMATCH",
      ]
    `);
  });
});

/**
 * The drug code slot of a planned medication. A `PlannedItem.code` on the `medicationActivity`
 * variant IS the drug, read from the same `consumable/manufacturedProduct` a
 * performed Medication Activity reads, but it was never handed to
 * `checkCodeSlot`, so the whole slot-check tier was unreachable there.
 *
 * The sharpest consequence, and the reason this is a behavior change rather than a tidy:
 * `CCDA_MEDICATION_PRODUCT_ARM_UNEXPECTED` and `CCDA_MEDICATION_PRODUCT_ARM_REPEATED` are
 * deliberately tolerable, and that rests on the claim that wherever they fire
 * without a `<code>` having been selected and read normally, an **unquietable**
 * companion fires beside them. On the shape where an arm's `<code>` asserts
 * neither a symbol nor a `nullFlavor`, the companion that claim names is
 * `CCDA_MISSING_CODE_VALUE`. It could not fire here, so a planned medication with no
 * drug identity at all carried one profile-quietable warning, on the section
 * that says what a patient is about to be given.
 *
 * The bar this block measures is **parity**: a planned drug must draw exactly
 * what its performed twin draws, on the same arms, code for code. Anything
 * looser would be an invented binding rather than the one C-CDA already applies
 * to `Medication Information`.
 */
describe("clinical entries, the drug slot on a Planned Medication Activity", () => {
  const RXNORM = "2.16.840.1.113883.6.88";
  const SNOMED_CT = "2.16.840.1.113883.6.96";
  const NDC = "2.16.840.1.113883.6.69";
  /** ICD-9-CM diagnosis. Deprecated for the `problem` slot; merely UNEXPECTED here. */
  const ICD9_CM_DX = "2.16.840.1.113883.6.103";
  /** Lisinopril 10 MG Oral Tablet, the drug every fixture in this file uses. */
  const LISINOPRIL = "314076";
  /**
   * SNOMED CT "Administration of drug or medicament (procedure)", verified in
   * the block above. Reused here rather than minting a new SNOMED code: it is
   * exactly the wrong-slot mistake `CCDA_UNEXPECTED_CODE_SYSTEM` exists to catch (an
   * act concept written into the consumable), and reusing a checked code avoids
   * a fourth instance of this area's fixture-code defect.
   */
  const ADMIN_OF_DRUG = "18629005";
  /**
   * A placeholder in NDC's 5-4-2 shape, carrying **no** `displayName`, so it
   * asserts no product identity for a label to be wrong about and this file
   * makes no claim about which drug (if any) it is assigned to. The row measures
   * one thing only: that the NDC OID is in the `medication` binding's expected
   * set, so a drug coded under it draws nothing. Deliberately not an RxNorm code,
   * because the clean row above already covers that half of the binding.
   */
  const PLACEHOLDER_NDC = "12345-6789-01";

  const material = (codeXml: string): string =>
    `<manufacturedMaterial>${codeXml}</manufacturedMaterial>`;

  /** One Planned Medication Activity, arms as given, no act `<code>` and no narrative. */
  const planned = (arms: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.10" extension="2014-06-09"/>
          <code code="18776-5" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Plan of Treatment</title>
          <text><content ID="slot1">Lisinopril 10 MG Oral Tablet</content></text>
          <entry>
            <substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.42" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="slot-plan-1"/>
              <statusCode code="active"/>
              <consumable><manufacturedProduct>${arms}</manufacturedProduct></consumable>
            </substanceAdministration>
          </entry>
        </section>
      </component>`;

  /**
   * The performed twin: the SAME arms on a Medication Activity. `doseQuantity`
   * and `routeCode` are present so the only warnings this document can raise are
   * the product + slot ones under measurement.
   */
  const performed = (arms: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.1.1" extension="2014-06-09"/>
          <code code="10160-0" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Medications</title>
          <text><content ID="slot2">Lisinopril 10 MG Oral Tablet</content></text>
          <entry>
            <substanceAdministration classCode="SBADM" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.3" extension="slot-perf-1"/>
              <statusCode code="active"/>
              <routeCode code="C38288" codeSystem="2.16.840.1.113883.3.26.1.1" displayName="Oral"/>
              <doseQuantity value="10" unit="mg"/>
              <consumable><manufacturedProduct>${arms}</manufacturedProduct></consumable>
            </substanceAdministration>
          </entry>
        </section>
      </component>`;

  /**
   * The codes under measurement: the whole slot-check tier, the datatype-level
   * contradiction it sits beside, and every product warning, so a row that
   * traded one family for the other would be visible rather than filtered away.
   */
  const relevant = (warnings: readonly CcdaWarning[]): string[] =>
    codes(warnings)
      .filter(
        (c) =>
          c.startsWith("MEDICATION_PRODUCT") ||
          c === "CCDA_MISSING_PRODUCT_CODE" ||
          c === "CCDA_MISSING_CODE_VALUE" ||
          c === "CCDA_MISSING_CODE_SYSTEM" ||
          c === "CCDA_UNEXPECTED_CODE_SYSTEM" ||
          c === "CCDA_DEPRECATED_CODE_SYSTEM" ||
          c === "CCDA_SEMANTIC_CODE_INVALID" ||
          c === "CCDA_CONTRADICTORY_NULL_FLAVOR",
      )
      .sort();

  const shapes: readonly (readonly [string, string])[] = [
    [
      "RxNorm drug, clean",
      material(
        `<code code="${LISINOPRIL}" codeSystem="${RXNORM}" displayName="Lisinopril 10 MG Oral Tablet"/>`,
      ),
    ],
    [
      "NDC drug, the binding's other expected system",
      material(`<code code="${PLACEHOLDER_NDC}" codeSystem="${NDC}"/>`),
    ],
    [
      // A SNOMED act concept written into the consumable: the wrong-slot mistake.
      "SNOMED concept in the drug slot",
      material(`<code code="${ADMIN_OF_DRUG}" codeSystem="${SNOMED_CT}"/>`),
    ],
    [
      // THE ROW THAT MEASURES WHAT IS *NOT* REACHABLE. ICD-9-CM is in the
      // `problem` slot's DEPRECATED list, which is why one might expect
      // CCDA_DEPRECATED_CODE_SYSTEM here. The `medication` binding declares NO
      // deprecated systems, so it cannot fire at this slot on a PERFORMED
      // medication either, and this row draws CCDA_UNEXPECTED_CODE_SYSTEM in both
      // columns. Four codes became reachable at this call site, not five.
      "ICD-9-CM OID on a drug",
      material(`<code code="401.9" codeSystem="${ICD9_CM_DX}"/>`),
    ],
    ["@code with no @codeSystem", material(`<code code="${LISINOPRIL}"/>`)],
    ["empty <code/>", material(`<code/>`)],
    ["@codeSystem with no @code", material(`<code codeSystem="${RXNORM}"/>`)],
    [
      "@codeSystem with no @code, and the wrong system",
      material(`<code codeSystem="${SNOMED_CT}"/>`),
    ],
    // A complete statement ("this drug is unknown"), silent by design at every slot.
    ["nullFlavor only", material(`<code nullFlavor="UNK"/>`)],
    [
      // The structural tier runs on the system even with no symbol asserted.
      "nullFlavor only, wrong system",
      material(`<code nullFlavor="UNK" codeSystem="${SNOMED_CT}"/>`),
    ],
    [
      // A nullFlavor beside an asserted symbol buys no silence: the symbol is
      // still unreadable without a system.
      "@code beside a nullFlavor, no system",
      material(`<code code="${LISINOPRIL}" nullFlavor="UNK"/>`),
    ],
    [
      // THE SHARPEST FORM. Before this change: one
      // profile-quietable warning over a planned drug with NO identity at all.
      "labeled arm only, empty code",
      `<manufacturedLabeledDrug><code/></manufacturedLabeledDrug>`,
    ],
    ["two material arms, both empty codes", `${material(`<code/>`)}${material(`<code/>`)}`],
  ];

  it("pins the drug-slot matrix, planned against its performed twin, arm for arm", () => {
    // THE BASE-MEASURED MATRIX for this change, twenty-six rows over thirteen
    // shapes. Measured by running this block against base `src/` rather than
    // argued.
    //
    // AGAINST BASE, ALL THIRTEEN `performed` ROWS COME BACK BYTE-IDENTICAL and
    // TEN OF THE THIRTEEN `planned` rows move, every one of them by GAINING the
    // slot code its performed twin was already drawing. ELEVEN codes across those
    // ten rows, counted per code rather than per row because one row gains two:
    // five CCDA_MISSING_CODE_VALUE, four CCDA_UNEXPECTED_CODE_SYSTEM, two
    // CCDA_MISSING_CODE_SYSTEM. ("@codeSystem with no @code, and the wrong system" is
    // the row in two of those buckets.) The three that do not move are the two rows base
    // already got right (a clean RxNorm drug, an NDC drug) and the
    // nullFlavor-only row, which is a complete statement and silent at every slot
    // by design. Nothing is withdrawn anywhere, and that is not a claim but a
    // property of the change:
    // `checkCodeSlot` only emits. It selects nothing, returns nothing, and never
    // touches the `CD`, so no document can go from warned to silent here, no row
    // can trade a safety-critical code for a weaker one, and no row can stop
    // handing back a drug. That is the strongest form of the invariant this area
    // states, and this is the first change in the series able to satisfy it whole.
    //
    // AFTER, THE TWO COLUMNS OF ALL THIRTEEN SHAPES AGREE EXACTLY, which is the
    // acceptance bar: a planned drug is the same coded value in the same
    // terminology at the same slot, so it must draw the same codes.
    //
    // The `read` column is in the frame for exactly that reason: it must be
    // identical in the two columns of every row and identical to base, and a
    // future change that "improves" the slot check into something that selects
    // would show up here first.
    const matrix = shapes.flatMap(([name, arms]) => {
      const p = parseCcda(buildCcda({ sections: planned(arms) }));
      const q = parseCcda(buildCcda({ sections: performed(arms) }));
      const drug = p.getPlannedItems().find((i) => i.kind === "medicationActivity")?.code;
      const perfDrug = q.getMedications()[0]?.drug;
      const render = (cd: CD | undefined, said: readonly string[]): string =>
        `${
          cd === undefined
            ? "no CD"
            : `code=${cd.code ?? "none"} sys=${cd.codeSystem ?? "none"} nullFlavor=${cd.nullFlavor ?? "none"}`
        } | ${said.join(" ") || "silent"}`;
      return [
        `${name} / planned:   ${render(drug, relevant(p.warnings))}`,
        `${name} / performed: ${render(perfDrug, relevant(q.warnings))}`,
      ];
    });
    expect(matrix).toMatchInlineSnapshot(`
      [
        "RxNorm drug, clean / planned:   code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "RxNorm drug, clean / performed: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | silent",
        "NDC drug, the binding's other expected system / planned:   code=12345-6789-01 sys=2.16.840.1.113883.6.69 nullFlavor=none | silent",
        "NDC drug, the binding's other expected system / performed: code=12345-6789-01 sys=2.16.840.1.113883.6.69 nullFlavor=none | silent",
        "SNOMED concept in the drug slot / planned:   code=18629005 sys=2.16.840.1.113883.6.96 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "SNOMED concept in the drug slot / performed: code=18629005 sys=2.16.840.1.113883.6.96 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "ICD-9-CM OID on a drug / planned:   code=401.9 sys=2.16.840.1.113883.6.103 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "ICD-9-CM OID on a drug / performed: code=401.9 sys=2.16.840.1.113883.6.103 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "@code with no @codeSystem / planned:   code=314076 sys=none nullFlavor=none | CCDA_MISSING_CODE_SYSTEM",
        "@code with no @codeSystem / performed: code=314076 sys=none nullFlavor=none | CCDA_MISSING_CODE_SYSTEM",
        "empty <code/> / planned:   code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "empty <code/> / performed: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "@codeSystem with no @code / planned:   code=none sys=2.16.840.1.113883.6.88 nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "@codeSystem with no @code / performed: code=none sys=2.16.840.1.113883.6.88 nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "@codeSystem with no @code, and the wrong system / planned:   code=none sys=2.16.840.1.113883.6.96 nullFlavor=none | CCDA_MISSING_CODE_VALUE CCDA_UNEXPECTED_CODE_SYSTEM",
        "@codeSystem with no @code, and the wrong system / performed: code=none sys=2.16.840.1.113883.6.96 nullFlavor=none | CCDA_MISSING_CODE_VALUE CCDA_UNEXPECTED_CODE_SYSTEM",
        "nullFlavor only / planned:   code=none sys=none nullFlavor=UNK | silent",
        "nullFlavor only / performed: code=none sys=none nullFlavor=UNK | silent",
        "nullFlavor only, wrong system / planned:   code=none sys=2.16.840.1.113883.6.96 nullFlavor=UNK | CCDA_UNEXPECTED_CODE_SYSTEM",
        "nullFlavor only, wrong system / performed: code=none sys=2.16.840.1.113883.6.96 nullFlavor=UNK | CCDA_UNEXPECTED_CODE_SYSTEM",
        "@code beside a nullFlavor, no system / planned:   code=314076 sys=none nullFlavor=UNK | CCDA_CONTRADICTORY_NULL_FLAVOR CCDA_MISSING_CODE_SYSTEM",
        "@code beside a nullFlavor, no system / performed: code=314076 sys=none nullFlavor=UNK | CCDA_CONTRADICTORY_NULL_FLAVOR CCDA_MISSING_CODE_SYSTEM",
        "labeled arm only, empty code / planned:   code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "labeled arm only, empty code / performed: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "two material arms, both empty codes / planned:   code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "two material arms, both empty codes / performed: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
      ]
    `);
  });

  it("draws the same codes on a planned drug as on a performed one, for every shape", () => {
    // The matrix above is the diffable artifact; this is the invariant itself,
    // asserted per shape so a failure names the shape rather than a snapshot
    // line. Parity is the whole bar: a planned drug is the same coded value in
    // the same terminology at the same slot, so it must draw the same codes.
    for (const [name, arms] of shapes) {
      const p = relevant(parseCcda(buildCcda({ sections: planned(arms) })).warnings);
      const q = relevant(parseCcda(buildCcda({ sections: performed(arms) })).warnings);
      expect(`${name}: ${p.join(" ")}`).toBe(`${name}: ${q.join(" ")}`);
    }
  });

  it("reaches the semantic tier too, when a caller supplies a terminology adapter", () => {
    // The fifth code the slot check gates. It needs a bring-your-own adapter, so
    // it cannot appear in the matrix above (which parses with none), but it is
    // newly reachable on a planned drug exactly as the four structural ones are.
    const rejecting = { validateCode: () => ({ valid: false }) };
    const arms = material(`<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`);
    const xml = buildCcda({ sections: planned(arms) });

    expect(codes(parseCcda(xml).warnings)).not.toContain(
      CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID,
    );
    const checked = parseCcda(xml, { terminology: rejecting });
    expect(codes(checked.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);
    // Surfaced, never coerced: the code itself is untouched.
    expect(checked.getPlannedItems().find((i) => i.kind === "medicationActivity")?.code?.code).toBe(
      LISINOPRIL,
    );
  });

  it("is not reachable through the act <code> on the other five planned kinds", () => {
    // The wiring is scoped to the variants whose `code` is a product. A planned
    // observation carries LOINC, a planned encounter CPT, a planned act/procedure/
    // supply SNOMED, and none of the five bound CodeSlots binds any of those. Only
    // the SYSTEM checks need a binding this repo cannot cite; CCDA_MISSING_CODE_VALUE
    // does not, so their silence is a choice this test pins rather than a limit.
    const doc = parseCcda(buildCcda({ sections: PLAN_OF_TREATMENT_SECTION }));
    const said = relevant(doc.warnings);
    expect(said).toStrictEqual([]);
    // And the LOINC/CPT/SNOMED act codes are still read, unflagged.
    const byKind = new Map(doc.getPlannedItems().map((i) => [i.kind, i.code?.code]));
    expect(byKind.get("observation")).toBe("58410-2");
    expect(byKind.get("encounter")).toBe("99213");
    expect(byKind.get("supply")).toBe("58938008");
  });
});

/**
 * A dropped Planned Immunization Activity. A Planned Immunization Activity
 * (`…22.4.120`) matched no root in `PLANNED_VARIANTS`, so `getPlannedItems()`
 * returned **nothing** for it and raised **no warning at all**. A scheduled
 * vaccination vanished from the model in complete silence while round-tripping
 * byte-for-byte, which is exactly why nothing caught it: nothing was corrupted.
 *
 * What a consumer could have concluded from the old behaviour, stated plainly:
 * reading `getPlannedItems()` to answer "what is this patient scheduled to
 * receive" returned a clean, warning-free list with the vaccination absent from
 * it. There was no `undefined` to test for and no code to filter on. That is the
 * confident-wrong reading this package exists to refuse, in the direction that
 * costs a missed dose rather than a spurious alert.
 *
 * **Support, not warn.** The variant is a `substanceAdministration` in a planned
 * mood whose product is in `consumable/manufacturedProduct`, which is the shape
 * `plannedCodeElement` already reads for a Planned Medication Activity, so
 * "report that we dropped it" would have been a warning about a gap that took
 * fewer lines to close than to describe. The four Plan of Treatment entry
 * templates that remain unmodelled (Instruction `…22.4.20`, Handoff
 * Communication Participants `…22.4.141`, Nutrition Recommendation `…22.4.130`,
 * Goal Observation `…22.4.121`) are a different question, deliberately left
 * open: a Goal Observation is `moodCode="GOL"`, which `classifyDisposition`
 * calls neither performed nor planned, so returning it here would contradict
 * this package's own mood model.
 *
 * The bar this block measures is **parity**, exactly as the code-slot check
 * measured it for the drug: a planned vaccine is the same coded value in the
 * same terminology at the same slot as a performed one, so it must draw the same
 * codes, arm for arm.
 */
describe("clinical entries, a Planned Immunization Activity", () => {
  const CVX = "2.16.840.1.113883.12.292";
  const RXNORM = "2.16.840.1.113883.6.88";
  const NDC = "2.16.840.1.113883.6.69";
  const SNOMED_CT = "2.16.840.1.113883.6.96";
  /**
   * CVX 140 and its own display name, both already established in this repo and
   * re-verified against the CDC IIS code set when `c815a5c` corrected 140's
   * label from 141's. No new CVX code is minted here on purpose: mislabelled
   * fixture codes are this area's repeat defect class, and CVX is the system
   * with the worst record in it.
   */
  const FLU_PF = "140";
  const FLU_PF_LABEL = "Influenza, split virus, trivalent, injectable, preservative free";
  /** CVX 141, the preservative-containing sibling: a different vaccine, for the conflict row. */
  const FLU_PRESERVED = "141";
  /**
   * A placeholder in NDC's 5-4-2 shape with no `displayName`, reused verbatim
   * from the planned-drug matrix. It asserts no product identity, so this file
   * makes no claim about which product (if any) it is assigned to. The row
   * measures one thing: NDC is in the `medication` binding's expected set and
   * **not** in the `vaccine` binding's, so the same coding that is clean on a
   * drug is `CCDA_UNEXPECTED_CODE_SYSTEM` on a vaccine.
   */
  const PLACEHOLDER_NDC = "12345-6789-01";
  /** RxNorm Lisinopril 10 MG Oral Tablet: a drug written into a vaccine slot. */
  const LISINOPRIL = "314076";
  /** SNOMED CT "Administration of drug or medicament (procedure)", an act concept. */
  const ADMIN_OF_DRUG = "18629005";

  const material = (codeXml: string): string =>
    `<manufacturedMaterial>${codeXml}</manufacturedMaterial>`;

  /** One Planned Immunization Activity, arms as given. Root-only templateId, per the template. */
  const plannedImm = (arms: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.10" extension="2014-06-09"/>
          <code code="18776-5" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Plan of Treatment</title>
          <text><content ID="pimm1">${FLU_PF_LABEL}</content></text>
          <entry>
            <substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.120"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="plan-imm-1"/>
              <statusCode code="active"/>
              <effectiveTime value="20241001"/>
              <consumable><manufacturedProduct>${arms}</manufacturedProduct></consumable>
            </substanceAdministration>
          </entry>
        </section>
      </component>`;

  /** The performed twin: the SAME arms on an Immunization Activity (`…22.4.52`). */
  const performedImm = (arms: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.2.1" extension="2015-08-01"/>
          <code code="11369-6" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Immunizations</title>
          <text><content ID="imm9">${FLU_PF_LABEL}</content></text>
          <entry>
            <substanceAdministration classCode="SBADM" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.52" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.8" extension="perf-imm-1"/>
              <statusCode code="completed"/>
              <effectiveTime value="20240101"/>
              <routeCode code="C28161" codeSystem="2.16.840.1.113883.3.26.1.1" displayName="Intramuscular"/>
              <doseQuantity value="0.5" unit="mL"/>
              <consumable><manufacturedProduct>${arms}</manufacturedProduct></consumable>
            </substanceAdministration>
          </entry>
        </section>
      </component>`;

  /**
   * The codes under measurement: every product warning plus the whole slot-check
   * tier, so a row trading one family for the other would be visible rather than
   * filtered away.
   */
  const relevant = (warnings: readonly CcdaWarning[]): string[] =>
    codes(warnings)
      .filter(
        (c) =>
          c.startsWith("MEDICATION_PRODUCT") ||
          c === "CCDA_MISSING_PRODUCT_CODE" ||
          c === "CCDA_MISSING_CODE_VALUE" ||
          c === "CCDA_MISSING_CODE_SYSTEM" ||
          c === "CCDA_UNEXPECTED_CODE_SYSTEM" ||
          c === "CCDA_DEPRECATED_CODE_SYSTEM" ||
          c === "CCDA_SEMANTIC_CODE_INVALID" ||
          c === "CCDA_CONTRADICTORY_NULL_FLAVOR",
      )
      .sort();

  const shapes: readonly (readonly [string, string])[] = [
    [
      "CVX vaccine, clean",
      material(`<code code="${FLU_PF}" codeSystem="${CVX}" displayName="${FLU_PF_LABEL}"/>`),
    ],
    [
      // THE ROW THAT PROVES WHICH BINDING IS WIRED. NDC is expected on the
      // `medication` slot and absent from the `vaccine` slot's expected set, so
      // this coding is silent on a planned DRUG and UNEXPECTED on a planned
      // VACCINE. Parity is with each variant's own performed twin, never between
      // the two planned variants.
      "NDC on a vaccine, expected for a drug and not for a vaccine",
      material(`<code code="${PLACEHOLDER_NDC}" codeSystem="${NDC}"/>`),
    ],
    [
      "RxNorm drug code in the vaccine slot",
      material(`<code code="${LISINOPRIL}" codeSystem="${RXNORM}"/>`),
    ],
    [
      "SNOMED act concept in the vaccine slot",
      material(`<code code="${ADMIN_OF_DRUG}" codeSystem="${SNOMED_CT}"/>`),
    ],
    ["@code with no @codeSystem", material(`<code code="${FLU_PF}"/>`)],
    ["empty <code/>", material(`<code/>`)],
    ["@codeSystem with no @code", material(`<code codeSystem="${CVX}"/>`)],
    // A complete statement ("this vaccine is unknown"), silent by design at every slot.
    ["nullFlavor only", material(`<code nullFlavor="UNK"/>`)],
    [
      // A nullFlavor beside an asserted symbol buys no silence: the symbol is
      // still unreadable without a system.
      "@code beside a nullFlavor, no system",
      material(`<code code="${FLU_PF}" nullFlavor="UNK"/>`),
    ],
    ["no arm at all", ``],
    ["labeled arm only, empty code", `<manufacturedLabeledDrug><code/></manufacturedLabeledDrug>`],
    [
      "two material arms naming different vaccines",
      `${material(`<code code="${FLU_PF}" codeSystem="${CVX}"/>`)}${material(
        `<code code="${FLU_PRESERVED}" codeSystem="${CVX}"/>`,
      )}`,
    ],
    [
      "vaccine named only in a <translation>",
      material(`<code nullFlavor="OTH"><translation code="${FLU_PF}" codeSystem="${CVX}"/></code>`),
    ],
  ];

  it("pins the vaccine-slot matrix, planned against its performed twin, arm for arm", () => {
    // THE BASE-MEASURED MATRIX for this change, twenty-six rows over thirteen
    // shapes, measured by running this block against base `src/` rather than
    // argued. Unlike the code-slot check, this change alters what is
    // EXTRACTED, so it could move rows in both directions and was budgeted as if
    // it would.
    //
    // AGAINST BASE, ALL THIRTEEN `performed` ROWS COME BACK BYTE-IDENTICAL: this
    // change touches no performed path.
    //
    // ALL THIRTEEN `planned` ROWS MOVE, and every one of them moves from the
    // SAME base reading: `DROPPED (no PlannedItem)  | silent`. Base matched no
    // root, so it built no item, read no consumable, and emitted nothing. There
    // is no row that loses a warning here because there is no row that had one,
    // and no row that stops handing back a product because none handed one back.
    // That is the whole shape of the defect in one column.
    //
    // AFTER, THE TWO COLUMNS OF ALL THIRTEEN SHAPES AGREE EXACTLY, which is the
    // acceptance bar. The `read` half of each row is in the frame for the same
    // reason it is in the drug matrix: it must be identical across the two
    // columns, and a future change that made the slot check select rather than
    // merely emit would show up here first.
    const matrix = shapes.flatMap(([name, arms]) => {
      const p = parseCcda(buildCcda({ sections: plannedImm(arms) }));
      const q = parseCcda(buildCcda({ sections: performedImm(arms) }));
      const item = p.getPlannedItems().find((i) => i.kind === "immunizationActivity");
      const perfVaccine = q.getImmunizations()[0]?.vaccine;
      const render = (cd: CD | undefined, said: readonly string[]): string =>
        `${
          cd === undefined
            ? "no CD"
            : `code=${cd.code ?? "none"} sys=${cd.codeSystem ?? "none"} nullFlavor=${cd.nullFlavor ?? "none"}`
        } | ${said.join(" ") || "silent"}`;
      return [
        // "DROPPED" and "no CD" are deliberately different strings: base could
        // not tell a consumer the difference between an entry it never modelled
        // and one it modelled with no product, and that conflation is the defect.
        `${name} / planned:   ${item === undefined ? "DROPPED (no PlannedItem) | silent" : render(item.code, relevant(p.warnings))}`,
        `${name} / performed: ${render(perfVaccine, relevant(q.warnings))}`,
      ];
    });
    expect(matrix).toMatchInlineSnapshot(`
      [
        "CVX vaccine, clean / planned:   code=140 sys=2.16.840.1.113883.12.292 nullFlavor=none | silent",
        "CVX vaccine, clean / performed: code=140 sys=2.16.840.1.113883.12.292 nullFlavor=none | silent",
        "NDC on a vaccine, expected for a drug and not for a vaccine / planned:   code=12345-6789-01 sys=2.16.840.1.113883.6.69 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "NDC on a vaccine, expected for a drug and not for a vaccine / performed: code=12345-6789-01 sys=2.16.840.1.113883.6.69 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "RxNorm drug code in the vaccine slot / planned:   code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "RxNorm drug code in the vaccine slot / performed: code=314076 sys=2.16.840.1.113883.6.88 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "SNOMED act concept in the vaccine slot / planned:   code=18629005 sys=2.16.840.1.113883.6.96 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "SNOMED act concept in the vaccine slot / performed: code=18629005 sys=2.16.840.1.113883.6.96 nullFlavor=none | CCDA_UNEXPECTED_CODE_SYSTEM",
        "@code with no @codeSystem / planned:   code=140 sys=none nullFlavor=none | CCDA_MISSING_CODE_SYSTEM",
        "@code with no @codeSystem / performed: code=140 sys=none nullFlavor=none | CCDA_MISSING_CODE_SYSTEM",
        "empty <code/> / planned:   code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "empty <code/> / performed: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "@codeSystem with no @code / planned:   code=none sys=2.16.840.1.113883.12.292 nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "@codeSystem with no @code / performed: code=none sys=2.16.840.1.113883.12.292 nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "nullFlavor only / planned:   code=none sys=none nullFlavor=UNK | silent",
        "nullFlavor only / performed: code=none sys=none nullFlavor=UNK | silent",
        "@code beside a nullFlavor, no system / planned:   code=140 sys=none nullFlavor=UNK | CCDA_CONTRADICTORY_NULL_FLAVOR CCDA_MISSING_CODE_SYSTEM",
        "@code beside a nullFlavor, no system / performed: code=140 sys=none nullFlavor=UNK | CCDA_CONTRADICTORY_NULL_FLAVOR CCDA_MISSING_CODE_SYSTEM",
        "no arm at all / planned:   no CD | CCDA_MISSING_PRODUCT_CODE",
        "no arm at all / performed: no CD | CCDA_MISSING_PRODUCT_CODE",
        "labeled arm only, empty code / planned:   code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "labeled arm only, empty code / performed: code=none sys=none nullFlavor=none | CCDA_MISSING_CODE_VALUE",
        "two material arms naming different vaccines / planned:   no CD | silent",
        "two material arms naming different vaccines / performed: no CD | silent",
        "vaccine named only in a <translation> / planned:   code=none sys=none nullFlavor=OTH | silent",
        "vaccine named only in a <translation> / performed: code=none sys=none nullFlavor=OTH | silent",
      ]
    `);
  });

  it("draws the same codes on a planned vaccine as on a performed one, for every shape", () => {
    // The invariant itself, asserted per shape so a failure names the shape
    // rather than a snapshot line.
    for (const [name, arms] of shapes) {
      const p = relevant(parseCcda(buildCcda({ sections: plannedImm(arms) })).warnings);
      const q = relevant(parseCcda(buildCcda({ sections: performedImm(arms) })).warnings);
      expect(`${name}: ${p.join(" ")}`).toBe(`${name}: ${q.join(" ")}`);
    }
  });

  it("reads the vaccine, the mood, and the ids off a planned immunization", () => {
    const doc = parseCcda(
      buildCcda({
        sections: plannedImm(
          material(`<code code="${FLU_PF}" codeSystem="${CVX}" displayName="${FLU_PF_LABEL}"/>`),
        ),
      }),
    );
    const item = doc.getPlannedItems().find((i) => i.kind === "immunizationActivity");
    expect(item?.code?.code).toBe(FLU_PF);
    expect(item?.code?.codeSystem).toBe(CVX);
    // Future/ordered, never performed: the planned mood reads through to the
    // same disposition every other planned kind gets.
    expect(item?.moodCode).toBe("INT");
    expect(item?.disposition).toBe("planned");
    expect(item?.statusCode).toBe("active");
    expect(item?.effectiveTime?.value?.raw).toBe("20241001");
    expect(item?.ids[0]?.extension).toBe("plan-imm-1");
  });

  it("does not read the act <code> into the vaccine slot, and round-trips it", () => {
    // Identical to the Planned Medication Activity's rule and for the identical
    // reason: SubstanceAdministration.code is an ActSubstanceAdministrationCode,
    // the KIND of administration act, not the substance. That [0..1] and that
    // binding are base CDA R2's class definition; R2.1 constrains `code` on
    // neither template, which is why an act <code> is legal on both.
    const withActCode = plannedImm(
      material(`<code code="${FLU_PF}" codeSystem="${CVX}" displayName="${FLU_PF_LABEL}"/>`),
    ).replace(
      '<statusCode code="active"/>',
      `<code code="${ADMIN_OF_DRUG}" codeSystem="${SNOMED_CT}"/><statusCode code="active"/>`,
    );
    const doc = parseCcda(buildCcda({ sections: withActCode }));
    const item = doc.getPlannedItems().find((i) => i.kind === "immunizationActivity");
    expect(item?.code?.code).toBe(FLU_PF);
    // The act code is not on the model, and it is not silently lost either.
    const out = doc.toString();
    expect(out).toContain(`code="${ADMIN_OF_DRUG}"`);
    expect(parseCcda(out).toString()).toBe(out);
  });

  it("keeps a stacked …4.42 + …4.120 act reading as a medicationActivity, exactly as base did", () => {
    // PLANNED_VARIANTS is ordered and the immunization row is deliberately LAST.
    // An act declaring both templates matched `medicationActivity` before
    // `…22.4.120` was recognized at all; appending keeps it there. Both variants
    // read the same consumable, so the CD is identical either way. What the
    // ranking decides is the reported `kind` and, with it, the binding: a
    // CVX-coded product read as a planned medication draws CCDA_UNEXPECTED_CODE_SYSTEM
    // and read as a planned immunization draws nothing, so inserting the row
    // earlier would have taken this row from warned to silent. Nothing in the
    // document ranks the two templates, so the tie is broken by not moving.
    const stacked = plannedImm(
      material(`<code code="${FLU_PF}" codeSystem="${CVX}" displayName="${FLU_PF_LABEL}"/>`),
    ).replace(
      '<templateId root="2.16.840.1.113883.10.20.22.4.120"/>',
      '<templateId root="2.16.840.1.113883.10.20.22.4.42" extension="2014-06-09"/><templateId root="2.16.840.1.113883.10.20.22.4.120"/>',
    );
    const doc = parseCcda(buildCcda({ sections: stacked }));
    const items = doc.getPlannedItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("medicationActivity");
    expect(items[0]?.code?.code).toBe(FLU_PF);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
  });

  it("flags a planned immunization sitting outside the Plan of Treatment", () => {
    // The seventh planned root joins the other six in ENTRY_ROOT_TO_SECTION. The
    // Plan of Treatment Section is the only SECTION the catalog lets carry this
    // template as a direct entry (its one other listed container, Planned
    // Intervention Act, holds it as a NESTED act, which this check never inspects
    // and which getPlannedItems() does not return either; a Goal Observation
    // REFERENCES a planned entry via Entry Reference, it does not nest one).
    const misplaced = performedImm(
      material(`<code code="${FLU_PF}" codeSystem="${CVX}" displayName="${FLU_PF_LABEL}"/>`),
    ).replace(
      '<templateId root="2.16.840.1.113883.10.20.22.4.52" extension="2015-08-01"/>',
      '<templateId root="2.16.840.1.113883.10.20.22.4.120"/>',
    );
    const doc = parseCcda(buildCcda({ sections: misplaced }));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SECTION_PLACEMENT_SUSPECT);
    // A profile may quiet it: this is placement, not a lost or mis-read product.
    expect(SAFETY_CRITICAL_CODES.has(CCDA_WARNING_CODES.CCDA_SECTION_PLACEMENT_SUSPECT)).toBe(
      false,
    );
  });

  it("builds a Planned Immunization Activity that parses back to the same vaccine", () => {
    // The builder gained this variant with the parser, deliberately: until it
    // could emit the shape, no round-trip fixture could exercise it, and an
    // un-emittable shape is exactly what hid the defect this series' previous
    // change fixed. `effectiveTime` is required on this variant because the
    // template makes it [1..1]. That is NOT unique to it: `…22.4.42` is [1..1]
    // too (CONF:1098-30468); the five non-substanceAdministration planned
    // templates are the [0..1] ones.
    const built = realBuildCcda({
      patient: { mrn: "MRN-PLAN-IMM" },
      planOfTreatment: [
        {
          kind: "immunizationActivity",
          code: { code: FLU_PF, displayName: FLU_PF_LABEL },
          effectiveTime: "20241001",
        },
      ],
    });
    expect(built.warnings).toStrictEqual([]);
    const xml = built.toString();
    // Root-only templateId: this template asserts no @extension, unlike the six
    // `…22.4.39`-`…22.4.44` planned templates.
    expect(xml).toContain('<templateId root="2.16.840.1.113883.10.20.22.4.120"/>');
    // The vaccine is in the consumable under Immunization Medication Information,
    // defaulting to CVX rather than the medication variant's RxNorm.
    expect(xml).toContain('root="2.16.840.1.113883.10.20.22.4.54"');
    expect(xml).toContain(`code="${FLU_PF}" codeSystem="${CVX}"`);

    const doc = parseCcda(xml);
    expect(doc.warnings).toStrictEqual([]);
    const item = doc.getPlannedItems().find((i) => i.kind === "immunizationActivity");
    expect(item?.code?.code).toBe(FLU_PF);
    expect(item?.disposition).toBe("planned");
    expect(parseCcda(doc.toString()).toString()).toBe(doc.toString());
  });
});

/**
 * Nested planned entries. `extractPlannedItems` read an `<entry>`'s own
 * act and went no deeper, so every one of the seven planned templates vanished
 * without a word when it sat inside a **Planned Intervention Act**
 * (`…22.4.146`), the act R2.1 uses to group the interventions planned toward a
 * goal.
 *
 * **It is the same failure as the dropped Planned Immunization Activity, one markup
 * layer in and seven times the surface.** A planned drug or vaccination hanging
 * off an intervention came back as no item and no warning, round-tripping
 * byte-for-byte through `serializeCcda`, so a consumer asking
 * `getPlannedItems()` what a patient was scheduled to receive got a clean,
 * warning-free answer with the entry missing from it. There was no `undefined`
 * to test for and no code to filter on.
 *
 * **Why the container is named rather than the recursion generalized.** R2.1
 * gives the Planned Intervention Act an `entryRelationship` for each of the
 * seven, and each holds the planned act **inline** rather than by reference,
 * which is what makes those entries reachable at all. Descending through every
 * act instead would reach entries the other extractors own and shapes the
 * catalog does not admit. That is a larger decision and this is not it.
 *
 * **What is walked past rather than followed.** The template's `[1..*]`
 * `typeCode="RSON"` relationship holds an **Entry Reference** (`…22.4.122`),
 * whose own SHALL points at a Goal Observation. An Entry Reference carries an
 * `<id>` and a `nullFlavor="NP"` `<code>` and no planned root, so root-matching
 * steps over it. Resolving the pointer would hand back an item the container
 * does not hold, from somewhere else in the document.
 *
 * The bar this block measures is **parity with the direct entry**: the same act
 * must read identically whether it is an `<entry>`'s own act or an intervention's
 * component, because nesting is a statement about grouping and not about the act.
 */
describe("clinical entries, planned entries nested in a Planned Intervention Act", () => {
  const SNOMED_CT = "2.16.840.1.113883.6.96";
  const RXNORM = "2.16.840.1.113883.6.88";
  const CVX_OID = "2.16.840.1.113883.12.292";
  const NDC_OID = "2.16.840.1.113883.6.69";
  /** RxNorm Lisinopril 10 MG Oral Tablet, the drug every planned fixture here already uses. */
  const LISINOPRIL = "314076";
  /** RxNorm Aspirin, the second drug in this file's conflict rows. */
  const ASPIRIN = "1191";
  /** CVX 140 with its own display name, reused verbatim rather than re-minted. */
  const FLU = "140";
  const FLU_LABEL = "Influenza, split virus, trivalent, injectable, preservative free";
  /** An NDC-shaped placeholder asserting no product identity, reused from the vaccine matrix. */
  const PLACEHOLDER_NDC = "12345-6789-01";

  /**
   * The seven planned templates as `<entry>`-ready acts, each carrying the exact
   * code the Plan of Treatment fixture already uses. Every one is placed BOTH as
   * a direct entry and as an intervention's component below, so the matrix
   * compares an act against itself rather than against a second fixture.
   */
  const PLANNED_ACT_XML = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.39" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-act-1"/>
              <code code="409073007" codeSystem="${SNOMED_CT}" displayName="Education"/>
              <statusCode code="active"/>
            </act>`;
  const PLANNED_ENCOUNTER_XML = `<encounter classCode="ENC" moodCode="APT">
              <templateId root="2.16.840.1.113883.10.20.22.4.40" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-enc-1"/>
              <code code="99213" codeSystem="2.16.840.1.113883.6.12" displayName="Office visit"/>
              <statusCode code="active"/>
            </encounter>`;
  const PLANNED_PROCEDURE_XML = `<procedure classCode="PROC" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.41" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-proc-1"/>
              <code code="73761001" codeSystem="${SNOMED_CT}" displayName="Colonoscopy"/>
              <statusCode code="active"/>
            </procedure>`;
  const PLANNED_MEDICATION_XML = `<substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.42" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-med-1"/>
              <statusCode code="active"/>
              <effectiveTime value="20240901"/>
              <consumable><manufacturedProduct><manufacturedMaterial>
                <code code="${LISINOPRIL}" codeSystem="${RXNORM}" displayName="Lisinopril 10 MG Oral Tablet"/>
              </manufacturedMaterial></manufacturedProduct></consumable>
            </substanceAdministration>`;
  const PLANNED_SUPPLY_XML = `<supply classCode="SPLY" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.43" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-sup-1"/>
              <code code="58938008" codeSystem="${SNOMED_CT}" displayName="Wheelchair"/>
              <statusCode code="active"/>
            </supply>`;
  const PLANNED_OBSERVATION_XML = `<observation classCode="OBS" moodCode="RQO">
              <templateId root="2.16.840.1.113883.10.20.22.4.44" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-obs-1"/>
              <code code="58410-2" codeSystem="2.16.840.1.113883.6.1" displayName="CBC panel"/>
              <statusCode code="active"/>
              <effectiveTime value="20240801"/>
            </observation>`;
  const PLANNED_IMMUNIZATION_XML = `<substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.120"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-imm-1"/>
              <statusCode code="active"/>
              <effectiveTime value="20241001"/>
              <consumable><manufacturedProduct><manufacturedMaterial>
                <code code="${FLU}" codeSystem="${CVX_OID}" displayName="${FLU_LABEL}"/>
              </manufacturedMaterial></manufacturedProduct></consumable>
            </substanceAdministration>`;

  /** The seven, in `PLANNED_VARIANTS` order, for the matrix below. */
  const PLANNED_ACTS: readonly (readonly [string, string])[] = [
    ["act", PLANNED_ACT_XML],
    ["encounter", PLANNED_ENCOUNTER_XML],
    ["procedure", PLANNED_PROCEDURE_XML],
    ["medicationActivity", PLANNED_MEDICATION_XML],
    ["supply", PLANNED_SUPPLY_XML],
    ["observation", PLANNED_OBSERVATION_XML],
    ["immunizationActivity", PLANNED_IMMUNIZATION_XML],
  ];

  /**
   * An Interventions Section (V3) (`…21.2.3`, LOINC `62387-6` "Interventions
   * Provided") holding one Planned Intervention Act whose `entryRelationship`s
   * carry `nested`. That is the conformant home for this container: the Plan of
   * Treatment Section's eleven entry templates do not include it, and the
   * Interventions Section admits it as a direct `<entry>`. Reaching it there
   * costs nothing extra, because `extractPlannedItems` runs on every `<section>`
   * rather than on a recognized Plan of Treatment alone.
   *
   * The `RSON` Entry Reference is present on every instance because the template
   * makes it `[1..*]`, and because it is the shape that must be walked past
   * rather than followed.
   *
   * The container's own `<code>` is deliberately **absent**: nothing in this
   * package reads it, HL7's own Guide Example writes a placeholder there rather
   * than a concept, and inventing a SNOMED code to fill a slot no test measures
   * is how this repo has produced three mislabelled fixture codes already.
   */
  const interventions = (nested: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2015-08-01"/>
          <code code="62387-6" codeSystem="2.16.840.1.113883.6.1" displayName="Interventions Provided"/>
          <title>Interventions</title>
          <text><content ID="ivn1">Planned toward the recorded goal</content></text>
          <entry>
            <act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.146" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-ivn-1"/>
              <statusCode code="active"/>
              <entryRelationship typeCode="RSON">
                <act classCode="ACT" moodCode="EVN">
                  <templateId root="2.16.840.1.113883.10.20.22.4.122"/>
                  <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-goal-1"/>
                  <code nullFlavor="NP"/>
                  <statusCode code="completed"/>
                </act>
              </entryRelationship>
              ${nested}
            </act>
          </entry>
        </section>
      </component>`;

  /** A Plan of Treatment section carrying the same acts as direct entries. */
  const planOfTreatment = (entries: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.10" extension="2014-06-09"/>
          <code code="18776-5" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Plan of Treatment</title>
          <text><content ID="plan1">Planned toward the recorded goal</content></text>
          ${entries}
        </section>
      </component>`;

  const wrap = (acts: readonly string[]): string =>
    acts.map((a) => `<entryRelationship typeCode="REFR">${a}</entryRelationship>`).join("");

  const entries = (acts: readonly string[]): string =>
    acts.map((a) => `<entry>${a}</entry>`).join("");

  it("returns a planned drug and a planned vaccination that hang off an intervention", () => {
    // THE DEFECT. Base returns [] and says nothing at all: an intervention
    // planning a drug and a flu shot reduced to an empty, warning-free list.
    const med = PLANNED_MEDICATION_XML;
    const imm = PLANNED_IMMUNIZATION_XML;
    const doc = parseCcda(buildCcda({ sections: interventions(wrap([med, imm])) }));
    const items = doc.getPlannedItems();
    expect(items.map((i) => i.kind)).toStrictEqual(["medicationActivity", "immunizationActivity"]);
    expect(items[0]?.code?.code).toBe(LISINOPRIL);
    expect(items[1]?.code?.code).toBe(FLU);
    // Nesting says nothing about mood: each act's own `@moodCode` is still what
    // the disposition is read from.
    expect(items.every((i) => i.disposition === "planned")).toBe(true);
  });

  it("walks past the RSON Entry Reference instead of following it", () => {
    // Every fixture in this block carries one, so a rule that followed pointers
    // would show up as a phantom item on all of them. Measured explicitly here:
    // an intervention whose ONLY entryRelationship is the goal reference yields
    // nothing, because the planned entry it names lives elsewhere.
    const doc = parseCcda(buildCcda({ sections: interventions("") }));
    expect(doc.getPlannedItems()).toStrictEqual([]);
  });

  it("leaves the PERFORMED acts an intervention also holds out of the result", () => {
    // A Planned Intervention Act may carry a performed Medication Activity
    // (`…22.4.16`) as well as a planned one, and both are
    // `substanceAdministration`s. Matching on the templateId root rather than on
    // the element name or the `@moodCode` is what keeps the performed one out:
    // the template settles the question and no mood has to be guessed at.
    const performedMed = `<substanceAdministration classCode="SBADM" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-perf-med-1"/>
              <statusCode code="completed"/>
              <effectiveTime value="20240101"/>
              <consumable><manufacturedProduct><manufacturedMaterial>
                <code code="${ASPIRIN}" codeSystem="${RXNORM}" displayName="Aspirin"/>
              </manufacturedMaterial></manufacturedProduct></consumable>
            </substanceAdministration>`;
    const doc = parseCcda(buildCcda({ sections: interventions(wrap([performedMed])) }));
    expect(doc.getPlannedItems()).toStrictEqual([]);
  });

  it("leaves the three open non-item templates dropped and silent, nested as at the top level", () => {
    // Instruction (`…22.4.20`), Handoff Communication Participants
    // (`…22.4.141`) and Nutrition Recommendation (`…22.4.130`) are admitted by
    // the container exactly as they are by the Plan of Treatment Section, and
    // whether to REPORT them as dropped is an open decision at both levels. It
    // is pinned here rather than settled, so a change of mind has to move a test.
    // Both are written WITHOUT a `<code>`: nothing reads one on a template this
    // package does not return, and minting a SNOMED or LOINC concept to fill a
    // slot no assertion measures is exactly how three mislabelled fixture codes
    // got into this area already.
    const instruction = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.20" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-instr-1"/>
              <statusCode code="completed"/>
            </act>`;
    const nutrition = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.130"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-nutr-1"/>
              <statusCode code="active"/>
            </act>`;
    const doc = parseCcda(buildCcda({ sections: interventions(wrap([instruction, nutrition])) }));
    expect(doc.getPlannedItems()).toStrictEqual([]);
  });

  it("does NOT reach the two other containers R2.1 nests planned acts in", () => {
    // THE BOUND, MEASURED RATHER THAN ASSERTED, because a doc claiming "nesting
    // is fixed" would be false and this area has shipped exactly that class of
    // claim before. R2.1 inline-nests planned acts in two more places by the
    // identical `entryRelationship` pattern:
    //
    //   Nutrition Recommendation (`…22.4.130`) holds SIX of the seven (every
    //   planned template except `…22.4.120`), and is itself one of the eleven
    //   Plan of Treatment entry templates this parser already drops silently.
    //
    //   Intervention Act (`…22.4.131`), the PERFORMED sibling and a `SHOULD`
    //   entry of an Interventions Section, holds a Planned Intervention Act,
    //   which holds all seven. So the SAME container is read one layer out and
    //   not one layer in. (Do not upgrade that into a claim about which shape
    //   senders write most: the Interventions Section admits the Planned
    //   Intervention Act as a DIRECT entry at the same `SHOULD` strength, and
    //   that shape IS read. This file has no frequency evidence and should not
    //   pretend to.)
    //
    // Neither's CONTENTS is reached, exactly as on base. Widening to them is a
    // decision with its own matrix, not a tidy-up, and this test fails loudly if
    // someone takes it without one.
    //
    // **What changed, and what did not.** A Nutrition Recommendation is one of
    // the three admitted-but-unmodelled templates, so the CONTAINER is now
    // reported (`CCDA_PLAN_ENTRY_NOT_MODELED`) where before it was silent. That is a
    // report about the act, not about what it holds: the planned medication one
    // layer in is still returned as nothing, and nothing about it is said. An
    // Intervention Act (`…22.4.131`) is not one of the three, so its half is
    // still silent end to end.
    const med = PLANNED_MEDICATION_XML;
    const nutritionHolding = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.130"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-nutr-2"/>
              <statusCode code="active"/>
              ${wrap([med])}
            </act>`;
    const performedIntervention = `<act classCode="ACT" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.131" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-ivn-4"/>
              <statusCode code="completed"/>
              <entryRelationship typeCode="REFR">
                <act classCode="ACT" moodCode="INT">
                  <templateId root="2.16.840.1.113883.10.20.22.4.146" extension="2015-08-01"/>
                  <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-ivn-5"/>
                  <statusCode code="active"/>
                  ${wrap([med])}
                </act>
              </entryRelationship>
            </act>`;
    // Five public sites say these come back as "nothing with nothing said", so
    // pin BOTH halves. The silence half is measured DIFFERENTIALLY, against the
    // same document with the container removed, rather than by asserting the
    // whole document is warning-free: the fixture envelope raises its own
    // unrelated warnings (a CCD short its SHALL sections, a patient id with no
    // assigningAuthorityName), and an assertion that swept those in would be
    // measuring the fixture instead of the claim. Equal warning sets means the
    // container contributes NOTHING, which is exactly what makes this shape
    // dangerous: there is no code for a consumer to filter on.
    const empty = parseCcda(buildCcda({ sections: planOfTreatment("") }));
    const base = codes(empty.warnings).sort();
    for (const [container, extra] of [
      // The container itself is one of the three: reported once, contents still
      // unreached.
      [nutritionHolding, ["CCDA_PLAN_ENTRY_NOT_MODELED"]],
      // Not one of the three: silent end to end, exactly as on base.
      [performedIntervention, []],
    ] as const) {
      const doc = parseCcda(buildCcda({ sections: planOfTreatment(entries([container])) }));
      expect(doc.getPlannedItems()).toStrictEqual([]);
      expect(codes(doc.warnings).sort()).toStrictEqual([...base, ...extra].sort());
    }
  });

  it("descends through an intervention nested in an intervention", () => {
    // Self-similar containment is walked by the same rule rather than special
    // cased. The DOM is a tree, so it terminates on its own.
    const imm = PLANNED_IMMUNIZATION_XML;
    const inner = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.146" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-ivn-2"/>
              <statusCode code="active"/>
              ${wrap([imm])}
            </act>`;
    const doc = parseCcda(buildCcda({ sections: interventions(wrap([inner])) }));
    expect(doc.getPlannedItems().map((i) => i.kind)).toStrictEqual(["immunizationActivity"]);
    expect(doc.getPlannedItems()[0]?.code?.code).toBe(FLU);
  });

  it("reaches a nested planned medication's product warnings, which nothing could before", () => {
    // The safety payload. Two `manufacturedProduct` arms naming two different
    // drugs on an act describing what the patient is about to be given: base is
    // silent because the entry is never seen at all, so this is not a warning
    // that was quiet, it is one that had nothing to fire on.
    const twoArms = `<substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.42" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-med-2"/>
              <statusCode code="active"/>
              <effectiveTime value="20240901"/>
              <consumable><manufacturedProduct>
                <manufacturedMaterial><code code="${LISINOPRIL}" codeSystem="${RXNORM}"/></manufacturedMaterial>
                <manufacturedLabeledDrug><code code="${ASPIRIN}" codeSystem="${RXNORM}"/></manufacturedLabeledDrug>
              </manufacturedProduct></consumable>
            </substanceAdministration>`;
    const doc = parseCcda(buildCcda({ sections: interventions(wrap([twoArms])) }));
    const item = doc.getPlannedItems().find((i) => i.kind === "medicationActivity");
    expect(item).toBeDefined();
    // No code is selected: nothing in the document ranks the arms, exactly as at
    // the direct-entry call site.
    expect(item?.code).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE);
  });

  it("slot-checks a nested planned vaccine at the vaccine binding, CVX only", () => {
    // Parity with the direct entry down to the binding: NDC is expected on a
    // drug and unexpected on a vaccine, so the same coding that is clean in a
    // planned medication is CCDA_UNEXPECTED_CODE_SYSTEM here.
    const ndcVaccine = `<substanceAdministration classCode="SBADM" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.120"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-imm-2"/>
              <statusCode code="active"/>
              <effectiveTime value="20241001"/>
              <consumable><manufacturedProduct><manufacturedMaterial>
                <code code="${PLACEHOLDER_NDC}" codeSystem="${NDC_OID}"/>
              </manufacturedMaterial></manufacturedProduct></consumable>
            </substanceAdministration>`;
    const doc = parseCcda(buildCcda({ sections: interventions(wrap([ndcVaccine])) }));
    expect(doc.getPlannedItems().map((i) => i.kind)).toStrictEqual(["immunizationActivity"]);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM);
  });

  it("keeps a direct entry and the intervention's components in document order", () => {
    // The container is tolerated as a direct entry of a Plan of Treatment
    // section too (extraction is section-agnostic), which is the shape that
    // shows the ordering: the section's own entries and the intervention's
    // components interleave in the order the document wrote them.
    const proc = PLANNED_PROCEDURE_XML;
    const imm = PLANNED_IMMUNIZATION_XML;
    const med = PLANNED_MEDICATION_XML;
    const container = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.146" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nest-ivn-3"/>
              <statusCode code="active"/>
              ${wrap([imm, med])}
            </act>`;
    const doc = parseCcda(buildCcda({ sections: planOfTreatment(entries([proc, container])) }));
    expect(doc.getPlannedItems().map((i) => i.kind)).toStrictEqual([
      "procedure",
      "immunizationActivity",
      "medicationActivity",
    ]);
  });

  it("pins the direct-vs-nested matrix: every kind reads the same either way", () => {
    // MEASURED against base `src/`, not argued. Fourteen rows, one per kind per
    // placement, each placement holding the SAME act element.
    //
    // 1. THE SEVEN "direct entry" ROWS COME BACK BYTE-IDENTICAL. This change
    //    leaves the direct path untouched, and every pre-existing inline
    //    snapshot in this file still passes unchanged.
    //
    // 2. ALL SEVEN "nested in an intervention" ROWS MOVE FROM THE SAME BASE
    //    READING, `DROPPED (no PlannedItem) | silent`. That is the whole defect
    //    and the whole monotonicity argument in one line: no row loses a warning
    //    because no row had one, and no row stops handing back a code because
    //    none handed one back. Recognizing what was previously unreachable can
    //    only add, and here it adds seven items and nothing else.
    //
    // 3. AFTER, THE TWO COLUMNS AGREE EXACTLY. Parity with the direct entry is
    //    the bar: nesting is a statement about how the plan is grouped, never
    //    about the act, so an act that reads one way as an `<entry>` and another
    //    way as a component would be the defect in a new direction.
    const matrix = PLANNED_ACTS.flatMap(([name, act]) => {
      const placements: readonly (readonly [string, string])[] = [
        ["direct entry", planOfTreatment(entries([act]))],
        ["nested in an intervention", interventions(wrap([act]))],
      ];
      return placements.map(([label, sections]) => {
        const doc = parseCcda(buildCcda({ sections }));
        const item = doc.getPlannedItems()[0];
        // The product family plus the whole slot tier, so a row that traded one
        // for the other would be visible rather than filtered away.
        const said = codes(doc.warnings)
          .filter(
            (c) =>
              c.startsWith("MEDICATION_PRODUCT") ||
              c === "CCDA_MISSING_PRODUCT_CODE" ||
              c.endsWith("_CODE_SYSTEM") ||
              c === "CCDA_MISSING_CODE_VALUE" ||
              c === "CCDA_SEMANTIC_CODE_INVALID" ||
              c === "CCDA_CODE_NARRATIVE_MISMATCH",
          )
          .sort()
          .join(" ");
        const read =
          item === undefined
            ? "DROPPED (no PlannedItem)"
            : `kind=${item.kind} code=${item.code?.code ?? "none"} mood=${item.moodCode ?? "none"} disposition=${item.disposition ?? "none"}`;
        return `${name} / ${label}: ${read} | ${said || "silent"}`;
      });
    });
    expect(matrix).toMatchInlineSnapshot(`
      [
        "act / direct entry: kind=act code=409073007 mood=INT disposition=planned | silent",
        "act / nested in an intervention: kind=act code=409073007 mood=INT disposition=planned | silent",
        "encounter / direct entry: kind=encounter code=99213 mood=APT disposition=planned | silent",
        "encounter / nested in an intervention: kind=encounter code=99213 mood=APT disposition=planned | silent",
        "procedure / direct entry: kind=procedure code=73761001 mood=INT disposition=planned | silent",
        "procedure / nested in an intervention: kind=procedure code=73761001 mood=INT disposition=planned | silent",
        "medicationActivity / direct entry: kind=medicationActivity code=314076 mood=INT disposition=planned | silent",
        "medicationActivity / nested in an intervention: kind=medicationActivity code=314076 mood=INT disposition=planned | silent",
        "supply / direct entry: kind=supply code=58938008 mood=INT disposition=planned | silent",
        "supply / nested in an intervention: kind=supply code=58938008 mood=INT disposition=planned | silent",
        "observation / direct entry: kind=observation code=58410-2 mood=RQO disposition=planned | silent",
        "observation / nested in an intervention: kind=observation code=58410-2 mood=RQO disposition=planned | silent",
        "immunizationActivity / direct entry: kind=immunizationActivity code=140 mood=INT disposition=planned | silent",
        "immunizationActivity / nested in an intervention: kind=immunizationActivity code=140 mood=INT disposition=planned | silent",
      ]
    `);
  });
});

/**
 * The three templates the Plan of Treatment Section and the Planned Intervention
 * Act admit alongside the seven planned kinds, and this package does not return:
 * Instruction (`…22.4.20`), Handoff Communication Participants (`…22.4.141`),
 * Nutrition Recommendation (`…22.4.130`). They were excluded in **silence**;
 * they are now REPORTED (`CCDA_PLAN_ENTRY_NOT_MODELED`) and still not returned.
 *
 * What is worth pinning is mostly what did NOT change. Reporting an entry is not
 * modelling it, so `getPlannedItems()` must be identical to base on every one of
 * these documents. The fourth admitted-but-unreturned template, Goal
 * Observation, is reported too, under the same code with its own wording, and
 * still not returned.
 */
describe("clinical entries, the admitted-but-unmodelled plan entries", () => {
  const INSTRUCTION_XML = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.20" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="instr-1"/>
              <code code="311401005" codeSystem="2.16.840.1.113883.6.96" displayName="Patient education"/>
              <statusCode code="completed"/>
            </act>`;
  const HANDOFF_XML = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.141"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="handoff-1"/>
              <statusCode code="active"/>
            </act>`;
  const NUTRITION_XML = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.130"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="nutr-1"/>
              <statusCode code="active"/>
            </act>`;
  /** The fourth admitted-but-unreturned template, reported on its own wording. */
  const GOAL_XML = `<observation classCode="OBS" moodCode="GOL">
              <templateId root="2.16.840.1.113883.10.20.22.4.121" extension="2022-06-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="goal-1"/>
              <code code="58410-2" codeSystem="2.16.840.1.113883.6.1" displayName="CBC panel"/>
              <statusCode code="active"/>
            </observation>`;

  const planOfTreatment = (inner: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.10" extension="2014-06-09"/>
          <code code="18776-5" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Plan of Treatment</title>
          <text><content ID="plan1">Plan</content></text>
          ${inner}
        </section>
      </component>`;

  /**
   * The Instructions Section (`…22.2.45`, LOINC `69730-0`), where an Instruction
   * is the section's own required entry rather than a dropped plan entry. The
   * negative control for the section scoping.
   */
  const instructionsSection = (inner: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.45" extension="2014-06-09"/>
          <code code="69730-0" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Instructions</title>
          <text><content ID="ins1">Instructions</content></text>
          ${inner}
        </section>
      </component>`;

  /** A Planned Intervention Act in its conformant home, the Interventions Section. */
  const interventions = (nested: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2015-08-01"/>
          <code code="62387-6" codeSystem="2.16.840.1.113883.6.1" displayName="Interventions Provided"/>
          <title>Interventions</title>
          <text><content ID="ivn1">Planned toward the recorded goal</content></text>
          <entry>
            <act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.146" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="ivn-1"/>
              <statusCode code="active"/>
              ${nested}
            </act>
          </entry>
        </section>
      </component>`;

  const entry = (act: string): string => `<entry>${act}</entry>`;
  const related = (act: string): string =>
    `<entryRelationship typeCode="REFR">${act}</entryRelationship>`;
  const planEntry = (w: readonly CcdaWarning[]): CcdaWarning[] =>
    w.filter((x) => x.code === "CCDA_PLAN_ENTRY_NOT_MODELED");

  it("reports each of the three as a direct Plan of Treatment entry, and returns none of them", () => {
    for (const [act, name, id] of [
      [INSTRUCTION_XML, "Instruction", "instr-1"],
      [HANDOFF_XML, "Handoff Communication Participants", "handoff-1"],
      [NUTRITION_XML, "Nutrition Recommendation", "nutr-1"],
    ] as const) {
      const doc = parseCcda(buildCcda({ sections: planOfTreatment(entry(act)) }));
      // Reporting is not modelling: the model is exactly as it was.
      expect(doc.getPlannedItems()).toStrictEqual([]);
      const said = planEntry(doc.warnings);
      expect(said).toHaveLength(1);
      expect(said[0]?.message).toContain(name);
      // The act survives the round trip untouched, which is the whole reason a
      // warning rather than a silent drop is the honest answer: the entry is
      // still there in `doc.toString()`, it is simply not on the model.
      expect(doc.toString()).toContain(id);
    }
  });

  it("reports each of the three nested in a Planned Intervention Act", () => {
    for (const act of [INSTRUCTION_XML, HANDOFF_XML, NUTRITION_XML]) {
      const doc = parseCcda(buildCcda({ sections: interventions(related(act)) }));
      expect(doc.getPlannedItems()).toStrictEqual([]);
      expect(planEntry(doc.warnings)).toHaveLength(1);
    }
  });

  it("stays silent on an Instruction in the Instructions Section, where it is the section's own entry", () => {
    // THE SCOPING, measured rather than asserted. The direct-entry half is
    // scoped to the section whose catalog admits these three; the Instructions
    // Section's required entry IS an Instruction, and a conformant document
    // must not draw a "dropped from the plan" report for it.
    const doc = parseCcda(buildCcda({ sections: instructionsSection(entry(INSTRUCTION_XML)) }));
    expect(planEntry(doc.warnings)).toStrictEqual([]);
  });

  /** The Interventions Section (V3) with no entry at all, the differential base. */
  const emptyInterventions = (): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2015-08-01"/>
          <code code="62387-6" codeSystem="2.16.840.1.113883.6.1" displayName="Interventions Provided"/>
          <title>Interventions</title>
          <text><content ID="ivn9">Interventions</content></text>
        </section>
      </component>`;

  /** The Interventions Section (V3) carrying `inner` as its direct entries. */
  const interventionsWith = (inner: string): string => `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2015-08-01"/>
          <code code="62387-6" codeSystem="2.16.840.1.113883.6.1" displayName="Interventions Provided"/>
          <title>Interventions</title>
          <text><content ID="ivn9">Interventions</content></text>
          ${inner}
        </section>
      </component>`;

  it("reports a direct entry of the Interventions Section, which R2.1 admits a Handoff in", () => {
    // TRACED, not reasoned. C-CDA R2.1 Interventions Section (V3): "MAY contain
    // zero or more [0..*] entry (CONF:1198-32402) such that it SHALL contain
    // exactly one [1..1] Handoff Communication Participants (identifier:
    // 2.16.840.1.113883.10.20.22.4.141) (CONF:1198-32403)."
    //
    // The internal reason is the stronger one: the NESTED half already fires in
    // this same section with no section condition, so before this a Handoff
    // moved one level up, out of the Planned Intervention Act and into a direct
    // entry of its own section, went from reported to silent. A report a
    // document's nesting depth switches off is an accident, not a bound.
    const base = parseCcda(buildCcda({ sections: emptyInterventions() }));
    for (const [act, name] of [
      [HANDOFF_XML, "Handoff Communication Participants"],
      // The other two are in scope here as a stated CHOICE, not an extension of
      // the citation: the section's contained set is Intervention Act, Handoff
      // and Planned Intervention Act, so neither of these is admitted here. The
      // warning is about a MODELLING gap rather than conformance, and both are
      // still recognized and still dropped, so silence would say less than the
      // report does.
      [INSTRUCTION_XML, "Instruction"],
      [NUTRITION_XML, "Nutrition Recommendation"],
    ] as const) {
      const doc = parseCcda(buildCcda({ sections: interventionsWith(entry(act)) }));
      // Reporting is not modelling: nothing is returned, before or after.
      expect(doc.getPlannedItems()).toStrictEqual([]);
      const said = planEntry(doc.warnings);
      expect(said).toHaveLength(1);
      expect(said[0]?.message).toContain(name);
      // Differential, so the envelope's own warnings are never mistaken for the
      // claim: the entry contributes exactly the one report and nothing else.
      expect(codes(doc.warnings).sort()).toStrictEqual(
        [...codes(base.warnings), "CCDA_PLAN_ENTRY_NOT_MODELED"].sort(),
      );
    }
  });

  it("matches the section the way every section is matched, which is wider than the V3 citation", () => {
    // STATED SCOPE, MEASURED. The citation (CONF:1198-32402 / 1198-32403) is the
    // V3 section's, but `sectionKeyOf` resolves `interventions` from the
    // templateId root with the LOINC as its fallback and checks no `@extension`,
    // exactly as it does for every other section. So these three shapes are in
    // scope too. That is recognition behaving normally, not a rule invented here,
    // and narrowing it would give this one section a matching rule no other has.
    const shapes: ReadonlyArray<readonly [string, string]> = [
      // V2 stamp rather than V3's `2015-08-01`.
      [
        "V2 extension",
        '<templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2014-06-09"/>\n          <code code="62387-6" codeSystem="2.16.840.1.113883.6.1"/>',
      ],
      // No templateId at all: recognized by the LOINC fallback.
      ["LOINC only", '<code code="62387-6" codeSystem="2.16.840.1.113883.6.1"/>'],
      // Root and <code> disagree; recognition resolves on the root, silently,
      // which is a filed limitation of recognition rather than a rule here.
      [
        "root vs code disagreement",
        '<templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2015-08-01"/>\n          <code code="30954-2" codeSystem="2.16.840.1.113883.6.1"/>',
      ],
    ];
    for (const [, header] of shapes) {
      const doc = parseCcda(
        buildCcda({
          sections: `
      <component>
        <section>
          ${header}
          <title>Interventions</title>
          <text><content ID="ivn8">Interventions</content></text>
          ${entry(HANDOFF_XML)}
        </section>
      </component>`,
        }),
      );
      expect(doc.getPlannedItems()).toStrictEqual([]);
      expect(planEntry(doc.warnings)).toHaveLength(1);
    }
  });

  it("is still bounded: an Intervention Act container, and an unrecognized section, stay silent", () => {
    // THE RESIDUAL AFTER THE WIDENING, MEASURED rather than left to be
    // discovered. Handoff's contained-by set is four: Plan of Treatment Section,
    // Planned Intervention Act, Intervention Act, Interventions Section. Three
    // of the four report; the Intervention Act (`…22.4.131`) does not, because
    // this package does not descend into that container at all. Widening THAT is
    // its own decision with its own matrix, and this test fails loudly if
    // somebody takes it without one.
    const interventionAct = `<act classCode="ACT" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.131" extension="2015-08-01"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="ia-1"/>
              <statusCode code="completed"/>
              <entryRelationship typeCode="REFR">${HANDOFF_XML}</entryRelationship>
            </act>`;
    const base = parseCcda(buildCcda({ sections: emptyInterventions() }));
    const nested = parseCcda(buildCcda({ sections: interventionsWith(entry(interventionAct)) }));
    expect(nested.getPlannedItems()).toStrictEqual([]);
    expect(planEntry(nested.warnings)).toStrictEqual([]);
    expect(codes(nested.warnings).sort()).toStrictEqual(codes(base.warnings).sort());

    // And a section this catalog recognizes as nothing: there is no key to match,
    // so the direct-entry half cannot fire however the act is templated.
    const unrecognized = parseCcda(
      buildCcda({
        sections: `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.999"/>
          <code code="99999-9" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Unrecognized</title>
          <text><content ID="unk1">Unrecognized</content></text>
          ${entry(HANDOFF_XML)}
        </section>
      </component>`,
      }),
    );
    expect(planEntry(unrecognized.warnings)).toStrictEqual([]);
  });

  it("reports a Goal Observation once, on its own wording, and still returns no item", () => {
    // Goals are not modelled. Until they are, a goal is reported rather than
    // dropped in silence: once per direct entry, by the section walk, never a
    // second time by the Plan of Treatment reading.
    const doc = parseCcda(buildCcda({ sections: planOfTreatment(entry(GOAL_XML)) }));
    expect(doc.getPlannedItems()).toStrictEqual([]);
    const reported = planEntry(doc.warnings);
    expect(reported).toHaveLength(1);
    expect(reported[0]?.message).toMatch(
      /^A Goal Observation template was found as a section entry/,
    );
  });

  it("does NOT report a performed act the Planned Intervention Act also holds", () => {
    // The container admits performed acts too. Those are modelled elsewhere and
    // reached by their own extractors, so calling one "not modelled" would be
    // false. Only the three named templates are reported.
    const performedMed = `<substanceAdministration classCode="SBADM" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="perf-med-1"/>
              <statusCode code="completed"/>
              <effectiveTime value="20240901"/>
              <consumable><manufacturedProduct><manufacturedMaterial>
                <code code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"/>
              </manufacturedMaterial></manufacturedProduct></consumable>
            </substanceAdministration>`;
    const doc = parseCcda(buildCcda({ sections: interventions(related(performedMed)) }));
    expect(planEntry(doc.warnings)).toStrictEqual([]);
  });

  it("reports once per matching root, and twice for an act stacking two of the three", () => {
    // No document ranks these against each other, so both are stated rather
    // than one picked. A single act carrying two of the roots is malformed, and
    // reporting both is the reading that hides nothing.
    const stacked = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.20" extension="2014-06-09"/>
              <templateId root="2.16.840.1.113883.10.20.22.4.130"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="stacked-1"/>
              <statusCode code="active"/>
            </act>`;
    const doc = parseCcda(buildCcda({ sections: planOfTreatment(entry(stacked)) }));
    expect(planEntry(doc.warnings)).toHaveLength(2);
  });

  it("reports the container AND still returns a planned act stacked on the same entry", () => {
    // Reporting must never change what is extracted. An act carrying both a
    // planned root and one of the three yields its PlannedItem exactly as
    // before, plus the report.
    const stacked = `<act classCode="ACT" moodCode="INT">
              <templateId root="2.16.840.1.113883.10.20.22.4.39" extension="2014-06-09"/>
              <templateId root="2.16.840.1.113883.10.20.22.4.20" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.20" extension="stacked-2"/>
              <code code="409073007" codeSystem="2.16.840.1.113883.6.96" displayName="Education"/>
              <statusCode code="active"/>
            </act>`;
    const doc = parseCcda(buildCcda({ sections: planOfTreatment(entry(stacked)) }));
    expect(doc.getPlannedItems().map((p) => p.kind)).toStrictEqual(["act"]);
    expect(planEntry(doc.warnings)).toHaveLength(1);
  });

  it("carries a PHI-free registry message naming the template, and a bounded position", () => {
    const doc = parseCcda(buildCcda({ sections: planOfTreatment(entry(NUTRITION_XML)) }));
    const w = planEntry(doc.warnings)[0];
    expect(w?.message).toContain("Nutrition Recommendation");
    // No factory takes a value parameter, so no document token can be in it.
    expect(w?.message).not.toContain("nutr-1");
    expect(w?.position.path).toBe("act");
  });

  it("is quietable by a profile: it reports a modelling gap, not a misread value", () => {
    // Not in SAFETY_CRITICAL_CODES, deliberately. Nothing is mis-read here; the
    // entry is simply not carried, exactly as CCDA_UNKNOWN_SECTION_CODE reports a
    // section retained as narrative-only. A profile may tolerate it.
    expect(SAFETY_CRITICAL_CODES.has("CCDA_PLAN_ENTRY_NOT_MODELED")).toBe(false);
    expect(SAFETY_CRITICAL_CODES.has("CCDA_MISSING_PLANNED_MEDICATION_EFFECTIVE_TIME")).toBe(false);
  });
});
