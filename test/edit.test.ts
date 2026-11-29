/**
 * Tests for `editCcda`, the read→edit→write loop. The contract:
 *
 *   - **round-trip**, `parseCcda(editCcda(doc, …).toString())` re-parses to the
 *     edited content, and serialization stays a fixed point;
 *   - **byte-faithful on untouched sections**, every section the edit did not
 *     target survives verbatim (the exact `<component>` bytes are unchanged),
 *     including content this library never models;
 *   - **add / replace / upsert semantics**, with typed `CcdaEditError`s on a
 *     precondition violation, never a silent no-op or duplicate section;
 *   - **fail-safe**, an empty content list yields the section's spec-clean
 *     `nullFlavor="NI"` shell (never fabricated entries), an edit never drops a
 *     SHALL required section, and a builder guard (invalid timestamp, resolved
 *     problem without a resolution date) still throws; and
 *   - **CDA R2 revision**, a fresh `id`, a kept/minted `setId`, an incremented
 *     `versionNumber`, and a `relatedDocument typeCode="RPLC"` naming the prior
 *     version, emitted in XSD sequence order; `revision: false` edits in place.
 */

import { describe, expect, it } from "vitest";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import type { Element } from "@xmldom/xmldom";

import {
  buildCcda,
  CcdaBuildError,
  editCcda,
  parseCcda,
  serializeCcda,
  CcdaEditError,
  CcdaDocument,
  CCDA_WARNING_CODES,
  SYNTHETIC_SETID_PREFIX,
  isSyntheticSetId,
  type BuildCcdaInit,
  type CcdaWarning,
  type TerminologyAdapter,
} from "../src/index.js";

const HYPERTENSION = { code: "38341003", displayName: "Hypertension" } as const;
const DIABETES = { code: "73211009", displayName: "Diabetes mellitus" } as const;
const AMLODIPINE = { code: "197361", displayName: "Amlodipine 5 MG Oral Tablet" } as const;
const LISINOPRIL = { code: "314076", displayName: "Lisinopril 10 MG Oral Tablet" } as const;

/** A clean CCD with a couple of populated sections, ready to edit. */
function sampleDoc(overrides: Partial<BuildCcdaInit> = {}) {
  return buildCcda({
    patient: { given: ["Jane"], family: "Doe", mrn: "MRN-1" },
    documentId: "DOC-1",
    problems: [{ problem: HYPERTENSION, status: "active" }],
    medications: [
      {
        drug: AMLODIPINE,
        dose: { value: 5, unit: "mg" },
        route: { code: "C38288", displayName: "Oral" },
      },
    ],
    ...overrides,
  });
}

/** Extract the exact `<component>…</component>` bytes wrapping the section carrying `loinc`. */
function componentBytes(xml: string, loinc: string): string {
  const marker = xml.indexOf(`code="${loinc}"`);
  expect(marker).toBeGreaterThan(-1);
  const start = xml.lastIndexOf("<component>", marker);
  const end = xml.indexOf("</component>", marker) + "</component>".length;
  return xml.slice(start, end);
}

/** Ordered direct-child local names of the ClinicalDocument root. */
function headerOrder(xml: string): readonly string[] {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const root = doc.documentElement as Element;
  const names: string[] = [];
  for (let n = root.firstChild; n !== null; n = n.nextSibling) {
    if (n.nodeType === 1) names.push((n as Element).localName ?? "");
  }
  return names;
}

