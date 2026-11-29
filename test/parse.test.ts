import { describe, expect, it } from "vitest";

import {
  parseCcda,
  CcdaParseError,
  CCDA_WARNING_CODES,
  CCDA_FATAL_CODES,
  sectionForLoinc,
  sectionForTemplateRoot,
  type CcdaWarning,
} from "../src/index.js";
import { ALL_WARNING_MESSAGES } from "../src/parser/warnings.js";
import {
  buildCcda,
  DOC_TYPES,
  LOINC_ONLY_SECTION,
  POST_R21_STAMP,
  stampFixtures,
  TRIAD_SECTIONS,
  UNKNOWN_SECTION,
} from "./__fixtures__/ccda.js";

function codes(warnings: readonly CcdaWarning[]): string[] {
  return warnings.map((w) => w.code);
}

describe("parseCcda, document recognition", () => {
  it.each(DOC_TYPES)("recognizes the $key document type", ({ key, oid }) => {
    const doc = parseCcda(buildCcda({ docTypeOid: oid }));
    expect(doc.documentType).toBe(key);
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_UNKNOWN_DOCUMENT_TEMPLATE);
  });

  it("emits CCDA_MISSING_TEMPLATE_ID when the root carries no templateId", () => {
    const doc = parseCcda(buildCcda({ includeHeaderTemplate: false, includeDocTemplate: false }));
    expect(doc.documentType).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_TEMPLATE_ID);
  });

  it("emits CCDA_UNKNOWN_DOCUMENT_TEMPLATE for an unrecognized document OID", () => {
    const doc = parseCcda(buildCcda({ docTypeOid: "1.2.3.4.5", includeHeaderTemplate: false }));
    expect(doc.documentType).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_UNKNOWN_DOCUMENT_TEMPLATE);
  });

  it("emits CCDA_TEMPLATE_EXTENSION_ABSENT when the R2.1 stamp is missing", () => {
    const doc = parseCcda(buildCcda({ extension: undefined }));
    expect(doc.documentType).toBe("ccd");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT);
  });
});

/**
 * A stamp naming a release later than R2.1 is a different fact from no
 * stamp at all, and through `0.0.15` both drew `CCDA_TEMPLATE_EXTENSION_ABSENT`,
 * whose frozen message says the templateId carries no stamp and may pre-date
 * R2.1: false in both halves for a `2024-05-01` document.
 */
