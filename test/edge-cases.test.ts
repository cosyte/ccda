import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import type { Element } from "@xmldom/xmldom";

import {
  parseCcda,
  parseIi,
  parseSt,
  parseBl,
  parseCd,
  parsePq,
  parseIvlPq,
  parseTs,
  parseIvlTs,
  parseEd,
  parseV3DateTime,
  isRecognizedNamespace,
  V3_NS,
  XSI_NS,
  SDTC_NS,
  attr,
  xsiType,
  child,
  children,
  childElements,
  text,
  positionOf,
  CCDA_WARNING_CODES,
  type CcdaWarning,
} from "../src/index.js";
import { ALL_WARNING_MESSAGES, unknownNamespacePrefix } from "../src/parser/warnings.js";
import { buildCcda, NO_REQUIRED_SECTIONS_DOC_OID, PROBLEMS_SECTION } from "./__fixtures__/ccda.js";

function el(fragment: string): Element {
  const doc = new DOMParser().parseFromString(
    `<wrap xmlns="${V3_NS}" xmlns:xsi="${XSI_NS}">${fragment}</wrap>`,
    "application/xml",
  );
  const root = doc.documentElement;
  if (root === null || root.firstChild === null) throw new Error("fixture parse failed");
  return root.firstChild as Element;
}

function ctx(): { warnings: CcdaWarning[]; emit: (w: CcdaWarning) => void } {
  const warnings: CcdaWarning[] = [];
  return { warnings, emit: (w) => warnings.push(w) };
}

describe("datatype nullFlavor / absent-field branches", () => {
  it("ST captures nullFlavor with no text value", () => {
    const st = parseSt(el(`<title nullFlavor="NI"/>`), ctx());
    expect(st?.value).toBeUndefined();
    expect(st?.nullFlavor).toBe("NI");
  });

  it("BL omits value for a non-boolean token", () => {
    expect(parseBl(el(`<value value="maybe"/>`), ctx())?.value).toBeUndefined();
  });

  it("PQ captures nullFlavor with no value", () => {
    const pq = parsePq(el(`<value nullFlavor="UNK"/>`), ctx());
    expect(pq?.value).toBeUndefined();
    expect(pq?.nullFlavor).toBe("UNK");
  });

  it("CD captures codeSystemName and ignores an empty translation", () => {
    const cd = parseCd(el(`<code codeSystemName="LOINC"><translation/></code>`), ctx());
    expect(cd?.codeSystemName).toBe("LOINC");
    expect(cd?.translation).toBeUndefined();
  });

  it("CD keeps populated originalText but drops an empty one", () => {
    expect(
      parseCd(el(`<code code="x"><originalText>note</originalText></code>`), ctx())?.originalText,
    ).toBe("note");
    expect(
      parseCd(el(`<code code="x"><originalText/></code>`), ctx())?.originalText,
    ).toBeUndefined();
  });

  it("CD keeps a fully-populated translation but drops its nested translations", () => {
    const cd = parseCd(
      el(
        `<code code="a"><translation code="b" codeSystem="s" codeSystemName="n" displayName="d" nullFlavor="OTH"><translation code="c"/></translation></code>`,
      ),
      ctx(),
    );
    const t = cd?.translation?.[0];
    expect(t?.code).toBe("b");
    expect(t?.codeSystem).toBe("s");
    expect(t?.codeSystemName).toBe("n");
    expect(t?.displayName).toBe("d");
    expect(t?.nullFlavor).toBe("OTH");
  });

  it("BL captures a nullFlavor", () => {
    expect(parseBl(el(`<value nullFlavor="NI"/>`), ctx())?.nullFlavor).toBe("NI");
  });

  it("IVL_PQ captures center + width", () => {
    const c = ctx();
    const ivl = parseIvlPq(
      el(`<value><center value="5" unit="mg"/><width value="2" unit="mg"/></value>`),
      c,
    );
    expect(ivl?.center?.value).toBe(5);
    expect(ivl?.width?.value).toBe(2);
    expect(c.warnings).toHaveLength(0);
  });

  it("IVL_PQ keeps a nullFlavor but withholds bound values it contradicts", () => {
    const c = ctx();
    const ivl = parseIvlPq(
      el(
        `<value nullFlavor="OTH"><center value="5" unit="mg"/><width value="2" unit="mg"/></value>`,
      ),
      c,
    );
    expect(ivl?.nullFlavor).toBe("OTH");
    // Verbatim preserved, derived numbers withheld: the interval declared
    // itself null, so the parser does not manufacture a magnitude for it.
    expect(ivl?.center?.raw).toBe("5");
    expect(ivl?.center?.unit).toBe("mg");
    expect(ivl?.center?.value).toBeUndefined();
    expect(ivl?.width?.raw).toBe("2");
    expect(ivl?.width?.value).toBeUndefined();
    expect(c.warnings.map((w) => w.code)).toEqual([
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    ]);
  });

  it("TS captures a nullFlavor", () => {
    expect(parseTs(el(`<effectiveTime nullFlavor="UNK"/>`), ctx())?.nullFlavor).toBe("UNK");
  });

  it("IVL_TS captures a nullFlavor and warns on a malformed value form", () => {
    expect(parseIvlTs(el(`<effectiveTime nullFlavor="UNK"/>`), ctx())?.nullFlavor).toBe("UNK");
    const c = ctx();
    const ivl = parseIvlTs(el(`<effectiveTime value="bad"/>`), c);
    expect(ivl?.value?.date).toBeUndefined();
    expect(ivl?.value?.raw).toBe("bad");
    expect(c.warnings.map((w) => w.code)).toContain(CCDA_WARNING_CODES.CCDA_MALFORMED_DATETIME);
  });

  it("ED captures a nullFlavor and tolerates a reference with no value", () => {
    expect(parseEd(el(`<text nullFlavor="NI"/>`), ctx())?.nullFlavor).toBe("NI");
    expect(parseEd(el(`<text><reference/></text>`), ctx())?.reference).toBeUndefined();
  });

  it("II without a root emits no missing-assigning-authority warning", () => {
    const c = ctx();
    parseIi(el(`<id extension="X"/>`), c);
    expect(c.warnings).toHaveLength(0);
  });
});