describe("editCcda, round-trip + byte-faithfulness", () => {
  it("replaces a section and round-trips through parseCcda", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [
        {
          kind: "medications",
          mode: "replace",
          content: [
            {
              drug: LISINOPRIL,
              dose: { value: 10, unit: "mg" },
              route: { code: "C38288", displayName: "Oral" },
            },
          ],
        },
      ],
    });

    expect(revised.getMedications().map((m) => m.drug?.code)).toEqual(["314076"]);
    // Serialization is a fixed point.
    expect(parseCcda(revised.toString()).toString()).toBe(revised.toString());
    expect(serializeCcda(revised)).toBe(revised.toString());
    // A clean replacement introduces no new structural warnings.
    expect(revised.warnings.map((w) => w.code)).toEqual([]);
  });

  it("preserves every untouched section byte-for-byte", () => {
    const doc = sampleDoc();
    const before = doc.toString();
    const revised = editCcda(doc, {
      sections: [{ kind: "medications", mode: "replace", content: [] }],
      revision: false,
    });
    const after = revised.toString();

    // The Problems section (LOINC 11450-4) was not touched, identical bytes.
    expect(componentBytes(after, "11450-4")).toBe(componentBytes(before, "11450-4"));
    // The Results (30954-2) and Vital Signs (8716-3) SHALL shells are untouched too.
    expect(componentBytes(after, "30954-2")).toBe(componentBytes(before, "30954-2"));
    expect(componentBytes(after, "8716-3")).toBe(componentBytes(before, "8716-3"));
    // The problems the model reads are unchanged.
    expect(revised.getProblems().map((p) => p.problems[0]?.value?.code)).toEqual(["38341003"]);
  });

  it("adds a new section not present in the source", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [
        {
          kind: "familyHistory",
          content: [
            {
              relative: { relationship: { code: "72705000", displayName: "Mother" } },
              observations: [{ condition: DIABETES }],
            },
          ],
        },
      ],
      revision: false,
    });
    expect(revised.getFamilyHistory()).toHaveLength(1);
    expect(revised.getFamilyHistory()[0]?.observations[0]?.condition?.code).toBe("73211009");
    expect(parseCcda(revised.toString()).toString()).toBe(revised.toString());
  });

  it("does not collide narrative IDs when adding a section that reuses builder id prefixes", () => {
    // Past Medical History reuses the Problem Observation emitter (prob-* ids), so
    // adding it to a doc that already has a Problems section must not duplicate an ID.
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [
        { kind: "pastMedicalHistory", content: [{ problem: DIABETES, status: "resolved" }] },
      ],
      revision: false,
    });
    const xml = revised.toString();
    const ids = [...xml.matchAll(/\bID="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length); // every narrative ID is unique
    expect(revised.getPastMedicalHistory()[0]?.value?.code).toBe("73211009");
  });
});

describe("editCcda, add / replace / upsert semantics", () => {
  it("throws CCDA_EDIT_SECTION_ALREADY_PRESENT on add of an existing section", () => {
    const doc = sampleDoc();
    expect(() =>
      editCcda(doc, { sections: [{ kind: "problems", mode: "add", content: [] }] }),
    ).toThrow(CcdaEditError);
    try {
      editCcda(doc, { sections: [{ kind: "problems", mode: "add", content: [] }] });
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_SECTION_ALREADY_PRESENT");
    }
  });

  it("throws CCDA_EDIT_SECTION_ABSENT on replace of a missing section", () => {
    const doc = sampleDoc();
    try {
      editCcda(doc, { sections: [{ kind: "familyHistory", mode: "replace", content: [] }] });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_SECTION_ABSENT");
    }
  });

  it("upsert (default) replaces when present and adds when absent", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", content: [{ problem: DIABETES, status: "active" }] }, // present → replace
        {
          kind: "procedures",
          content: [
            {
              kind: "procedure",
              code: { code: "80146002", displayName: "Appendectomy" },
              disposition: "performed",
            },
          ],
        }, // absent → add
      ],
      revision: false,
    });
    expect(revised.getProblems().map((p) => p.problems[0]?.value?.code)).toEqual(["73211009"]);
    expect(revised.getProcedures()).toHaveLength(1);
  });
});

describe("editCcda, fail-safe", () => {
  it("replacing a SHALL section with empty content keeps a spec-clean NI shell (not dropped)", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [{ kind: "medications", mode: "replace", content: [] }],
      revision: false,
    });
    // Medications is a CCD SHALL section, it must still be present, as nullFlavor="NI".
    expect(revised.findSection("medications")).toBeDefined();
    expect(revised.getMedications()).toEqual([]);
    // No CCDA_REQUIRED_SECTION_MISSING warning on the re-parse.
    expect(revised.warnings.map((w) => w.code)).not.toContain("CCDA_REQUIRED_SECTION_MISSING");
  });

  it("propagates a builder guard (resolved problem without a resolution date is fine; contradiction throws)", () => {
    const doc = sampleDoc();
    // A resolution date on a non-resolved problem is a contradiction the builder rejects.
    expect(() =>
      editCcda(doc, {
        sections: [
          {
            kind: "problems",
            content: [{ problem: HYPERTENSION, status: "active", resolution: "20240101" }],
          },
        ],
      }),
    ).toThrow(CcdaBuildError);
  });

  it("throws CCDA_EDIT_NO_SOURCE_DOCUMENT for a hand-constructed document with no retained XML", () => {
    // A CcdaDocument built directly (not via parseCcda) retains no source XML.
    const handBuilt = new CcdaDocument({
      templateIds: [],
      header: { recordTargets: [], relatedDocuments: [] },
      sections: [],
      problems: [],
      medications: [],
      allergies: [],
      results: [],
      vitals: [],
      immunizations: [],
      procedures: [],
      encounters: [],
      smokingStatus: [],
      plannedItems: [],
      functionalStatus: [],
      mentalStatus: [],
      familyHistory: [],
      pastMedicalHistory: [],
      warnings: [],
    });
    try {
      editCcda(handBuilt, { revision: false });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_NO_SOURCE_DOCUMENT");
    }
  });
});