describe("parseCcda, the release stamp on the resolving templateId", () => {
  /** AC1: absent and unmodelled never share a code. */
  it("emits a code distinct from CCDA_TEMPLATE_EXTENSION_ABSENT for a non-R2.1 stamp", () => {
    const { r11Origin, postR21 } = stampFixtures();
    expect(codes(parseCcda(r11Origin).warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    );

    const later = codes(parseCcda(postR21).warnings);
    expect(later).toContain(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE);
    expect(later).not.toContain(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT);
    expect(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE).not.toBe(
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    );
  });

  /** AC6: exactly once, for that templateId, on a default parse. */
  it("emits the unmodelled-release warning exactly once for a 2024-05-01 CCD", () => {
    const doc = parseCcda(stampFixtures().postR21);
    expect(doc.documentType).toBe("ccd");
    const stampWarnings = doc.warnings.filter(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
    );
    expect(stampWarnings).toHaveLength(1);
    // It names the matched document-type root, exactly as its sibling does.
    expect(stampWarnings[0]?.position.templateId).toBe("2.16.840.1.113883.10.20.22.1.2");
    expect(codes(doc.warnings)).not.toContain(CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT);
  });

  /** AC2: the reported stamp is a package literal, never the document's bytes. */
  it("names the stamp from the package's own closed table, and names none otherwise", () => {
    const known = parseCcda(stampFixtures().postR21).warnings.find(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
    );
    expect(known?.message).toContain(POST_R21_STAMP);
    expect(known?.message).toContain("R3.0 or later");
    expect(ALL_WARNING_MESSAGES.has(known?.message ?? "")).toBe(true);

    // A stamp-shaped value this package does not own: the message names no
    // stamp at all rather than echoing the document's.
    const foreign = parseCcda(buildCcda({ extension: "1999-12-31" })).warnings.find(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
    );
    expect(foreign?.message).toBeDefined();
    expect(foreign?.message).not.toContain("1999-12-31");
    expect(ALL_WARNING_MESSAGES.has(foreign?.message ?? "")).toBe(true);
  });

  /** AC5: still lenient. A stamp is a warning, never a refusal or a fatal. */
  it("parses a post-R2.1 document leniently, refusing nothing", () => {
    const xml = buildCcda({ extension: POST_R21_STAMP, sections: TRIAD_SECTIONS });
    expect(() => parseCcda(xml)).not.toThrow();
    const doc = parseCcda(xml);
    expect(doc.documentType).toBe("ccd");
    expect(doc.getPatient()?.name?.family).toBe("Doe");
    expect(doc.getProblems().length).toBeGreaterThan(0);
    expect(doc.getMedications().length).toBeGreaterThan(0);
    expect(doc.getAllergies().length).toBeGreaterThan(0);
    // Every diagnostic it draws is a Tier-2 warning; none is a fatal code.
    for (const w of doc.warnings) {
      expect(Object.values(CCDA_FATAL_CODES)).not.toContain(w.code);
    }
    // The open-template rule: an element the IG does not prohibit is still
    // carried, on a post-R2.1 stamp exactly as on an R2.1 one.
    const withExtra = parseCcda(
      buildCcda({
        extension: POST_R21_STAMP,
        sections: `${TRIAD_SECTIONS}${LOINC_ONLY_SECTION}${UNKNOWN_SECTION}`,
      }),
    );
    expect(withExtra.allSections().length).toBeGreaterThan(3);
  });

  /** AC12: the clinical reading does not move with the stamp. */
  it("reads a 2024-05-01 document exactly as it reads the 2015-08-01 one", () => {
    const { r21, postR21 } = stampFixtures(TRIAD_SECTIONS);
    const a = parseCcda(r21);
    const b = parseCcda(postR21);

    // Same patient, same framing, same entries, same values.
    expect(JSON.stringify(b.getPatient())).toBe(JSON.stringify(a.getPatient()));
    expect(b.getMrn()).toBe(a.getMrn());
    expect(b.allSections().map((s) => s.key)).toEqual(a.allSections().map((s) => s.key));
    expect(JSON.stringify(b.getProblems())).toBe(JSON.stringify(a.getProblems()));
    expect(JSON.stringify(b.getMedications())).toBe(JSON.stringify(a.getMedications()));
    expect(JSON.stringify(b.getAllergies())).toBe(JSON.stringify(a.getAllergies()));
    expect(JSON.stringify(b.header)).toBe(JSON.stringify(a.header));

    // Same re-serialized output. The serializer is byte-faithful, so the one
    // difference it MUST carry through is the stamp the two documents differ by;
    // normalize exactly that and nothing else may remain.
    expect(b.toString()).toBe(postR21);
    expect(b.toString().split(POST_R21_STAMP).join("2015-08-01")).toBe(a.toString());

    // The two differ in the stamp diagnostic and the required-section verdict,
    // and in nothing else.
    const stampAndVerdict = new Set<string>([
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
      CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
      CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING,
      CCDA_WARNING_CODES.CCDA_REQUIRED_SECTIONS_NOT_EVALUATED,
    ]);
    const other = (doc: typeof a): string[] =>
      codes(doc.warnings).filter((c) => !stampAndVerdict.has(c));
    expect(other(b)).toEqual(other(a));
  });
});

describe("parseCcda, header + patient", () => {
  it("extracts document identity fields", () => {
    const doc = parseCcda(buildCcda());
    expect(doc.header.documentId?.extension).toBe("DOC123");
    expect(doc.header.code?.code).toBe("34133-9");
    expect(doc.header.title).toBe("Synthetic Test Document");
    expect(doc.header.effectiveTime?.date).toBeInstanceOf(Date);
    expect(doc.header.confidentialityCode?.code).toBe("N");
    expect(doc.header.languageCode).toBe("en-US");
  });

  it("extracts the patient name parts and demographics", () => {
    const patient = parseCcda(buildCcda()).getPatient();
    expect(patient?.name?.given).toEqual(["Jane", "Q"]);
    expect(patient?.name?.family).toBe("Doe");
    expect(patient?.name?.prefix).toEqual(["Ms"]);
    expect(patient?.name?.suffix).toEqual(["Jr"]);
    expect(patient?.genderCode?.code).toBe("F");
    expect(patient?.birthTime?.date).toBeInstanceOf(Date);
    expect(patient?.maritalStatusCode?.code).toBe("M");
    expect(patient?.raceCode?.code).toBe("2106-3");
    expect(patient?.ethnicGroupCode?.code).toBe("2186-5");
  });

  it("selects the MRN from the first patientRole id", () => {
    expect(parseCcda(buildCcda({ mrnExtension: "MRN001" })).getMrn()).toBe("MRN001");
  });

  it("returns undefined MRN when the id carries no extension", () => {
    const doc = parseCcda(buildCcda({ mrnExtension: undefined }));
    expect(doc.getMrn()).toBeUndefined();
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MISSING_ASSIGNING_AUTHORITY);
  });

  it("emits CCDA_MULTIPLE_RECORD_TARGETS when more than one record target is present", () => {
    const doc = parseCcda(buildCcda({ recordTargets: 2 }));
    expect(doc.header.recordTargets.length).toBe(2);
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MULTIPLE_RECORD_TARGETS);
  });

  it("tolerates an invalid administrativeGenderCode nullFlavor", () => {
    const doc = parseCcda(buildCcda({ genderNullFlavor: "BOGUS" }));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_INVALID_NULL_FLAVOR);
    expect(doc.getPatient()?.genderCode?.nullFlavor).toBe("BOGUS");
  });

  it("flags a malformed effective time", () => {
    const doc = parseCcda(buildCcda().replace('value="20240101120000-0500"', 'value="not-a-date"'));
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MALFORMED_DATETIME);
    expect(doc.header.effectiveTime?.date).toBeUndefined();
    expect(doc.header.effectiveTime?.raw).toBe("not-a-date");
  });
});