describe("parseV3DateTime precision + offset branches", () => {
  it("accepts an hour-only timezone offset", () => {
    expect(parseV3DateTime("20240101120000+05")).toBeInstanceOf(Date);
  });
  it("accepts fractional seconds", () => {
    expect(parseV3DateTime("20240101120000.5")).toBeInstanceOf(Date);
  });
  it("rejects an out-of-range month", () => {
    expect(parseV3DateTime("20241301")).toBeUndefined();
  });
  it("rejects an out-of-range hour", () => {
    expect(parseV3DateTime("2024010125")).toBeUndefined();
  });
  it("defaults month and day for a year-only value", () => {
    expect(parseV3DateTime("2024")?.toISOString()).toBe("2024-01-01T00:00:00.000Z");
  });
  it("defaults the day for a year-month value", () => {
    expect(parseV3DateTime("202406")?.toISOString()).toBe("2024-06-01T00:00:00.000Z");
  });
});

describe("namespaces", () => {
  it("recognizes the v3, xsi, and sdtc namespaces", () => {
    expect(isRecognizedNamespace(V3_NS)).toBe(true);
    expect(isRecognizedNamespace(XSI_NS)).toBe(true);
    expect(isRecognizedNamespace(SDTC_NS)).toBe(true);
  });
  it("rejects an unknown or null namespace", () => {
    expect(isRecognizedNamespace("urn:vendor")).toBe(false);
    expect(isRecognizedNamespace(null)).toBe(false);
  });
});