/**
 * A CCD whose only Vital Signs section is nested inside its Problems section, with the CCD
 * document-level `templateId` stamped `extension` (or unstamped, for `undefined`). Replacing
 * Problems then removes Vital Signs, a key only the R2.1 stamp makes SHALL for a CCD.
 */
function ccdWithNestedVitals(extension: string | undefined): CcdaDocument {
  const xml = sampleDoc().toString();
  const dom = new DOMParser().parseFromString(xml, "text/xml");
  const root = dom.documentElement as Element;
  const sectionWithCode = (loinc: string): Element => {
    const codes = Array.from(root.getElementsByTagName("code"));
    const code = codes.find(
      (c) => c.getAttribute("code") === loinc && (c.parentNode as Element).localName === "section",
    );
    expect(code).toBeDefined();
    return code?.parentNode as Element;
  };
  const vitals = sectionWithCode("8716-3").parentNode as Element;
  vitals.parentNode?.removeChild(vitals);
  sectionWithCode("11450-4").appendChild(vitals);
  const ccdTid = Array.from(root.getElementsByTagName("templateId")).find(
    (t) => t.getAttribute("root") === "2.16.840.1.113883.10.20.22.1.2",
  );
  expect(ccdTid).toBeDefined();
  if (extension === undefined) ccdTid?.removeAttribute("extension");
  else ccdTid?.setAttribute("extension", extension);
  return parseCcda(new XMLSerializer().serializeToString(dom));
}