describe("parseCcda, sections", () => {
  it("frames a templateId-recognized section and its subsection", () => {
    const doc = parseCcda(buildCcda());
    const allergies = doc.findSection("allergies");
    expect(allergies?.recognizedBy).toBe("templateId");
    expect(allergies?.narrativeText).toContain("No known allergies");
    expect(allergies?.narrativeById.get("a1")).toBe("penicillin note");
    expect(doc.findSection("problems")?.recognizedBy).toBe("templateId");
    expect(doc.allSections().length).toBe(2);
  });

  it("falls back to LOINC recognition and warns", () => {
    const doc = parseCcda(buildCcda({ sections: LOINC_ONLY_SECTION }));
    expect(doc.findSection("problems")?.recognizedBy).toBe("loinc");
    expect(codes(doc.warnings)).toContain(
      CCDA_WARNING_CODES.CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK,
    );
  });

  it("retains an unrecognized section as narrative-only and warns", () => {
    const doc = parseCcda(buildCcda({ sections: UNKNOWN_SECTION }));
    expect(doc.sections[0]?.key).toBeUndefined();
    expect(doc.sections[0]?.narrativeText).toBe("Unknown content.");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_UNKNOWN_SECTION_CODE);
  });
});

describe("parseCcda, the Interventions Section joins the catalog", () => {
  /**
   * An Interventions Section (`…21.2.3`, LOINC `62387-6`), with each recognition
   * signal independently switchable so the matrix below can vary one at a time.
   * `entry` defaults to the section's own conformant content, a Planned
   * Intervention Act (`…22.4.146`); the misplacement rows swap in an act whose
   * home section is elsewhere.
   */
  const interventionsSection = (opts: {
    readonly templateExtension?: string | null;
    readonly withTemplate?: boolean;
    readonly loinc?: string;
    readonly entry?: string;
  }): string => {
    const version = opts.templateExtension === undefined ? "2015-08-01" : opts.templateExtension;
    const ext = version === null ? "" : ` extension="${version}"`;
    const tid =
      opts.withTemplate === false
        ? ""
        : `<templateId root="2.16.840.1.113883.10.20.21.2.3"${ext}/>`;
    const entry =
      opts.entry ??
      `<act classCode="ACT" moodCode="INT">
             <templateId root="2.16.840.1.113883.10.20.22.4.146" extension="2015-08-01"/>
             <statusCode code="active"/>
           </act>`;
    return `
      <component>
        <section>
          ${tid}
          <code code="${opts.loinc ?? "62387-6"}" codeSystem="2.16.840.1.113883.6.1" displayName="Interventions Provided"/>
          <title>Interventions</title>
          <text><content ID="ivn1">Planned toward the recorded goal</content></text>
          <entry>${entry}</entry>
        </section>
      </component>`;
  };

  /** A Planned Act (`…22.4.39`), whose home section is the Plan of Treatment. */
  const plannedAct = `<act classCode="ACT" moodCode="INT">
             <templateId root="2.16.840.1.113883.10.20.22.4.39" extension="2014-06-09"/>
             <code code="409073007" codeSystem="2.16.840.1.113883.6.96" displayName="Education"/>
             <statusCode code="active"/>
           </act>`;

  /**
   * A section stamped with BOTH `…21.2.3` and a second root this catalog already
   * recognized, in a caller-chosen order. Double-stamping is ordinary in the
   * wild (an R1.1 root kept beside an R2.1 one, vendor extras), and it is the
   * one shape where adding a root can *move* a document that base already
   * recognized: `recognize()` returns on the FIRST matching `templateId`, so
   * before this change a foreign root always won by default, and now order
   * decides. Both orders are pinned.
   */
  const doubleStamped = (first: "interventions" | "foreign", loinc = "18776-5"): string => {
    const interventions = `<templateId root="2.16.840.1.113883.10.20.21.2.3" extension="2015-08-01"/>`;
    // Plan of Treatment (`…22.2.10`), a section already in the catalog.
    const foreign = `<templateId root="2.16.840.1.113883.10.20.22.2.10" extension="2014-06-09"/>`;
    const stamps =
      first === "interventions" ? `${interventions}${foreign}` : `${foreign}${interventions}`;
    return `
      <component>
        <section>
          ${stamps}
          <code code="${loinc}" codeSystem="2.16.840.1.113883.6.1" displayName="Plan of Treatment"/>
          <title>Plan of Treatment</title>
          <text>Planned care.</text>
        </section>
      </component>`;
  };

  /**
   * A Results Section, whose root `…22.2.3` differs from the Interventions
   * Section's `…21.2.3` by exactly one arc. It is the control that rules out the
   * confusion the new entry is most exposed to, so it carries the OID rather
   * than relying on a LOINC fallback.
   */
  const resultsSection = `
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.22.2.3" extension="2015-08-01"/>
          <code code="30954-2" codeSystem="2.16.840.1.113883.6.1" displayName="Results"/>
          <title>Results</title>
          <text>No results recorded.</text>
        </section>
      </component>`;

  it("pins the section-framing matrix: what is recognized, and what is said about it", () => {
    // MEASURED against base `src/` (f653606), not argued: this exact matrix was
    // run against base, then against the change, and the two readings diffed.
    // The catalog gained one entry, so the only honest question is which
    // documents move and in which direction. Base read, in full (every row also
    // carries the fixture's own constant `CCDA_MISSING_ASSIGNING_AUTHORITY`, and
    // `RSM` abbreviates `CCDA_REQUIRED_SECTION_MISSING`):
    //
    // READ THE ROWS BELOW AS THEY WERE MEASURED, THEN APPLY ONE UNIFORM DELTA.
    // The `RSM(...)` shorthand below is the *historical* base reading and is left
    // exactly as measured. Since then the CCD SHALL set was settled against the
    // normative R2.1 Schematron and grew from four sections to six, so EVERY row
    // in this matrix additionally and uniformly carries
    // `RSM(socialHistory)` + `RSM(vitalSigns)` -- none of these documents has
    // either section. That is a constant added to every row, exactly like the
    // fixture's own `CCDA_MISSING_ASSIGNING_AUTHORITY`, so it shifts no row relative
    // to another and leaves all four classes of move below intact. The snapshot
    // is the authority on the literal current strings.
    //
    //   rows 1-4, 6, 7  key=none by=none        | RSM(a,m,p,r) CCDA_UNKNOWN_SECTION_CODE
    //   row 5           key=problems by=loinc   | RSM(a,m,r)   CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK
    //   rows 8, 9, 10   key=planOfTreatment     | RSM(a,m,p,r)
    //   row 11          key=none by=none        | RSM(a,m,p,r) CCDA_UNKNOWN_SECTION_CODE
    //   row 12          key=problems by=loinc   | RSM(a,m,r)   CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK
    //   row 13          key=results by=templateId | RSM(a,m,p)
    //
    // THERE ARE FOUR CLASSES OF MOVE, NOT TWO. An earlier cut of this test
    // claimed two, because `said` filtered to `SECTION_*` + `CCDA_UNKNOWN_SECTION_CODE`
    // and the shape set had no double-stamped section. Both holes are closed
    // above: nothing is filtered, and rows 8-10 exist.
    //
    // 1. `CCDA_UNKNOWN_SECTION_CODE` IS WITHDRAWN (rows 1-4, 6, 7). For a section
    //    resolving to nothing else, base had no root matching `…21.2.3` and
    //    `sectionForLoinc("62387-6")` was `undefined`, so it always fell through
    //    to the unknown-code branch. NOTE THE PRECISE SCOPE: this is NOT "every
    //    document carrying `62387-6` drew it". Row 10 is the counterexample and
    //    is in the matrix for that reason -- a section carrying `62387-6`
    //    alongside some other recognized root resolved on that other root and
    //    was silent at base, because `recognize()` returns on the first matching
    //    `templateId` and never reaches the code branch.
    //
    // 2. ROW 5: `CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK` STANDS DOWN, AND IT NEEDS
    //    ITS OWN ARGUMENT, because unlike the above it is a warning base fired
    //    on a document base ALSO recognized. A section carrying the Interventions
    //    templateId under a Problems `<code>` was framed by base as
    //    `key=problems`, off the LOINC fallback, because the root matched
    //    nothing. It now matches, so recognition resolves on the PRIMARY path
    //    and the fallback is not taken. `CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK` says
    //    "no recognized templateId was present, the code was used instead";
    //    after this change that sentence is simply false about this document, so
    //    emitting it would be a warning misdescribing what it is about. This is
    //    a subject correction of the same kind the planned-medication change
    //    made, not a signal traded away -- and the reading it replaces was the
    //    worse one: base handed back an Interventions Section framed as a
    //    patient's Problems list.
    //
    // 3. ROW 5 ALSO GAINS `CCDA_REQUIRED_SECTION_MISSING(problems)`, AND THIS IS THE
    //    MOVE THE OLD FILTER HID. `validateRequiredSections` builds `presentKeys`
    //    from the very `key` the catalog assigns, so re-framing this section from
    //    `problems` to `interventions` means the CCD's SHALL Problems section is
    //    now correctly reported absent. It is safety-critical (`profiles/safety.ts`,
    //    "Conformance floor") and unquietable under every profile, so it is a
    //    louder document, not a quieter one. It is also the compensating signal
    //    that makes point 2 sound: the fallback warning stands down, and a
    //    strictly more specific warning takes its place saying the document has
    //    no Problems section at all -- which is true, and is what a consumer
    //    branching on `findSection("problems")` needs to hear.
    //
    // 4. ROW 8: RECOGNITION FLIPS ON A DOUBLE-STAMPED SECTION, AND ORDER DECIDES.
    //    `recognize()` returns on the first matching `templateId`. At base
    //    `…21.2.3` matched nothing, so a foreign root always won; now whichever
    //    root appears first wins. Row 8 (Interventions stamped first) moves
    //    `planOfTreatment` -> `interventions`; row 9 (the same two roots, other
    //    order) does not move. This is the one shape where this change alters a
    //    document base already recognized, and a consumer calling
    //    `findSection("planOfTreatment")` on row 8's document now gets
    //    `undefined`. It is inherent to first-match recognition rather than new
    //    here, it is not silent (the section is still framed and its narrative
    //    retained), and no clinical fact is lost because `extractClinical` runs
    //    every extractor on every section regardless of `key`. Pinned in both
    //    orders so a future reordering of `SECTION_CATALOG` cannot change it
    //    unnoticed.
    //
    // 5. EVERYTHING ELSE IS BYTE-IDENTICAL. Rows 11, 12 and 13 do not move. Row
    //    13 is the one that matters: a Results section's root `…22.2.3` differs
    //    from Interventions' `…21.2.3` by a single arc, and it still resolves to
    //    `results`, which is what rules out a collision with the OID this entry
    //    is most confusable with.
    //
    // 6. THE LAST MOVE IS A PURE GAIN.
    //    `CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK` on row 4 replaces the unknown-code
    //    warning on the code-only shape: the section is still reported as
    //    deviating, now as the narrower and truer fact. And
    //    `CCDA_SECTION_PLACEMENT_SUSPECT` on row 7 fires where base was silent,
    //    because `flagMisplacedEntries` returns early on an unrecognized section
    //    -- recognizing the section is what makes a misplaced entry inside it
    //    visible at all. A Planned Act is not an entry the Interventions Section
    //    admits. Its conformant entries (rows 1-3, 5, 6) are `…22.4.146` and
    //    `…22.4.131`, which are in no home-section map, so they stay silent.
    const shapes: readonly (readonly [string, string])[] = [
      ["V3 stamp + LOINC (conformant)", interventionsSection({})],
      ["V2 stamp (2014-06-09)", interventionsSection({ templateExtension: "2014-06-09" })],
      ["unversioned root (R1.1)", interventionsSection({ templateExtension: null })],
      ["LOINC only, no templateId", interventionsSection({ withTemplate: false })],
      ["templateId + a wrong section code", interventionsSection({ loinc: "11450-4" })],
      ["conformant entry (Planned Intervention Act)", interventionsSection({})],
      ["misplaced entry (a Planned Act)", interventionsSection({ entry: plannedAct })],
      ["double-stamped, Interventions first", doubleStamped("interventions")],
      ["double-stamped, Plan of Treatment first", doubleStamped("foreign")],
      ["double-stamped, foreign root + 62387-6", doubleStamped("foreign", "62387-6")],
      ["control: unrecognized LOINC", UNKNOWN_SECTION],
      ["control: Problems by LOINC fallback", LOINC_ONLY_SECTION],
      ["control: Results (…22.2.3, one arc away)", resultsSection],
    ];
    // NOTHING IS FILTERED OUT OF `said`. An earlier cut of this matrix kept only
    // `SECTION_*` and `CCDA_UNKNOWN_SECTION_CODE`, which structurally could not see
    // `CCDA_REQUIRED_SECTION_MISSING` -- a safety-critical code (`profiles/safety.ts`,
    // "Conformance floor") that this change genuinely moves, because
    // `validateRequiredSections` builds `presentKeys` from the very `key` the
    // catalog now assigns. A filtered projection cannot support a monotonicity
    // claim: it can only confirm the codes someone already thought of. Every
    // code the document raises is snapshotted here.
    // `CCDA_REQUIRED_SECTION_MISSING` is emitted once per absent SHALL section, so
    // the bare code would repeat and say nothing about WHICH section went
    // missing, which is the entire content of the move. The key is carried in
    // the message; it is surfaced here so a row that loses `problems` reads as
    // losing `problems`.
    const say = (w: CcdaWarning): string => {
      if (w.code !== CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING) return w.code;
      return `${w.code}(${/requires a "([^"]+)" section/.exec(w.message)?.[1] ?? "?"})`;
    };
    const matrix = shapes.map(([name, sections]) => {
      const doc = parseCcda(buildCcda({ sections }));
      const section = doc.sections[0];
      const said = doc.warnings.map(say).sort().join(" ");
      const read = `key=${section?.key ?? "none"} by=${section?.recognizedBy ?? "none"}`;
      return `${name}: ${read} | ${said || "silent"}`;
    });
    expect(matrix).toMatchInlineSnapshot(`
      [
        "V3 stamp + LOINC (conformant): key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "V2 stamp (2014-06-09): key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "unversioned root (R1.1): key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "LOINC only, no templateId: key=interventions by=loinc | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns) CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK",
        "templateId + a wrong section code: key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "conformant entry (Planned Intervention Act): key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "misplaced entry (a Planned Act): key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns) CCDA_SECTION_PLACEMENT_SUSPECT",
        "double-stamped, Interventions first: key=interventions by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "double-stamped, Plan of Treatment first: key=planOfTreatment by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "double-stamped, foreign root + 62387-6: key=planOfTreatment by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
        "control: unrecognized LOINC: key=none by=none | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns) CCDA_UNKNOWN_SECTION_CODE",
        "control: Problems by LOINC fallback: key=problems by=loinc | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(results) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns) CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK",
        "control: Results (…22.2.3, one arc away): key=results by=templateId | CCDA_MISSING_ASSIGNING_AUTHORITY CCDA_REQUIRED_SECTION_MISSING(allergies) CCDA_REQUIRED_SECTION_MISSING(medications) CCDA_REQUIRED_SECTION_MISSING(problems) CCDA_REQUIRED_SECTION_MISSING(socialHistory) CCDA_REQUIRED_SECTION_MISSING(vitalSigns)",
      ]
    `);
  });

  it("resolves the section through both recognition surfaces", () => {
    // The public tables, checked directly rather than only through a parse, so a
    // consumer branching on `sectionForLoinc("62387-6")` is covered too.
    expect(sectionForTemplateRoot("2.16.840.1.113883.10.20.21.2.3")?.key).toBe("interventions");
    expect(sectionForLoinc("62387-6")?.key).toBe("interventions");
    // The near-miss OID this one is genuinely confusable with stays Results.
    expect(sectionForTemplateRoot("2.16.840.1.113883.10.20.22.2.3")?.key).toBe("results");
    // There is no entries-REQUIRED sibling root: Interventions has exactly one.
    // (In C-CDA the base root is the entries-optional variant and the `.1`
    // sibling is the entries-required one, as with Allergies …22.2.6/.6.1.)
    expect(sectionForTemplateRoot("2.16.840.1.113883.10.20.21.2.3.1")).toBeUndefined();
  });
});

