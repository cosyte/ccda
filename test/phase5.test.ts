/**
 * Extraction tests for Procedures (with the safety-critical
 * performed-vs-planned `moodCode` split), Encounters, Social-History smoking
 * status, and the per-document-type required-section (SHALL) validation. Every
 * fixture is synthetic ("Jane Doe", fake OIDs), no realistic PHI, per the
 * repo's PHI-by-default rule.
 */

import { describe, expect, it } from "vitest";

import {
  parseCcda,
  CCDA_WARNING_CODES,
  missingRequiredSections,
  requiredSectionKeys,
  // The real builder, aliased: `buildCcda` in this file is the *fixture* raw-XML
  // assembler imported below, which is a different thing.
  buildCcda as buildRealCcda,
  type CcdaWarning,
  type DocumentType,
} from "../src/index.js";
import {
  buildCcda,
  DOC_TYPES,
  PROCEDURES_SECTION,
  PLANNED_PROCEDURE_SECTION,
  ENCOUNTERS_SECTION,
  SOCIAL_HISTORY_SECTION,
  SMOKING_UNKNOWN_SECTION,
  PROBLEMS_SECTION,
  MEDICATIONS_SECTION,
  ALLERGY_ENTRY_SECTION,
  RESULTS_SECTION,
  VITALS_SECTION,
  REASON_FOR_REFERRAL_SECTION,
} from "./__fixtures__/ccda.js";

function codes(warnings: readonly CcdaWarning[]): string[] {
  return warnings.map((w) => w.code);
}

/** The OID for a recognized document type's template (from the fixture table). */
function oidFor(key: string): string {
  const entry = DOC_TYPES.find((d) => d.key === key);
  if (entry === undefined) throw new Error(`no fixture OID for ${key}`);
  return entry.oid;
}

/** A minimal Procedures section carrying a bare procedure with no moodCode. */
const MINIMAL_PROCEDURE_SECTION = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.7.1" extension="2014-06-09"/>
          <code code="47519-4" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Procedures</title>
          <text>Procedures.</text>
          <entry>
            <procedure classCode="PROC">
              <templateId root="2.16.840.1.113883.10.20.22.4.14" extension="2014-06-09"/>
            </procedure>
          </entry>
        </section>
      </component>`;

/** A Procedures section carrying the non-altering `<act>` variant (…22.4.12). */
const PROCEDURE_ACT_SECTION = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.7.1" extension="2014-06-09"/>
          <code code="47519-4" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Procedures</title>
          <text>Dressing change.</text>
          <entry>
            <act classCode="ACT" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.12" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.9" extension="proc-act-1"/>
              <code code="34896006" codeSystem="2.16.840.1.113883.6.96" displayName="Wound dressing change"/>
              <statusCode code="completed"/>
            </act>
          </entry>
        </section>
      </component>`;

/** A Procedures section carrying the assessment `<observation>` variant (…22.4.13). */
const PROCEDURE_OBSERVATION_SECTION = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.7.1" extension="2014-06-09"/>
          <code code="47519-4" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Procedures</title>
          <text>Visual acuity.</text>
          <entry>
            <observation classCode="OBS" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.13" extension="2014-06-09"/>
              <id root="2.16.840.1.113883.19.5.99999.9" extension="proc-obs-1"/>
              <code code="36228007" codeSystem="2.16.840.1.113883.6.96" displayName="Ophthalmic examination"/>
              <statusCode code="completed"/>
              <value xsi:type="CD" code="260388006" codeSystem="2.16.840.1.113883.6.96" displayName="Normal"/>
            </observation>
          </entry>
        </section>
      </component>`;

/** A minimal Encounters section carrying a bare encounter (every field absent). */
const MINIMAL_ENCOUNTERS_SECTION = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.22.1" extension="2015-08-01"/>
          <code code="46240-8" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Encounters</title>
          <text>Encounters.</text>
          <entry>
            <encounter classCode="ENC" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.49" extension="2015-08-01"/>
            </encounter>
          </entry>
        </section>
      </component>`;