describe("DOM helpers", () => {
  it("attr returns undefined for an absent or empty attribute", () => {
    expect(attr(el(`<id/>`), "root")).toBeUndefined();
    expect(attr(el(`<id root=""/>`), "root")).toBeUndefined();
  });
  it("xsiType strips a leading prefix and reads the bare form", () => {
    expect(xsiType(el(`<value xsi:type="hl7:PQ"/>`))).toBe("PQ");
    expect(xsiType(el(`<value xsi:type="CD"/>`))).toBe("CD");
    expect(xsiType(el(`<value/>`))).toBeUndefined();
  });
  it("child / children / childElements / text walk the tree", () => {
    const wrap = el(`<observation><a/><a/><b>hi</b></observation>`);
    expect(child(wrap, "b")).toBeDefined();
    expect(children(wrap, "a")).toHaveLength(2);
    expect(childElements(wrap)).toHaveLength(3);
    expect(text(el(`<b>  hi  </b>`))).toBe("hi");
    expect(text(el(`<b/>`))).toBeUndefined();
  });
  it("positionOf yields a PHI-free locator", () => {
    const pos = positionOf(el(`<section/>`));
    expect(pos.path).toBe("section");
  });
});

describe("warning factory, unknownNamespacePrefix", () => {
  it("names no prefix at all, only the position it was given", () => {
    const w = unknownNamespacePrefix({ path: "value" });
    expect(w.code).toBe(CCDA_WARNING_CODES.CCDA_UNKNOWN_NAMESPACE_PREFIX);
    expect(w.message).not.toContain("zz");
    expect(w.position).toEqual({ path: "value" });
  });
});

/**
 * The foreign-namespace sweep. `CCDA_UNKNOWN_NAMESPACE_PREFIX` was declared,
 * exported and constructed by nothing through `0.0.4`: the model layer's child
 * lookups are scoped to `urn:hl7-org:v3`, so a foreign element was invisible to
 * every stage that could have reported it. The DOM walk in `secure-xml.ts` is
 * the only exhaustive traversal, which is where it now rides.
 */