const REPLACE_PROBLEMS = {
  sections: [
    { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
  ],
  revision: false,
} as const;

describe("editCcda, edits under the rule set the document was parsed under", () => {
  // Through 0.1.3 `editCcda` read the SHALL set under the default R2.1 stamp whatever the source
  // carried, so the first two cases threw CCDA_EDIT_REQUIRED_SECTION_MISSING for Vital Signs on documents
  // whose parse never asserted it. The third is the control: under the R2.1 stamp the same edit is
  // still refused, so the first two pass because the rule set moved, not because the guard broke.
  const missing = (doc: CcdaDocument): readonly string[] =>
    doc.warnings.filter((w) => w.code === "CCDA_REQUIRED_SECTION_MISSING").map((w) => w.message);

  it("edits an R1.1-origin CCD (no stamp) under the reduced set its parse used", () => {
    const doc = ccdWithNestedVitals(undefined);
    expect(doc.sections.map((sec) => sec.key)).not.toContain("vitalSigns");
    expect(doc.findSection("vitalSigns")).toBeDefined();
    expect(missing(doc)).toEqual([]);
    const revised = editCcda(doc, REPLACE_PROBLEMS);
    expect(revised.getProblems().map((p) => p.problems[0]?.value?.code)).toEqual(["73211009"]);
    expect(missing(revised)).toEqual([]);
  });

  it("does not evaluate the SHALL set for a CCD stamped for an unmodelled release", () => {
    const doc = ccdWithNestedVitals("1999-12-31");
    expect(doc.warnings.map((w) => w.code)).toContain("CCDA_REQUIRED_SECTIONS_NOT_EVALUATED");
    const revised = editCcda(doc, REPLACE_PROBLEMS);
    expect(revised.warnings.map((w) => w.code)).toContain("CCDA_REQUIRED_SECTIONS_NOT_EVALUATED");
    expect(missing(revised)).toEqual([]);
  });

  it("refuses the same edit on a 2024-05-01 CCD, read against C-CDA 5.0.0's CCD", () => {
    // C-CDA 5.0.0's CCD requires Vital Signs as R2.1's does, so the edit is refused under the
    // 5.0.0 set the parse used rather than passed as not evaluated.
    const doc = ccdWithNestedVitals("2024-05-01");
    expect(doc.warnings.map((w) => w.code)).not.toContain("CCDA_REQUIRED_SECTIONS_NOT_EVALUATED");
    expect(missing(doc)).toEqual([]);
    try {
      editCcda(doc, REPLACE_PROBLEMS);
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_REQUIRED_SECTION_MISSING");
      expect((err as CcdaEditError).message).toContain("vitalSigns");
    }
  });

  it("still refuses the same edit on an R2.1-stamped CCD", () => {
    const doc = ccdWithNestedVitals("2015-08-01");
    expect(missing(doc)).toEqual([]);
    try {
      editCcda(doc, REPLACE_PROBLEMS);
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_REQUIRED_SECTION_MISSING");
      expect((err as CcdaEditError).message).toContain("vitalSigns");
    }
  });
});

describe("editCcda, CDA R2 revision", () => {
  it("stamps a fresh id, kept/minted setId, incremented versionNumber, and an RPLC relatedDocument", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });

    expect(revised.header.versionNumber).toBe(2);
    expect(revised.header.setId).toBeDefined();
    // New document id differs from the parent's.
    expect(revised.header.documentId?.extension).not.toBe("DOC-1");

    const rel = revised.header.relatedDocuments;
    expect(rel).toHaveLength(1);
    expect(rel[0]?.typeCode).toBe("RPLC");
    // The parentDocument names the version being replaced (DOC-1, version 1),
    // and its setId matches the replacement's setId (CDA R2 rule).
    expect(rel[0]?.parentDocument.ids[0]?.extension).toBe("DOC-1");
    expect(rel[0]?.parentDocument.versionNumber).toBe(1);
    expect(rel[0]?.parentDocument.setId?.extension).toBe(revised.header.setId?.extension);
  });

  /**
   * A minted `setId` is a fabricated version-series identifier. The decision
   * taken was to **keep minting** (CDA R2 requires the replacement and its
   * `parentDocument` to share one, so not minting emits a document that
   * contradicts itself) and to make the fabrication **obvious**: a documented
   * prefix under a synthetic assigning-authority root, plus a predicate a
   * receiver can call.
   *
   * The residual is stated on the public surface and cannot be tested away:
   * nothing forces a receiver to read the label.
   */
  describe("a minted setId is labelled synthetic", () => {
    it("mints under the documented scheme and recognises its own mint", () => {
      const revised = editCcda(sampleDoc(), {
        sections: [
          { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
        ],
      });
      // The source (`sampleDoc`) carries no setId, so this is the minted branch.
      expect(revised.header.setId?.extension).toMatch(
        new RegExp(`^${SYNTHETIC_SETID_PREFIX}-`, "u"),
      );
      expect(isSyntheticSetId(revised.header.setId)).toBe(true);
      // The parentDocument shares it, which is the CDA R2 rule the minting
      // exists to satisfy; the label goes with it rather than only on one side.
      expect(isSyntheticSetId(revised.header.relatedDocuments[0]?.parentDocument.setId)).toBe(true);
    });

    it("never relabels a setId the SOURCE asserted", () => {
      // The prefix marks what this library invented. A series id somebody else
      // asserted is theirs, and rewriting it would be the laundering this whole
      // area refuses.
      const source = parseCcda(
        rawCda({
          id: '<id root="1.2" extension="DOC-1"/>',
          setId: '<setId root="1.2" extension="SERIES-1"/>',
        }),
      );
      const revised = editCcda(source, { sections: [] });
      expect(revised.header.setId?.extension).toBe("SERIES-1");
      expect(isSyntheticSetId(revised.header.setId)).toBe(false);
    });

    it("never relabels a setId the CALLER supplied", () => {
      const revised = editCcda(sampleDoc(), {
        revision: { setId: { root: "1.2.3", extension: "CALLER-SERIES" } },
      });
      expect(revised.header.setId?.extension).toBe("CALLER-SERIES");
      expect(isSyntheticSetId(revised.header.setId)).toBe(false);
    });

    it("requires BOTH halves of the scheme, so a coincidence does not read as synthetic", () => {
      // Either half alone is something a real document could carry: the prefix
      // under a real authority's root, or the example-arc root with an ordinary
      // extension. The predicate is deliberately an AND.
      expect(isSyntheticSetId({ root: "1.2.3", extension: `${SYNTHETIC_SETID_PREFIX}-e1` })).toBe(
        false,
      );
      expect(
        isSyntheticSetId({ root: "2.16.840.1.113883.19.5.99999", extension: "setid-e1" }),
      ).toBe(false);
      expect(isSyntheticSetId(undefined)).toBe(false);
      expect(isSyntheticSetId({ root: "2.16.840.1.113883.19.5.99999" })).toBe(false);
    });

    it("survives the round trip, so a receiver parsing the emitted XML sees the label", () => {
      const revised = editCcda(sampleDoc(), { sections: [] });
      const reparsed = parseCcda(revised.toString());
      expect(isSyntheticSetId(reparsed.header.setId)).toBe(true);
    });
  });

  it("emits setId/versionNumber before recordTarget and relatedDocument before component (XSD order)", () => {
    const revised = editCcda(sampleDoc(), {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    const order = headerOrder(revised.toString());
    const idx = (name: string) => order.indexOf(name);
    expect(idx("setId")).toBeGreaterThan(idx("languageCode"));
    expect(idx("versionNumber")).toBe(idx("setId") + 1);
    expect(idx("versionNumber")).toBeLessThan(idx("recordTarget"));
    expect(idx("relatedDocument")).toBeLessThan(idx("component"));
    expect(idx("relatedDocument")).toBeGreaterThan(idx("recordTarget"));
  });

  it("chains revisions: keeps the setId series, bumps the version, points at the immediate parent", () => {
    const v2 = editCcda(sampleDoc(), {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    const v3 = editCcda(v2, { sections: [{ kind: "medications", mode: "replace", content: [] }] });

    expect(v3.header.versionNumber).toBe(3);
    expect(v3.header.setId?.extension).toBe(v2.header.setId?.extension); // same series
    // Only one relatedDocument, the source's own parent link is superseded, not accumulated.
    expect(v3.header.relatedDocuments).toHaveLength(1);
    expect(v3.header.relatedDocuments[0]?.parentDocument.ids[0]?.extension).toBe(
      v2.header.documentId?.extension,
    );
    expect(v3.header.relatedDocuments[0]?.parentDocument.versionNumber).toBe(2);
  });

  it("revision: false edits in place without a new version or relatedDocument", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      revision: false,
    });
    expect(revised.header.documentId?.extension).toBe("DOC-1");
    expect(revised.header.versionNumber).toBeUndefined();
    expect(revised.header.relatedDocuments).toHaveLength(0);
  });

  it("honors caller-supplied revision ids and version", () => {
    const revised = editCcda(sampleDoc(), {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      revision: {
        documentId: { root: "2.16.840.1.113883.19.5", extension: "DOC-99" },
        versionNumber: 7,
      },
    });
    expect(revised.header.documentId?.extension).toBe("DOC-99");
    expect(revised.header.versionNumber).toBe(7);
  });
});