/** A Social History section whose smoking value falls outside the value set. */
const SMOKING_OFF_VALUESET_SECTION = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.17"/>
          <code code="29762-2" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Social History</title>
          <text>Smoking status.</text>
          <entry>
            <observation classCode="OBS" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.78" extension="2014-06-09"/>
              <code code="72166-2" codeSystem="2.16.840.1.113883.6.1"/>
              <statusCode code="completed"/>
              <value xsi:type="CD" code="999999999" codeSystem="2.16.840.1.113883.6.96" displayName="Bogus"/>
            </observation>
          </entry>
        </section>
      </component>`;

/** A Social History section whose smoking value is a nullFlavor (unknown). */
const SMOKING_NULLFLAVOR_SECTION = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.17"/>
          <code code="29762-2" codeSystem="2.16.840.1.113883.6.1"/>
          <title>Social History</title>
          <text>Smoking status not recorded.</text>
          <entry>
            <observation classCode="OBS" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.22.4.78" extension="2014-06-09"/>
              <code code="72166-2" codeSystem="2.16.840.1.113883.6.1"/>
              <statusCode code="completed"/>
              <value xsi:type="CD" nullFlavor="UNK"/>
            </observation>
          </entry>
        </section>
      </component>`;

describe("procedures, performed vs planned (moodCode)", () => {
  it("extracts a performed procedure (EVN) with code, status, time, narrative", () => {
    const doc = parseCcda(
      buildCcda({
        docTypeOid: oidFor("progressNote"),
        sections: PROCEDURES_SECTION,
        mrnAssigningAuthority: true,
      }),
    );
    const proc = doc.getProcedures()[0];
    expect(proc?.kind).toBe("procedure");
    expect(proc?.disposition).toBe("performed");
    expect(proc?.moodCode).toBe("EVN");
    expect(proc?.code?.code).toBe("80146002");
    expect(proc?.statusCode).toBe("completed");
    expect(proc?.effectiveTime?.value?.date).toBeInstanceOf(Date);
    expect(proc?.narrative).toBe("Appendectomy");
    expect(doc.warnings).toHaveLength(0);
  });

  it("classifies a planned procedure (INT) as planned, never performed", () => {
    const doc = parseCcda(buildCcda({ sections: PLANNED_PROCEDURE_SECTION }));
    const proc = doc.getProcedures()[0];
    expect(proc?.disposition).toBe("planned");
    expect(proc?.moodCode).toBe("INT");
  });

  it("flags a procedure with no moodCode as ambiguous, leaving disposition undefined", () => {
    const doc = parseCcda(buildCcda({ sections: MINIMAL_PROCEDURE_SECTION }));
    const proc = doc.getProcedures()[0];
    expect(proc?.disposition).toBeUndefined();
    expect(proc?.moodCode).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_PLANNED_VS_PERFORMED_AMBIGUOUS);
  });

  it("flags an unrecognized moodCode, leaving disposition undefined", () => {
    const xml = buildCcda({ sections: PROCEDURES_SECTION }).replace(
      '<procedure classCode="PROC" moodCode="EVN">',
      '<procedure classCode="PROC" moodCode="GOL">',
    );
    const doc = parseCcda(xml);
    const proc = doc.getProcedures()[0];
    expect(proc?.disposition).toBeUndefined();
    expect(proc?.moodCode).toBe("GOL");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_PROCEDURE_MOOD_UNEXPECTED);
  });

  it("extracts the non-altering act variant", () => {
    const doc = parseCcda(buildCcda({ sections: PROCEDURE_ACT_SECTION }));
    const proc = doc.getProcedures()[0];
    expect(proc?.kind).toBe("act");
    expect(proc?.code?.code).toBe("34896006");
    expect(proc?.disposition).toBe("performed");
  });

  it("extracts the assessment observation variant, reading its coded value", () => {
    const doc = parseCcda(buildCcda({ sections: PROCEDURE_OBSERVATION_SECTION }));
    const proc = doc.getProcedures()[0];
    expect(proc?.kind).toBe("observation");
    expect(proc?.value?.kind).toBe("coded");
    if (proc?.value?.kind === "coded") expect(proc.value.code.code).toBe("260388006");
  });

  it("models a negated procedure as negated, distinct from nullFlavor", () => {
    const xml = buildCcda({ sections: PROCEDURES_SECTION }).replace(
      '<procedure classCode="PROC" moodCode="EVN">',
      '<procedure classCode="PROC" moodCode="EVN" negationInd="true">',
    );
    const proc = parseCcda(xml).getProcedures()[0];
    expect(proc?.negated).toBe(true);
    expect(proc?.nullFlavor).toBeUndefined();
  });

  it("yields an empty procedures array for a document with no procedures", () => {
    expect(parseCcda(buildCcda()).getProcedures()).toEqual([]);
  });
});

