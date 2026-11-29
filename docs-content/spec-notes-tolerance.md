---
id: spec-notes-tolerance
title: Tolerance and the warning model
sidebar_label: Tolerance and warnings
description: "The tolerance tiers and the warning-code model that turn a vendor deviation into a coded warning instead of a failure."
---

# Tolerance tiers and the warning-code model

`@cosyte/ccda` follows the Cosyte parser archetype's **tiered tolerance** model. Real-world C-CDA is
vendor-quirky; the parser is liberal on input (Postel's Law) so a deviation becomes a **warning you
triage**, not an exception that halts your pipeline, while a genuinely unrecoverable or hostile
document is a hard failure.

## The tiers

| Tier      | Behavior                                                                                                                         | Example                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **0 / 1** | Accepted silently: conformant or trivially recoverable.                                                                          | A section recognized by its `templateId`.                                                |
| **2**     | **Warning** with a stable code + bounded structural position; recovery continues. Escalates to a throw under `{ strict: true }`. | An unrecognized section LOINC code, a missing `doseQuantity`, a code/narrative mismatch. |
| **3**     | **Fatal**: a thrown `CcdaParseError`, always (even in lenient mode).                                                             | XML that does not parse, a non-`ClinicalDocument` root, a security tripwire.             |

## The warning-code model

Every Tier-2 warning carries a **stable string code** (`CCDA_WARNING_CODES.*`), a `message`, and a
structural `position`. Consumers branch on `w.code`, so **renaming a code is a breaking change**.

The `message` comes whole from a frozen registry and **interpolates nothing**: no warning factory takes
a value parameter, so no attribute value, coded token, or element name from the document can reach one.
A handful of codes carry a variant per closed-set key (which `CodeSlot`, which catalog section), and
those variants are generated from the parser's own tables. The `position` is bounded rather than
copied: `path` is echoed only for an element name this parser navigates, `sectionCode` only for a
LOINC-shaped code, and `templateId` only for a token shaped like an HL7 v3 UID. So you can log the
whole `.warnings` array without leaking PHI.

`sectionCode` and `templateId` are carried by a **short list** of codes and no others, which is what
you need to know before narrowing a profile tolerance with `match`. `sectionCode` comes with
`CCDA_UNKNOWN_SECTION_CODE`, `CCDA_SECTION_MATCHED_BY_LOINC_FALLBACK` and `CCDA_SUBJECT_CONTEXT_OVERRIDE`; `templateId` comes with those two
(the section's first `<templateId>` root) and with the two document-level stamp codes,
`CCDA_TEMPLATE_EXTENSION_ABSENT` and `CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE` (the matched document-type
root, which is the one template either warning is about). Everything else carries neither, so a
`match` keyed on one of them elsewhere applies to nothing rather than to everything. That includes
`CCDA_MISSING_TEMPLATE_ID`, which has no template to name, `CCDA_UNKNOWN_DOCUMENT_TEMPLATE`, whose subject is
the whole `templateId` set rather than any one root, and `CCDA_REQUIRED_SECTIONS_NOT_EVALUATED`, whose
subject is the document's whole obligation.

## The version stamp, and what a profile may quiet about it

The two stamp codes are deliberately separate, and which one you may tolerate is a decision about
your own pipeline rather than a formality:

- `CCDA_TEMPLATE_EXTENSION_ABSENT` means the resolving `templateId` carried **no** `@extension` at all.
  That is the R1.1-origin shape, which a certified receiver must accept, and the built-in
  `legacyR11` profile tolerates it on exactly that grounding.
- `CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE` means it carried a stamp that is **not** the R2.1 one, so
  the document was written for a release these tables do not model. **`legacyR11` does not tolerate
  it**, and that omission is deliberate: a receive-tolerance profile for documents from the past has
  no business silencing a stamp from the future. Neither code is safety-critical, so a consumer who
  has actually read the later guide can still write their own profile for it, with their own
  provenance, which is what `defineCcdaProfile` is for.

Neither code is a refusal. A stamp this package does not model is a warning, the document is parsed
leniently, and its clinical reading is unchanged; what stops is the R2.1-scoped conformance claim
(`CCDA_REQUIRED_SECTIONS_NOT_EVALUATED`). Under `{ strict: true }` both escalate to a throw exactly as
every other Tier-2 warning does, which is the caller's own opt-in and not a new behavior here.

A stamp a message **names** always comes from this package's own closed table (`CCDA_RELEASE_STAMPS`),
never from the document: a sender-controlled `@extension` selects the generic wording, which names no
stamp at all.

Most of the specifics a message used to name are still on the model: a section's `<code>` is on
`section.code`, a unit on `PQ.unit`, an unmodelled datatype's raw text on the observation value. Two
are not, and it is worth naming them rather than implying the model covers everything.
`CCDA_MULTIPLE_EFFECTIVE_TIMES_UNRESOLVED` no longer says how many siblings it could not classify and no
model field counts them, so that number is only in the source. And a `CCDA_PROFILE_QUIRK_APPLIED` carries
the tolerated warning's `code` and `position` but not its text, so where the original had a per-slot
wording (which `CodeSlot` an `CCDA_UNEXPECTED_CODE_SYSTEM` was about) the slot is not recoverable from the
re-badged warning. In every case `doc.toString()` re-emits the parsed DOM byte-for-byte.

Warnings are collected on `doc.warnings` and also delivered live to the `onWarning` callback, in
emission order. That is the order they are found in, with one exception: `CCDA_UNKNOWN_NAMESPACE_PREFIX`
is found before the model is built and emitted last, after it.

```ts runnable
import { parseCcda, CCDA_WARNING_CODES } from "@cosyte/ccda";

// A medication with no doseQuantity and no routeCode: both safety-critical, both flagged.
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.9" extension="2015-08-01"/>
  <id root="2.16.840.1.113883.19.5.99999.1" extension="DOC-0005"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/>
  <title>Synthetic Progress Note</title>
  <effectiveTime value="20240101"/>
  <recordTarget><patientRole>
    <id root="2.16.840.1.113883.19.5" extension="MRN-00042" assigningAuthorityName="Sample Hospital"/>
    <patient>
      <name><given>Jane</given><family>Doe</family></name>
      <administrativeGenderCode code="F" codeSystem="2.16.840.1.113883.5.1"/>
    </patient>
  </patientRole></recordTarget>
  <component><structuredBody>
    <component><section>
      <templateId root="2.16.840.1.113883.10.20.22.2.1.1" extension="2014-06-09"/>
      <code code="10160-0" codeSystem="2.16.840.1.113883.6.1"/>
      <title>Medications</title>
      <text><content ID="m1">Aspirin</content></text>
      <entry><substanceAdministration classCode="SBADM" moodCode="EVN">
        <templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/>
        <statusCode code="active"/>
        <consumable><manufacturedProduct classCode="MANU">
          <templateId root="2.16.840.1.113883.10.20.22.4.23" extension="2014-06-09"/>
          <manufacturedMaterial><code code="1191" codeSystem="2.16.840.1.113883.6.88" displayName="Aspirin"/></manufacturedMaterial>
        </manufacturedProduct></consumable>
        <text><reference value="#m1"/></text>
      </substanceAdministration></entry>
    </section></component>
  </structuredBody></component>
</ClinicalDocument>`;

const collected: string[] = [];
const doc = parseCcda(xml, { onWarning: (w) => collected.push(w.code) });

// The drug is read; the missing safety-critical fields are preserved-as-absent, never defaulted.
doc.getMedications()[0]?.drug?.code; // => "1191"
doc.getMedications()[0]?.dose; // => undefined
doc.warnings.some((w) => w.code === CCDA_WARNING_CODES.CCDA_MISSING_DOSE_QUANTITY); // => true
doc.warnings.some((w) => w.code === CCDA_WARNING_CODES.CCDA_MISSING_ROUTE_CODE); // => true
collected.length; // => 2
```

## Strict mode

`{ strict: true }` escalates the **first** tolerated Tier-2 deviation to a thrown `CcdaParseError`
carrying the same code: a spec-conformance gate for a trusted sender. Fail-safe by design: a clean,
conformant document parses identically in both modes.

## Fatal codes (always throw)

Seven Tier-3 codes are unrecoverable and throw a `CcdaParseError` regardless of `strict`. The first
five are **security fatals** raised by the XML substrate before/while building the DOM, the
load-bearing defense against hostile XML:

| Fatal code                          | Meaning                                                      |
| ----------------------------------- | ------------------------------------------------------------ |
| `CCDA_XXE_OR_DTD_PRESENT`           | The document declared a DTD or an external entity.           |
| `CCDA_ENTITY_EXPANSION_LIMIT`       | Too many `&…;` entity references (billion-laughs).           |
| `CCDA_INPUT_SIZE_LIMIT_EXCEEDED`    | Decoded input exceeds the byte cap.                          |
| `CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED` | Element nesting too deep.                                    |
| `CCDA_NODE_COUNT_LIMIT_EXCEEDED`    | Too many element nodes.                                      |
| `CCDA_NOT_WELL_FORMED_XML`          | The bytes did not parse as XML.                              |
| `CCDA_NOT_A_CLINICAL_DOCUMENT`      | Well-formed, but the root element is not `ClinicalDocument`. |

Narrow on `err.code`:

```ts runnable
import { parseCcda, CcdaParseError, CCDA_FATAL_CODES } from "@cosyte/ccda";

let code: string | undefined;
try {
  // Well-formed XML, but the root is not a ClinicalDocument.
  parseCcda("<Foo>hello</Foo>");
} catch (err) {
  if (err instanceof CcdaParseError) code = err.code;
}
code; // => "CCDA_NOT_A_CLINICAL_DOCUMENT"
code === CCDA_FATAL_CODES.CCDA_NOT_A_CLINICAL_DOCUMENT; // => true
```

The safety caps (`maxInputBytes`, `maxDepth`, `maxNodeCount`, `maxEntityExpansions`) have library
defaults. Tighten them via `ParseCcdaOptions.limits`; a limit cannot be raised, and a value above a
default resolves to that default.

## How-to guides that apply this

- [Triage warnings](./triage-warnings.md).
- [Apply a vendor profile](./apply-a-vendor-profile.md).
- [Handle a code that disagrees with its narrative](./handle-code-narrative-conflicts.md).