describe("editCcda, preserves unmodeled source content", () => {
  it("keeps a header element this library never models across an edit", () => {
    // A hand-authored, spec-clean minimal CCD carrying an <authorization> element
    // (which the read-model does not surface), it must survive the edit verbatim.
    const source = buildCcda({
      patient: { given: ["A"], family: "B", mrn: "M1" },
      documentId: "DOC-1",
    }).toString();
    const injected = source.replace(
      "<component>",
      '<authorization typeCode="AUTH"><consent><statusCode code="completed"/></consent></authorization><component>',
    );
    const doc = parseCcda(injected);
    expect(doc.toString()).toContain("<authorization");
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      revision: false,
    });
    expect(revised.toString()).toContain('<authorization typeCode="AUTH">');
    expect(revised.toString()).toContain("<consent>");
  });

  it("throws CCDA_EDIT_NO_STRUCTURED_BODY when there are section edits but no structuredBody", () => {
    // A minimal nonXMLBody document has no sections to edit.
    const nonXml =
      '<?xml version="1.0"?><ClinicalDocument xmlns="urn:hl7-org:v3">' +
      '<templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>' +
      '<id root="1.2.3" extension="X"/>' +
      '<code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/>' +
      "<component><nonXMLBody><text>Zm9v</text></nonXMLBody></component></ClinicalDocument>";
    const doc = parseCcda(nonXml);
    try {
      editCcda(doc, { sections: [{ kind: "problems", content: [] }] });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_NO_STRUCTURED_BODY");
    }
  });
});