describe("encounters, Tier-1 extraction", () => {
  it("extracts an Encounter Activity with type code, status, and visit period", () => {
    const doc = parseCcda(
      buildCcda({
        docTypeOid: oidFor("progressNote"),
        sections: ENCOUNTERS_SECTION,
        mrnAssigningAuthority: true,
      }),
    );
    const enc = doc.getEncounters()[0];
    expect(enc?.code?.code).toBe("99213");
    expect(enc?.statusCode).toBe("completed");
    expect(enc?.moodCode).toBe("EVN");
    expect(enc?.effectiveTime?.low?.date).toBeInstanceOf(Date);
    expect(enc?.narrative).toBe("Office outpatient visit");
    expect(doc.warnings).toHaveLength(0);
  });

  it("extracts a bare Encounter Activity with every optional field absent", () => {
    const enc = parseCcda(buildCcda({ sections: MINIMAL_ENCOUNTERS_SECTION })).getEncounters()[0];
    expect(enc?.code).toBeUndefined();
    expect(enc?.statusCode).toBeUndefined();
    expect(enc?.effectiveTime).toBeUndefined();
    expect(enc?.narrative).toBeUndefined();
  });

  it("yields an empty encounters array for a document with no encounters", () => {
    expect(parseCcda(buildCcda()).getEncounters()).toEqual([]);
  });
});

describe("social history, smoking status", () => {
  it("extracts a known smoking-status value, not flagged unknown", () => {
    const doc = parseCcda(
      buildCcda({
        docTypeOid: oidFor("progressNote"),
        sections: SOCIAL_HISTORY_SECTION,
        mrnAssigningAuthority: true,
      }),
    );
    const smk = doc.getSmokingStatus()[0];
    expect(smk?.value?.code).toBe("8517006");
    expect(smk?.unknown).toBe(false);
    expect(smk?.effectiveTime?.value?.date).toBeInstanceOf(Date);
    expect(smk?.narrative).toBe("Former smoker");
    expect(doc.warnings).toHaveLength(0);
  });

  it("marks an explicitly-unknown SNOMED concept as unknown and flags it", () => {
    const doc = parseCcda(buildCcda({ sections: SMOKING_UNKNOWN_SECTION }));
    const smk = doc.getSmokingStatus()[0];
    expect(smk?.unknown).toBe(true);
    expect(smk?.value?.code).toBe("266927001");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SMOKING_STATUS_UNKNOWN);
  });

  it("marks a nullFlavor value as unknown and flags it", () => {
    const doc = parseCcda(buildCcda({ sections: SMOKING_NULLFLAVOR_SECTION }));
    const smk = doc.getSmokingStatus()[0];
    expect(smk?.unknown).toBe(true);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SMOKING_STATUS_UNKNOWN);
  });

  it("flags a value outside the Current Smoking Status value set, not unknown", () => {
    const doc = parseCcda(buildCcda({ sections: SMOKING_OFF_VALUESET_SECTION }));
    const smk = doc.getSmokingStatus()[0];
    expect(smk?.unknown).toBe(false);
    expect(smk?.value?.code).toBe("999999999");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_SMOKING_STATUS_CODE_UNRECOGNIZED);
  });

  it("yields an empty smoking-status array for a document with no social history", () => {
    expect(parseCcda(buildCcda()).getSmokingStatus()).toEqual([]);
  });
});