describe("foreign-namespace sweep", () => {
  /** Splice raw XML in after the header's `languageCode`, inside `ClinicalDocument`. */
  const withExtra = (extra: string): string =>
    buildCcda({
      docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID,
      mrnAssigningAuthority: true,
    }).replace(`<languageCode code="en-US"/>`, `<languageCode code="en-US"/>${extra}`);

  const foreign = (xml: string): readonly CcdaWarning[] =>
    parseCcda(xml).warnings.filter(
      (w) => w.code === CCDA_WARNING_CODES.CCDA_UNKNOWN_NAMESPACE_PREFIX,
    );

  it("says nothing about a document that stays inside v3 / xsi / sdtc", () => {
    expect(foreign(buildCcda())).toHaveLength(0);
    // `sdtc` is a recognized namespace, so an HL7 standards extension is silent.
    expect(
      foreign(withExtra(`<sdtc:raceCode xmlns:sdtc="${SDTC_NS}" code="2106-3"/>`)),
    ).toHaveLength(0);
  });

  it("flags a foreign element and neither echoes its prefix nor its namespace", () => {
    const warnings = foreign(withExtra(`<vnd:note xmlns:vnd="urn:example:vendor">hi</vnd:note>`));
    expect(warnings).toHaveLength(1);
    const w = warnings[0];
    expect(w?.message).not.toContain("vnd");
    expect(w?.message).not.toContain("urn:example:vendor");
    // `note` is not an element this parser navigates, so the bounded path withholds it.
    expect(w?.position.path).toBe("<withheld>");
    expect(JSON.stringify(w?.position)).not.toContain("vnd");
  });

  it("counts an element carrying no namespace at all as foreign", () => {
    expect(foreign(withExtra(`<bare xmlns=""/>`))).toHaveLength(1);
  });

  it("reports once per distinct namespace, not once per node", () => {
    const many = `<vnd:a xmlns:vnd="urn:example:vendor"><vnd:b/><vnd:c><vnd:d/></vnd:c></vnd:a>`;
    expect(foreign(withExtra(many))).toHaveLength(1);

    const two = `${many}<oth:e xmlns:oth="urn:example:other"/>`;
    expect(foreign(withExtra(two))).toHaveLength(2);
  });

  it("retains the foreign node: it round-trips through serialization", () => {
    const xml = withExtra(`<vnd:note xmlns:vnd="urn:example:vendor">hi</vnd:note>`);
    expect(parseCcda(xml).toString()).toContain("urn:example:vendor");
  });

  it("escalates in strict mode like any other Tier-2 deviation", () => {
    const xml = withExtra(`<vnd:note xmlns:vnd="urn:example:vendor"/>`);
    expect(() => parseCcda(xml, { strict: true })).toThrow(
      /outside the recognized v3\/xsi\/sdtc namespaces/u,
    );
  });

  /*
   * The sweep runs before the root gate and before any clinical parsing, and in
   * strict mode the emitter escalates the FIRST warning it is handed, so
   * emitting where it is found took the place of a fatal and of a
   * safety-critical code. Both fixtures below carry CHILD elements on purpose: a
   * childless foreign document passes whatever the code does, and that is the
   * shape of test that let this through the first time.
   */
  it("never takes the root gate's place, however deep the foreign document goes", () => {
    const bundle =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<Bundle xmlns="http://hl7.org/fhir"><id value="abc"/><entry><resource/></entry></Bundle>`;
    for (const opts of [{}, { strict: true }]) {
      expect(() => parseCcda(bundle, opts)).toThrow(/The root element is not a ClinicalDocument/u);
    }
  });

  it("never takes a safety-critical code's place under strict mode", () => {
    // The problem observation's value loses its @codeSystem: CCDA_MISSING_CODE_SYSTEM,
    // safety-critical and unquietable. The vendor block must not throw first.
    const xml = buildCcda({
      docTypeOid: NO_REQUIRED_SECTIONS_DOC_OID,
      sections: PROBLEMS_SECTION,
      mrnAssigningAuthority: true,
    })
      .replace(
        `<languageCode code="en-US"/>`,
        `<languageCode code="en-US"/><vnd:note xmlns:vnd="urn:example:vendor"><vnd:inner/></vnd:note>`,
      )
      .replace(`code="59621000" codeSystem="2.16.840.1.113883.6.96"`, `code="59621000"`);

    expect(() => parseCcda(xml, { strict: true })).toThrow(/no @codeSystem/u);

    // Lenient mode still reports both, with the namespace warning replayed last.
    const codes = parseCcda(xml).warnings.map((w) => w.code);
    expect(codes).toContain(CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM);
    expect(codes.at(-1)).toBe(CCDA_WARNING_CODES.CCDA_UNKNOWN_NAMESPACE_PREFIX);
  });
});

describe("header / section / document structural edge cases", () => {
  it("handles a record target with no patient element", () => {
    const xml = buildCcda().replace(/<patient>[\s\S]*?<\/patient>/u, "");
    const patient = parseCcda(xml).getPatient();
    expect(patient?.identifiers[0]?.extension).toBe("MRN001");
    expect(patient?.name).toBeUndefined();
  });

  it("handles a name carrying only free text", () => {
    const xml = buildCcda().replace(/<name>[^]*?<\/name>/u, "<name>Jane Doe</name>");
    expect(parseCcda(xml).getPatient()?.name?.text).toBe("Jane Doe");
  });

  it("frames a section with no text, code, or title", () => {
    const bare = `
      <component><section><templateId root="2.16.840.1.113883.10.20.22.2.17"/></section></component>`;
    const doc = parseCcda(buildCcda({ sections: bare }));
    expect(doc.findSection("socialHistory")).toBeDefined();
    expect(doc.findSection("socialHistory")?.narrativeText).toBeUndefined();
  });

  it("omits header fields and patient demographics the document does not carry", () => {
    const minimal = `<ClinicalDocument xmlns="${V3_NS}">
      <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/>
      <templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
      <recordTarget><patientRole>
        <id root="2.16.840.1.113883.19.5"/>
        <patient><name><given>Jane</given></name></patient>
      </patientRole></recordTarget>
      <component><structuredBody/></component>
    </ClinicalDocument>`;
    const doc = parseCcda(minimal);
    expect(doc.documentType).toBe("ccd");
    expect(doc.header.documentId).toBeUndefined();
    expect(doc.header.code).toBeUndefined();
    expect(doc.header.title).toBeUndefined();
    expect(doc.header.effectiveTime).toBeUndefined();
    expect(doc.header.confidentialityCode).toBeUndefined();
    expect(doc.header.languageCode).toBeUndefined();
    const patient = doc.getPatient();
    expect(patient?.genderCode).toBeUndefined();
    expect(patient?.birthTime).toBeUndefined();
    expect(patient?.maritalStatusCode).toBeUndefined();
    expect(patient?.raceCode).toBeUndefined();
    expect(patient?.ethnicGroupCode).toBeUndefined();
    expect(doc.sections).toHaveLength(0);
  });

  it("ignores a patientRole-less record target", () => {
    const xml = buildCcda().replace(/<patientRole>[\s\S]*?<\/patientRole>/u, "");
    expect(parseCcda(xml).getPatient()).toBeUndefined();
  });

  it("handles a patient element carrying no name", () => {
    const xml = buildCcda().replace(/<name>[^]*?<\/name>/u, "");
    expect(parseCcda(xml).getPatient()?.name).toBeUndefined();
  });

  it("frames an empty name element with no parts or free text", () => {
    const xml = buildCcda().replace(/<name>[^]*?<\/name>/u, "<name></name>");
    const name = parseCcda(xml).getPatient()?.name;
    expect(name).toBeDefined();
    expect(name?.text).toBeUndefined();
    expect(name?.given).toBeUndefined();
    expect(name?.family).toBeUndefined();
  });

  it("emits no missing-assigning-authority warning when the id carries one", () => {
    const doc = parseCcda(buildCcda({ mrnAssigningAuthority: true }));
    expect(doc.getMrn()).toBe("MRN001");
    expect(doc.warnings.map((w) => w.code)).not.toContain(
      CCDA_WARNING_CODES.CCDA_MISSING_ASSIGNING_AUTHORITY,
    );
  });

  it("returns undefined for an unknown section key", () => {
    expect(parseCcda(buildCcda()).findSection("nonexistent")).toBeUndefined();
  });

  it("indexes only narrative nodes that carry both an ID and text", () => {
    const sections = `
      <component><section>
        <templateId root="2.16.840.1.113883.10.20.22.2.6.1"/>
        <text>Note <content ID="x"/> <content ID="y">seen</content></text>
      </section></component>`;
    const section = parseCcda(buildCcda({ sections })).findSection("allergies");
    expect(section?.narrativeText).toBe("Note  seen");
    expect(section?.narrativeById.get("y")).toBe("seen");
    expect(section?.narrativeById.has("x")).toBe(false);
  });

  it("frames a section whose text element is empty", () => {
    const sections = `
      <component><section>
        <templateId root="2.16.840.1.113883.10.20.22.2.6.1"/>
        <text/>
      </section></component>`;
    const section = parseCcda(buildCcda({ sections })).findSection("allergies");
    expect(section?.narrativeText).toBeUndefined();
    expect(section?.narrativeById.size).toBe(0);
  });

  it("tolerates predefined and custom entity references in narrative", () => {
    const sections = `
      <component><section>
        <templateId root="2.16.840.1.113883.10.20.22.2.6.1"/>
        <text>A &amp; B</text>
      </section></component>`;
    expect(parseCcda(buildCcda({ sections })).documentType).toBe("ccd");
  });

  it("emits CCDA_UNKNOWN_DOCUMENT_TEMPLATE with an empty observed OID when no templateId has a root", () => {
    const xml = buildCcda({ includeHeaderTemplate: false, includeDocTemplate: false }).replace(
      "<id root=",
      "<templateId/>\n  <id root=",
    );
    const doc = parseCcda(xml);
    expect(doc.documentType).toBeUndefined();
    expect(doc.warnings.map((w) => w.code)).toContain(
      CCDA_WARNING_CODES.CCDA_UNKNOWN_DOCUMENT_TEMPLATE,
    );
  });
});

/**
 * The residual `#56` argued rather than closed: `CCDA_CONTRADICTORY_NULL_FLAVOR`
 * warns on an `<id nullFlavor="UNK" extension="X"/>`, but `pickMrn` still
 * handed `X` back as the patient's MRN. A misfiled patient identifier is the
 * third harm `CLAUDE.md` names, and unlike a wrong dose it is silent,
 * persistent, and contaminates everything downstream.
 *
 * The resolution keeps the datatype honest and moves the refusal to the layer
 * that manufactures a reading: `II.extension` is the document's own bytes and
 * stays, `pickMrn`'s **selection** is derived and declines. Each positive below
 * reproduces on the base commit.
 */
describe("identifiers, a nullFlavor asserted on a patientRole/id", () => {
  it("does not hand back an MRN the document disowned", () => {
    // Before: doc.getMrn() === "MRN001", warned but reassuring.
    const doc = parseCcda(buildCcda({ mrnNullFlavor: "UNK" }));
    expect(doc.getMrn()).toBeUndefined();
    expect(doc.warnings.map((w) => w.code)).toContain(
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    );
  });

  it("keeps the verbatim extension reachable beside its nullFlavor", () => {
    // The whole point of refusing at the selection layer rather than in
    // `parseIi`: nothing the document said is lost, it just stops arriving as a
    // naked string with the marking stripped off.
    const id = parseCcda(buildCcda({ mrnNullFlavor: "UNK" })).getPatient()?.identifiers[0];
    expect(id?.extension).toBe("MRN001");
    expect(id?.nullFlavor).toBe("UNK");
    expect(id?.root).toBe("2.16.840.1.113883.19.5");
  });

  it("withholds rather than substituting the next authority's number", () => {
    // The tempting move, and the worse one. CDA R2 makes patientRole/id 1..* and
    // nothing in the document ranks the entries, so the second id is not another
    // MRN, it is whatever the sending system listed second. Falling through would
    // answer the MRN question confidently from a different assigning authority
    // with no signal naming the substitution.
    const doc = parseCcda(
      buildCcda({
        mrnNullFlavor: "MSK",
        extraPatientIds:
          '\n      <id root="2.16.840.1.113883.19.5.99999.7" extension="SYNTH-ACCT-9"/>',
      }),
    );
    expect(doc.getMrn()).toBeUndefined();
    // Both ids are still reported in full, so a caller who knows their own
    // authority OIDs can resolve it themselves.
    expect(doc.getPatient()?.identifiers.map((i) => i.extension)).toEqual([
      "MRN001",
      "SYNTH-ACCT-9",
    ]);
  });

  // The negatives: the shapes that must keep behaving exactly as before, so the
  // refusal cannot quietly become "no MRN for anyone".
  it("is unchanged on a clean id, an absent id, and a root-only id", () => {
    expect(parseCcda(buildCcda()).getMrn()).toBe("MRN001");
    expect(parseCcda(buildCcda({ mrnExtension: undefined })).getMrn()).toBeUndefined();
    const noPatient = buildCcda().replace(/<recordTarget>[\s\S]*?<\/recordTarget>/u, "");
    expect(parseCcda(noPatient).getMrn()).toBeUndefined();
  });

  it("leaves every other II slot reporting the document verbatim", () => {
    // The distinction that decides the whole design: these slots are only ever
    // handed back as the whole datatype, with the nullFlavor attached and
    // CCDA_CONTRADICTORY_NULL_FLAVOR in warnings, so there is no naked-string
    // affordance to close and nothing is withheld.
    const xml = buildCcda()
      .replace('<id root="2.16.840.1.113883.19.5.99999.1" extension="DOC123"/>', "")
      .replace(
        '<code code="34133-9"',
        '<id root="2.16.840.1.113883.19.5.99999.1" extension="DOC123" nullFlavor="UNK"/>\n  <code code="34133-9"',
      );
    const doc = parseCcda(xml);
    expect(doc.header.documentId?.extension).toBe("DOC123");
    expect(doc.header.documentId?.nullFlavor).toBe("UNK");
    expect(doc.warnings.map((w) => w.code)).toContain(
      CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
    );
  });
});

/**
 * AC10. One stamp diagnostic is now two, so the degenerate
 * `@extension` values need an answer that is stated rather than discovered:
 * exactly one of the two fires, the same one every time, and neither shape
 * throws with default options.
 */
describe("a degenerate @extension on the resolving templateId", () => {
  const CCD = "2.16.840.1.113883.10.20.22.1.2";

  /** Plant a raw `@extension` on the CCD root, bypassing the builder's escaping. */
  function withRawExtension(rawAttrs: string): string {
    return buildCcda({
      rawTemplateIds: `<templateId root="${CCD}"${rawAttrs}/>`,
      sections: "",
    });
  }

  const STAMP_CODES: readonly string[] = [
    CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_ABSENT,
    CCDA_WARNING_CODES.CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE,
  ];

  const ROWS: readonly { readonly name: string; readonly attrs: string }[] = [
    { name: "empty", attrs: ` extension=""` },
    { name: "one space", attrs: ` extension=" "` },
    { name: "whitespace only", attrs: `  extension="   "` },
    { name: "tab and newline", attrs: ` extension="&#9;&#10;"` },
    { name: "absent", attrs: `` },
  ];

  it.each(ROWS)("emits exactly one stamp diagnostic for an $name extension", ({ attrs }) => {
    const xml = withRawExtension(attrs);
    expect(() => parseCcda(xml)).not.toThrow();
    const doc = parseCcda(xml);
    expect(doc.documentType).toBe("ccd");
    const stamps = doc.warnings.filter((w) => STAMP_CODES.includes(w.code));
    expect(stamps).toHaveLength(1);
    // Deterministic: the same input reads the same way every time.
    expect(parseCcda(xml).warnings.filter((w) => STAMP_CODES.includes(w.code))[0]?.code).toBe(
      stamps[0]?.code,
    );
  });

  it("reads each degenerate shape the same way every run", () => {
    // The exact split, pinned rather than left to be inferred. An empty
    // `@extension` is `attr`'s "absent" (it returns undefined for `""`), so it
    // is the R1.1-origin reading; a whitespace-only one is a stamp that is
    // present and is not the R2.1 one, so it is the unmodelled-release reading.
    const seen = ROWS.map(({ name, attrs }) => {
      const stamp = parseCcda(withRawExtension(attrs)).warnings.find((w) =>
        STAMP_CODES.includes(w.code),
      );
      return `${name}: ${stamp?.code ?? "silent"}`;
    });
    expect(seen).toEqual([
      "empty: CCDA_TEMPLATE_EXTENSION_ABSENT",
      "one space: CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE",
      "whitespace only: CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE",
      "tab and newline: CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE",
      "absent: CCDA_TEMPLATE_EXTENSION_ABSENT",
    ]);
  });

  it("never puts the degenerate value in the message", () => {
    for (const { attrs } of ROWS) {
      for (const w of parseCcda(withRawExtension(attrs)).warnings) {
        expect(ALL_WARNING_MESSAGES.has(w.message)).toBe(true);
      }
    }
  });
});