/** A raw, well-formed CCD string with selectable header/body quirks (for branch coverage). */
function rawCda(opts: {
  rootTemplate?: string;
  id?: string;
  setId?: string;
  versionNumber?: string;
  recordTarget?: boolean;
  problemsByLoincOnly?: boolean;
  nestedSubsection?: boolean;
  noComponent?: boolean;
}): string {
  const rootTid = opts.rootTemplate ?? "2.16.840.1.113883.10.20.22.1.2";
  const idEl = opts.id === undefined ? "" : opts.id;
  const setIdEl = opts.setId ?? "";
  const versionEl = opts.versionNumber ?? "";
  const rt =
    opts.recordTarget === false
      ? ""
      : '<recordTarget><patientRole><id root="1.2" extension="P1"/></patientRole></recordTarget>';
  const problemTid = opts.problemsByLoincOnly
    ? ""
    : '<templateId root="2.16.840.1.113883.10.20.22.2.5" extension="2015-08-01"/>';
  const nested = opts.nestedSubsection
    ? '<component><section><code code="00000-0" codeSystem="2.16.840.1.113883.6.1"/><title>Nested</title><text/></section></component>'
    : "";
  const body = opts.noComponent
    ? ""
    : `<component><structuredBody><component><section>${problemTid}` +
      '<code code="11450-4" codeSystem="2.16.840.1.113883.6.1"/><title>Problems</title><text/>' +
      `${nested}</section></component></structuredBody></component>`;
  return (
    '<?xml version="1.0"?><ClinicalDocument xmlns="urn:hl7-org:v3">' +
    `<templateId root="${rootTid}" extension="2015-08-01"/>` +
    idEl +
    '<code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/><title>T</title>' +
    setIdEl +
    versionEl +
    rt +
    body +
    "</ClinicalDocument>"
  );
}