describe("required-section (SHALL) validation", () => {
  it("flags each required section a CCD is missing", () => {
    // The default allergies fixture carries allergies + a nested problems
    // section, so a CCD is still missing medications + results.
    const doc = parseCcda(buildCcda());
    const missing = doc.warnings.filter(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING,
    );
    const messaged = missing.map((w) => w.message);
    expect(messaged.some((m) => m.includes("medications"))).toBe(true);
    expect(messaged.some((m) => m.includes("results"))).toBe(true);
    // allergies + problems are present, so neither is flagged.
    expect(messaged.some((m) => m.includes('"allergies"'))).toBe(false);
    expect(messaged.some((m) => m.includes('"problems"'))).toBe(false);
  });

  it("emits no required-section warning when every SHALL section is present", () => {
    // All SIX of the CCD's SHALL sections. Social History and Vital Signs are as
    // much SHALL as the other four (CONF:1198-30688 / -30690), so a composite
    // that omits them is NOT "every SHALL section present" and must still warn,
    // pinned below.
    const all = `${PROBLEMS_SECTION}${MEDICATIONS_SECTION}${ALLERGY_ENTRY_SECTION}${RESULTS_SECTION}${SOCIAL_HISTORY_SECTION}${VITALS_SECTION}`;
    const doc = parseCcda(buildCcda({ sections: all }));
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING);
  });

  it("does NOT assert the R2.1-scoped SHALL keys against an R1.1-origin CCD", () => {
    // The six CONF ids live in a Schematron rule whose context predicate is
    // `...22.1.2` AND `@extension='2015-08-01'`. They say nothing about a CCD
    // carrying the same root with no extension, which is exactly the document
    // that raises CCDA_TEMPLATE_EXTENSION_ABSENT. Asserting them there would be a
    // named clause applied outside its own scope, and CCDA_REQUIRED_SECTION_MISSING
    // is safety-critical, so no profile could tolerate the false positive.
    const four = `${ALLERGY_ENTRY_SECTION}${MEDICATIONS_SECTION}${PROBLEMS_SECTION}${RESULTS_SECTION}`;
    const doc = parseCcda(buildCcda({ extension: undefined, sections: four }));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING);
  });

  it("reads the R2.1 stamp existentially, so sibling ORDER cannot drop a SHALL warning", () => {
    // The Schematron context predicate is
    //   cda:ClinicalDocument[cda:templateId[@root='…22.1.2' and @extension='2015-08-01']]
    // which matches when ANY templateId carries both, in any order. A
    // first-match-wins read would drop socialHistory + vitalSigns on a document
    // that carries the bare root before the stamped one, purely on ordering, and
    // both are safety-critical. The dual-stamp shape is the ordinary
    // backward-compat form, so all four orderings are pinned here.
    const CCD = "2.16.840.1.113883.10.20.22.1.2";
    const tid = (ext?: string): string =>
      ext === undefined
        ? `<templateId root="${CCD}"/>`
        : `<templateId root="${CCD}" extension="${ext}"/>`;
    const scoped = (ids: string): string[] =>
      parseCcda(buildCcda({ rawTemplateIds: ids, sections: "" }))
        .warnings.filter((w) => w.code === CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING)
        .map((w) => w.message)
        .filter((m) => m.includes("socialHistory") || m.includes("vitalSigns"));

    expect(scoped(tid("2015-08-01"))).toHaveLength(2); // stamped only
    expect(scoped(tid() + tid("2015-08-01"))).toHaveLength(2); // bare FIRST, then stamped
    expect(scoped(tid("2015-08-01") + tid())).toHaveLength(2); // stamped first, then bare
    expect(scoped(tid())).toHaveLength(0); // bare only: correctly out of scope
  });

  it("scopes only the two NEW keys by version, never the pre-existing four", () => {
    // Narrowing the original four for an unstamped CCD would be as unsourced as
    // broadening them: there is no R1.1 Schematron in hand. An unstamped CCD is
    // therefore asserted exactly as it was before this table was traced.
    expect(requiredSectionKeys("ccd", { r21Stamped: false })).toEqual([
      "allergies",
      "medications",
      "problems",
      "results",
    ]);
    expect(requiredSectionKeys("ccd", { r21Stamped: true })).toEqual(requiredSectionKeys("ccd"));
    // An unstamped CCD missing the old four still warns for all four.
    const doc = parseCcda(buildCcda({ extension: undefined, sections: "" }));
    const missing = doc.warnings
      .filter((w) => w.code === CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING)
      .map((w) => w.message);
    expect(missing).toHaveLength(4);
    expect(missing.some((m) => m.includes("socialHistory"))).toBe(false);
    expect(missing.some((m) => m.includes("vitalSigns"))).toBe(false);
  });

  it("still warns for a CCD carrying only the old four-section set", () => {
    // The regression this locks: before the Schematron settled the set, this
    // composite counted as complete. It is not: a third-party CCD lacking Vital
    // Signs or Social History is non-conformant and the parser now says so.
    const four = `${PROBLEMS_SECTION}${MEDICATIONS_SECTION}${ALLERGY_ENTRY_SECTION}${RESULTS_SECTION}`;
    const doc = parseCcda(buildCcda({ sections: four }));
    const missing = doc.warnings
      .filter((w) => w.code === CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING)
      .map((w) => w.message);
    expect(missing.some((m) => m.includes("vitalSigns"))).toBe(true);
    expect(missing.some((m) => m.includes("socialHistory"))).toBe(true);
    expect(missing.some((m) => m.includes('"problems"'))).toBe(false);
    expect(missing.some((m) => m.includes('"results"'))).toBe(false);
  });

  it("asserts nothing for a document type with an empty SHALL table", () => {
    const doc = parseCcda(
      buildCcda({ docTypeOid: oidFor("progressNote"), sections: PROCEDURES_SECTION }),
    );
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING);
  });

  it("does not validate required sections for an unrecognized document type", () => {
    const doc = parseCcda(buildCcda({ docTypeOid: "1.2.3.4.5.6.7.8.9" }));
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING);
  });

  it("exposes the SHALL table via requiredSectionKeys", () => {
    // The CCD SHALL set is SIX sections, read off the normative C-CDA R2.1
    // Schematron's CCD (V3) errors rule: Allergies CONF:1198-30662, Medications
    // -30664, Problem -30666, Results -30670, Social History -30688, Vital Signs
    // -30690. Procedures (-30668) and Plan of Treatment (-30686) are SHOULD (they
    // live in the *warnings* rule), so neither belongs here.
    expect(requiredSectionKeys("ccd")).toEqual([
      "allergies",
      "medications",
      "problems",
      "results",
      "socialHistory",
      "vitalSigns",
    ]);
    expect(requiredSectionKeys("progressNote")).toEqual([]);
  });

  it("keeps the parser's CCD SHALL table in lockstep with what the builder emits", () => {
    // The defect this pins: `build-ccda.ts` named five SHALL sections (including
    // vitalSigns) while this table named four (excluding it), so `buildCcda`
    // always emitted Vital Signs while `parseCcda` stayed silent when a
    // third-party CCD lacked one. Both are now the Schematron's six. A freshly
    // built, entirely empty CCD must therefore draw no CCDA_REQUIRED_SECTION_MISSING.
    // Note the exact scope of that claim: it means the six keys are PRESENT in
    // this parser's catalog framing, NOT that the document would pass a
    // validator. It would not: the empty entries-required shells drop their `.1`
    // templates, so five of the six CONFs fail.
    // `buildCcda` returns an already-parsed CcdaDocument, so its `warnings` are
    // the parser's own reading of what the builder just emitted.
    const doc = buildRealCcda({ patient: { mrn: "M" } });
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING);
    for (const key of requiredSectionKeys("ccd")) {
      expect(doc.findSection(key)).toBeDefined();
    }
  });

  it("asserts Reason for Referral in the Referral Note SHALL set (CONF:1198-30925)", () => {
    // Slice 14 made the Reason for Referral Section a recognized catalog key;
    // the Referral Note document (…22.1.14) SHALL contain it per the normative
    // R2.1 Schematron, so the table now asserts it alongside the triad.
    expect(requiredSectionKeys("referralNote")).toEqual([
      "allergies",
      "medications",
      "problems",
      "reasonForReferral",
    ]);
  });

  it("flags a Referral Note that omits its SHALL Reason for Referral section", () => {
    // A Referral Note carrying the triad (problems + medications + allergies)
    // but no Reason for Referral is now non-conformant and warns for exactly
    // that section, not the triad, which is present.
    const triad = `${PROBLEMS_SECTION}${MEDICATIONS_SECTION}${ALLERGY_ENTRY_SECTION}`;
    const doc = parseCcda(buildCcda({ docTypeOid: oidFor("referralNote"), sections: triad }));
    const missing = doc.warnings
      .filter((w) => w.code === CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING)
      .map((w) => w.message);
    expect(missing.some((m) => m.includes("reasonForReferral"))).toBe(true);
    expect(missing.some((m) => m.includes('"allergies"'))).toBe(false);
    expect(missing.some((m) => m.includes('"medications"'))).toBe(false);
    expect(missing.some((m) => m.includes('"problems"'))).toBe(false);
  });

  it("emits no Reason for Referral warning when the Referral Note carries it", () => {
    const full = `${PROBLEMS_SECTION}${MEDICATIONS_SECTION}${ALLERGY_ENTRY_SECTION}${REASON_FOR_REFERRAL_SECTION}`;
    const doc = parseCcda(buildCcda({ docTypeOid: oidFor("referralNote"), sections: full }));
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING);
  });

  it("computes the absent subset via missingRequiredSections", () => {
    expect(missingRequiredSections("ccd", new Set(["allergies", "problems"]))).toEqual([
      "medications",
      "results",
      "socialHistory",
      "vitalSigns",
    ]);
    // The old four-key present-set is no longer complete: Social History and
    // Vital Signs are SHALL too (CONF:1198-30688 / -30690).
    expect(
      missingRequiredSections("ccd", new Set(["allergies", "medications", "problems", "results"])),
    ).toEqual(["socialHistory", "vitalSigns"]);
    expect(
      missingRequiredSections(
        "ccd",
        new Set(["allergies", "medications", "problems", "results", "socialHistory", "vitalSigns"]),
      ),
    ).toEqual([]);
  });

  it("validates every recognized document type without throwing", () => {
    for (const { key } of DOC_TYPES) {
      const doc = parseCcda(buildCcda({ docTypeOid: oidFor(key) }));
      expect(doc.documentType).toBe(key as DocumentType);
    }
  });
});