describe("parseCcda, unstructured documents", () => {
  it("captures nonXMLBody content without decoding base64", () => {
    const doc = parseCcda(buildCcda({ docTypeOid: DOC_TYPES[10]?.oid, nonXmlBody: true }));
    expect(doc.documentType).toBe("unstructuredDocument");
    expect(doc.sections.length).toBe(0);
    expect(doc.nonXmlBody?.representation).toBe("B64");
    expect(doc.nonXmlBody?.value).toBe("SGVsbG8gV29ybGQ=");
  });
});

describe("parseCcda, encoding", () => {
  it("strips a leading BOM and warns", () => {
    const doc = parseCcda(buildCcda({ withBom: true }));
    expect(doc.documentType).toBe("ccd");
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_ENCODING_BOM_STRIPPED);
  });
});

describe("parseCcda, strict mode", () => {
  it("escalates the first Tier-2 warning to a thrown CcdaParseError", () => {
    expect(() => parseCcda(buildCcda({ recordTargets: 2 }), { strict: true })).toThrow(
      CcdaParseError,
    );
  });

  it("forwards warnings to onWarning in lenient mode", () => {
    const seen: string[] = [];
    parseCcda(buildCcda({ recordTargets: 2 }), { onWarning: (w) => seen.push(w.code) });
    expect(seen).toContain(CCDA_WARNING_CODES.CCDA_MULTIPLE_RECORD_TARGETS);
  });

  it("contains a throwing onWarning handler instead of aborting the parse", () => {
    const doc = parseCcda(buildCcda({ recordTargets: 2 }), {
      onWarning: () => {
        throw new Error("noisy handler");
      },
    });
    expect(codes(doc.warnings)).toContain(CCDA_WARNING_CODES.CCDA_MULTIPLE_RECORD_TARGETS);
  });
});