describe("editCcda, edge-case coverage", () => {
  it("edits a document whose type is unrecognized (no SHALL check)", () => {
    const doc = parseCcda(rawCda({ rootTemplate: "9.9.9.9.9" }));
    expect(doc.documentType).toBeUndefined();
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      revision: false,
    });
    expect(revised.getProblems().map((p) => p.problems[0]?.value?.code)).toEqual(["73211009"]);
  });

  it("matches, keys, and walks a section identified by LOINC only, over a nested subsection", () => {
    const doc = parseCcda(
      rawCda({
        id: '<id root="1.2" extension="DOC-1"/>',
        problemsByLoincOnly: true,
        nestedSubsection: true,
      }),
    );
    // The Problems section carries no templateId, recognized only by LOINC 11450-4.
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    expect(revised.getProblems().map((p) => p.problems[0]?.value?.code)).toEqual(["73211009"]);
    expect(revised.header.versionNumber).toBe(2);
  });

  it("stamps a revision for a source with a root-only setId, an unparseable version, and no recordTarget", () => {
    const doc = parseCcda(
      rawCda({
        id: '<id root="1.2.3.doc" extension="SRC-1"/>',
        setId: '<setId root="1.2.3.series"/>',
        versionNumber: '<versionNumber value="not-a-number"/>',
        recordTarget: false,
        problemsByLoincOnly: true,
      }),
    );
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    // The new document id keeps the source root with a fresh extension.
    expect(revised.header.documentId?.root).toBe("1.2.3.doc");
    // The RPLC parentDocument carries the source's id (SHALL 1..*, CDA R2).
    expect(revised.header.relatedDocuments[0]?.parentDocument.ids[0]?.extension).toBe("SRC-1");
    // Root-only setId is kept as the series id; version defaults to parent(1)+1.
    expect(revised.header.setId?.root).toBe("1.2.3.series");
    expect(revised.header.setId?.extension).toBeUndefined();
    expect(revised.header.versionNumber).toBe(2);
    expect(revised.header.relatedDocuments[0]?.parentDocument.versionNumber).toBe(1);
    // Even with no recordTarget, setId/versionNumber land at their XSD slot,
    // after languageCode, before the body component (never appended past it).
    const order = headerOrder(revised.toString());
    expect(order.indexOf("setId")).toBeGreaterThan(order.indexOf("title"));
    expect(order.indexOf("versionNumber")).toBe(order.indexOf("setId") + 1);
    expect(order.indexOf("setId")).toBeLessThan(order.indexOf("component"));
    expect(order.indexOf("relatedDocument")).toBeLessThan(order.indexOf("component"));
  });

  it("refuses to revise an id-less source: CDA R2 ParentDocument.id is SHALL 1..* (parse path)", () => {
    // A source ClinicalDocument with no <id> (itself a CDA R2 [1..1] SHALL violation).
    // Stamping an RPLC revision would emit a <parentDocument> with no <id>, which
    // violates POCD_MT000040.ParentDocument.id (minOccurs=1). Minting a fake parent id
    // would fabricate a clinical identifier for a document that has none, so we throw.
    const doc = parseCcda(rawCda({ problemsByLoincOnly: true }));
    expect(doc.header.documentId).toBeUndefined();
    // The emitted XML never contains a parentDocument (we refuse before serializing).
    try {
      editCcda(doc, {
        sections: [
          { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
        ],
      });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_SOURCE_MISSING_ID");
    }
  });

  it("refuses to revise a source whose <id> is marked nullFlavor (no laundering on emit)", () => {
    // The emit-side twin of the pickMrn residual. `iiFrom` copies root/extension
    // and nothing else, so stamping the revision would have written
    // <id root="1.2" extension="DOC-1"/> into the parentDocument, dropping the
    // nullFlavor and promoting an identifier the source explicitly disowned into
    // an unqualified assertion about which document is being replaced.
    const doc = parseCcda(rawCda({ id: '<id root="1.2" extension="DOC-1" nullFlavor="UNK"/>' }));
    expect(doc.header.documentId?.extension).toBe("DOC-1");
    expect(doc.header.documentId?.nullFlavor).toBe("UNK");
    try {
      editCcda(doc, {
        sections: [
          { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
        ],
      });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_SOURCE_MISSING_ID");
    }
  });

  it("treats a nullFlavor-marked setId as absent rather than asserting it", () => {
    // Milder remedy for an optional element: a setId marked null identifies no
    // version series, so a fresh one is minted. Laundering it would have emitted
    // the disowned series id twice, on the revision and on its parentDocument.
    const doc = parseCcda(
      rawCda({
        id: '<id root="1.2" extension="DOC-1"/>',
        setId: '<setId root="1.2" extension="SERIES-1" nullFlavor="UNK"/>',
      }),
    );
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    expect(revised.header.setId?.nullFlavor).toBeUndefined();
    expect(revised.header.setId?.extension).not.toBe("SERIES-1");
    expect(revised.toString()).not.toContain("SERIES-1");
  });

  it("still revises a source carrying a clean id and setId", () => {
    // The negative: the refusal is scoped to a null-marked identifier, an
    // ordinary versioned source must keep revising exactly as before.
    const doc = parseCcda(
      rawCda({
        id: '<id root="1.2" extension="DOC-1"/>',
        setId: '<setId root="1.2" extension="SERIES-1"/>',
        versionNumber: '<versionNumber value="3"/>',
      }),
    );
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    expect(revised.header.setId?.extension).toBe("SERIES-1");
    expect(revised.header.versionNumber).toBe(4);
    expect(revised.header.relatedDocuments[0]?.parentDocument.ids[0]?.extension).toBe("DOC-1");
  });

  it("an id-less source can still be edited in place with revision: false", () => {
    // Refusal is scoped to the revision path: no RPLC link, no ParentDocument.id
    // requirement, so an in-place edit of an id-less source is allowed.
    const doc = parseCcda(rawCda({ problemsByLoincOnly: true }));
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      revision: false,
    });
    expect(revised.getProblems().map((p) => p.problems[0]?.value?.code)).toEqual(["73211009"]);
    expect(revised.header.relatedDocuments).toHaveLength(0);
    expect(revised.toString()).not.toContain("parentDocument");
  });

  it("a built source (documentId omitted) still mints an id, so its RPLC parent carries one (build path)", () => {
    // buildCcda always emits a ClinicalDocument.id even when documentId is omitted,
    // so the build path can never reach the id-less defect: the revision's
    // parentDocument always carries its SHALL id.
    const built = buildCcda({ patient: { given: ["A"], family: "B", mrn: "M1" } });
    expect(built.header.documentId).toBeDefined();
    const revised = editCcda(built, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    const parentId = revised.header.relatedDocuments[0]?.parentDocument.ids[0];
    expect(parentId).toBeDefined();
    expect(parentId?.root).toBe(built.header.documentId?.root);
    expect(parentId?.extension).toBe(built.header.documentId?.extension);
  });

  it("derives a new document id when the source id carries no root", () => {
    const doc = parseCcda(rawCda({ id: '<id extension="ONLY-EXT"/>' }));
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    expect(revised.header.documentId?.root).toBe("2.16.840.1.113883.19.5.99999");
    expect(revised.header.relatedDocuments[0]?.parentDocument.ids[0]?.extension).toBe("ONLY-EXT");
  });

  it("reads a versionNumber element with no value as absent (parent version defaults to 1)", () => {
    const doc = parseCcda(
      rawCda({ id: '<id root="1.2" extension="D"/>', versionNumber: "<versionNumber/>" }),
    );
    const revised = editCcda(doc, {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    expect(revised.header.versionNumber).toBe(2);
  });

  it("throws CCDA_EDIT_NO_STRUCTURED_BODY when the document has no component at all", () => {
    const doc = parseCcda(rawCda({ id: '<id root="1.2" extension="D"/>', noComponent: true }));
    try {
      editCcda(doc, { sections: [{ kind: "problems", content: [] }] });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(CcdaEditError);
      expect((err as CcdaEditError).code).toBe("CCDA_EDIT_NO_STRUCTURED_BODY");
    }
  });

  it("no-op edit with no section edits still stamps a revision", () => {
    const doc = sampleDoc();
    const revised = editCcda(doc, {});
    expect(revised.header.versionNumber).toBe(2);
    // Untouched: both original sections still read back.
    expect(revised.getProblems()).toHaveLength(1);
    expect(revised.getMedications()).toHaveLength(1);
  });
});

describe("editCcda, bring-your-own terminology adapter threading", () => {
  const has = (warnings: readonly CcdaWarning[]): boolean =>
    warnings.some((w) => w.code === CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID);

  /** An adapter that rejects one specific code and confirms everything else. */
  const rejecting = (badCode: string): TerminologyAdapter => ({
    validateCode: (c) => ({ valid: c.code !== badCode }),
  });

  it("is opt-in: no adapter ⇒ the edited document carries no CCDA_SEMANTIC_CODE_INVALID", () => {
    const revised = editCcda(sampleDoc(), {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
    });
    expect(has(revised.warnings)).toBe(false);
  });

  it("flags a rejected code in the grafted (edited) section, preserved verbatim", () => {
    const revised = editCcda(sampleDoc(), {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      terminology: rejecting(DIABETES.code),
    });
    expect(has(revised.warnings)).toBe(true);
    // Never coerced: the grafted section still carries the verbatim rejected code.
    expect(revised.getProblems()[0]?.problems[0]?.value?.code).toBe(DIABETES.code);
    // PHI-free: the CCDA_SEMANTIC_CODE_INVALID message names the system OID, not the code.
    const w = revised.warnings.find(
      (x) => x.code === CCDA_WARNING_CODES.CCDA_SEMANTIC_CODE_INVALID,
    );
    expect(w?.message).not.toContain(DIABETES.code);
  });

  it("also validates an untouched section, the adapter runs on the whole edited output", () => {
    // Edit only medications; reject the untouched problem's code. The flag proves
    // the adapter reached the section the edit did not target.
    const revised = editCcda(sampleDoc(), {
      sections: [
        {
          kind: "medications",
          mode: "replace",
          content: [
            {
              drug: LISINOPRIL,
              dose: { value: 10, unit: "mg" },
              route: { code: "C38288", displayName: "Oral" },
            },
          ],
        },
      ],
      terminology: rejecting(HYPERTENSION.code),
    });
    expect(has(revised.warnings)).toBe(true);
    expect(revised.getProblems()[0]?.problems[0]?.value?.code).toBe(HYPERTENSION.code);
  });

  it("threads the adapter on an in-place edit too (revision: false)", () => {
    const revised = editCcda(sampleDoc(), {
      revision: false,
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      terminology: rejecting(DIABETES.code),
    });
    expect(has(revised.warnings)).toBe(true);
  });

  it("stays silent (no new warning) when the adapter confirms every code", () => {
    const revised = editCcda(sampleDoc(), {
      sections: [
        { kind: "problems", mode: "replace", content: [{ problem: DIABETES, status: "active" }] },
      ],
      terminology: { validateCode: () => ({ valid: true }) },
    });
    expect(has(revised.warnings)).toBe(false);
  });
});