describe("parseCcda, fatal errors", () => {
  it("rejects a declared DTD/DOCTYPE", () => {
    const xml = `<?xml version="1.0"?>\n<!DOCTYPE foo>\n${buildCcda({ xmlDecl: false })}`;
    expect(() => parseCcda(xml)).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_XXE_OR_DTD_PRESENT }),
    );
  });

  it("rejects input over the size cap", () => {
    expect(() => parseCcda(buildCcda(), { limits: { maxInputBytes: 10 } })).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_INPUT_SIZE_LIMIT_EXCEEDED }),
    );
  });

  it("rejects nesting beyond the depth cap", () => {
    expect(() => parseCcda(buildCcda(), { limits: { maxDepth: 2 } })).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED }),
    );
  });

  it("rejects more elements than the node-count cap", () => {
    expect(() => parseCcda(buildCcda(), { limits: { maxNodeCount: 5 } })).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_NODE_COUNT_LIMIT_EXCEEDED }),
    );
  });

  it("rejects empty input", () => {
    expect(() => parseCcda("")).toThrow(CcdaParseError);
    expect(() => parseCcda("   ")).toThrow(CcdaParseError);
  });

  it("rejects malformed XML", () => {
    expect(() => parseCcda("<ClinicalDocument><unclosed></ClinicalDocument>")).toThrow(
      CcdaParseError,
    );
  });

  it("rejects a well-formed non-ClinicalDocument root", () => {
    expect(() => parseCcda(`<Foo xmlns="urn:hl7-org:v3"/>`)).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_NOT_A_CLINICAL_DOCUMENT }),
    );
  });

  it("rejects a ClinicalDocument outside the HL7 v3 namespace", () => {
    expect(() => parseCcda(`<ClinicalDocument/>`)).toThrow(
      expect.objectContaining({ code: CCDA_FATAL_CODES.CCDA_NOT_A_CLINICAL_DOCUMENT }),
    );
  });
});

describe("parseCcda, immutability", () => {
  it("freezes the warnings array", () => {
    const doc = parseCcda(buildCcda({ recordTargets: 2 }));
    expect(Object.isFrozen(doc.warnings)).toBe(true);
  });
});
