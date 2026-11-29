---
id: code-systems
title: Code systems and provenance
sidebar_label: Code systems
description: "How codes are read with their code system and provenance, how value-set bindings work, and what a nullFlavor beside a value means."
---

# Code systems and provenance

Slot validation (`checkCodeSlot`, exported OIDs `SNOMED_CT_OID` / `RXNORM_OID` / `ICD10_CM_OID` / `NDC_OID` / `UNII_OID` /
`NCI_ROUTE_OID` / …) is **structural recognition only**: it checks that a coded value's `@codeSystem` OID
is one expected for its slot and flags a deprecated (ICD-9) or unexpected terminology. It deliberately
does **not** verify that a code is a real member of its system: that needs licensed terminology
content (SNOMED CT / RxNorm via UMLS), which this suite never bundles. The OIDs themselves are public
identifiers, not redistributable code-system data. Bring your own terminology service for membership
checks.

**Bring-your-own terminology adapter (semantic validation).** For that last tier, `parseCcda` and
`buildCcda` accept an optional `terminology` adapter: a small, dependency-free interface
(`TerminologyAdapter`) you implement over your own licensed terminology service. `@cosyte/ccda` imports
no terminology library; it only calls the adapter you supply, and only when supplied (absent → the
recognize-only behavior above). Its shape mirrors the FHIR Terminology Module (`$validate-code`,
`$translate`) and the sibling `@cosyte/terminology` engine, so you can wire that in behind it:

```ts runnable
import type { TerminologyAdapter } from "@cosyte/ccda";

// Stands in for your own licensed SNOMED CT service.
const mySnomedService = new Set(["59621000"]);

const adapter: TerminologyAdapter = {
  // system is the C-CDA @codeSystem OID exactly as the document carries it.
  validateCode: (coding) =>
    coding.system === "2.16.840.1.113883.6.96" // SNOMED CT
      ? { valid: mySnomedService.has(coding.code) }
      : undefined, // no opinion on other systems → no warning
};

adapter.validateCode({ system: "2.16.840.1.113883.6.96", code: "59621000" }); // => { valid: true }
adapter.validateCode({ system: "2.16.840.1.113883.6.96", code: "99999999" }); // => { valid: false }
adapter.validateCode({ system: "2.16.840.1.113883.6.1", code: "2345-7" }); // => undefined
```

Pass it as `parseCcda(xml, { terminology: adapter })`. A structurally valid but non-member code then
carries `CCDA_SEMANTIC_CODE_INVALID`, surfaced verbatim, never rewritten to a "corrected" value;
[Check codes with your own terminology service](./check-codes-with-your-terminology.md) runs an
adapter like this one over a document.

The adapter can only ever **report**: a `validateCode` verdict of `{ valid: false }` raises
`CCDA_SEMANTIC_CODE_INVALID` with the code preserved verbatim (never coerced); `undefined` means "no
opinion" (silent).

> **The adapter is consulted at five coded slots only, so read a silent document carefully.** Those
> slots are the `CodeSlot` set `checkCodeSlot` recognizes: `problem`, `medication`, `allergen`, `route`,
> and `vaccine`. Every other coded value is **never handed to your adapter** and therefore can never
> raise `CCDA_SEMANTIC_CODE_INVALID`: the Results and Vital Signs LOINC codes, the procedure, encounter, and
> family-history codes, the planned-item codes for the five variants whose `code` is the planned act
> (the other two are exceptions: a planned **medication**'s `code` is the drug and a planned
> **immunization**'s is the vaccine, so those are checked at the `medication` and `vaccine` slots
> like any other), the smoking-status, functional-status, and mental-status
> observation values, the allergy propensity type, and the reaction, severity, and criticality
> observations. Within the five, the checks apply to the slot's **primary** coding; alternate codings
> carried in `<translation>` are preserved and re-serialized but are not themselves slot-checked.
> **A clean run means those five slots passed, not that the document's terminology was verified.**

A coded value at one of those slots that asserts a `@code` with **no** `@codeSystem` never reaches the
adapter, which validates a system + code pair. It is flagged `CCDA_MISSING_CODE_SYSTEM` instead, and the
system is **never inferred**, not from the slot's expected list and not from a `@codeSystemName` label,
which is display text rather than an identifier. A code without its system is not a code: `250.00` is
diabetes in ICD-9-CM and an unrelated concept elsewhere.

The mirror shape is flagged too: a slot that is **present** but asserts no usable `@code` (absent,
empty, or whitespace) **and** declares no `@nullFlavor` raises `CCDA_MISSING_CODE_VALUE`. A system without
a symbol identifies a concept no better than a symbol without a system. The `@nullFlavor` is what
separates the two cases, and a `nullFlavor`-only value stays silent: it is a _complete_ statement
("this concept is unknown"), while a value that says nothing at all leaves you unable to tell an
absent concept from one lost in transformation. An absent element is silent too, there is nothing
there to judge.

## Value-set bindings (bring your own expansions)

C-CDA binds each of those five slots to a **value set** as well as to a code system, and where the
binding is **Required** the standard states membership as a SHALL. That is a third question, and an
adapter cannot answer it: a code can be a real, active member of the right system and still sit
outside the value set the template allows.

`valueSetBinding(slot)` is this package's declaration of that binding, one row per checked slot.
Each row carries the bound value set's OID, whether C-CDA R2.1 binds it as `required` or
`preferred`, and the conformance statement, template, and artifact revision the reading was taken
from, so no binding is asserted that the normative source was not read for. Four of the five are
Required; the problem slot's is Preferred, because the Problem Observation's value only **SHOULD**
be selected from its value set:

```ts runnable
import { valueSetBinding, type ValueSetSource } from "@cosyte/ccda";

valueSetBinding("medication").valueSet; // => "2.16.840.1.113762.1.4.1010.4"
valueSetBinding("medication").strength; // => "required"
valueSetBinding("problem").strength; // => "preferred"

// Stands in for the value-set package you hold: one expansion, the route value set.
const myPackage = new Map([["2.16.840.1.113883.3.88.12.3221.8.7", new Set(["C38288"])]]);

const valueSets: ValueSetSource = {
  release: "my-value-set-package-2026.1", // rides on every finding
  isMember: ({ valueSet, coding }) => {
    const expansion = myPackage.get(valueSet);
    if (expansion === undefined) return { undetermined: true };
    return { undetermined: false, result: expansion.has(coding.code) };
  },
};

const route = "2.16.840.1.113883.3.88.12.3221.8.7";
valueSets.isMember({ valueSet: route, coding: { code: "C38288" } }); // => { undetermined: false, result: true }
valueSets.isMember({ valueSet: route, coding: { code: "C38276" } }); // => { undetermined: false, result: false }
```

Pass it as `parseCcda(xml, { valueSets })`. A non-member at a Required binding then carries
`CCDA_VALUE_SET_BINDING_VIOLATED`, with the value set OID on `valueSet` and your declared release on
`valueSetRelease`, and the document's own code is preserved verbatim, exactly as with the adapter.
[Check a coded value against its value set](./check-value-set-membership.md) runs a source like this
one over a document.

Member codes are licensed data, so this package ships **identifiers only** and never an expansion.
Three answers are possible and the third is why this is not a boolean: `undetermined: true` says the
source holds nothing for that value set, and raises `CCDA_VALUE_SET_BINDING_NOT_EVALUATED` rather than
passing in silence, because a skipped value set reads exactly like a clean one. Returning
`undefined` is "no opinion" and is silent. Supply no source and nothing is asked: membership is
never inferred from the code system alone.

## A `nullFlavor` asserted beside a value

`<doseQuantity nullFlavor="UNK" value="10" unit="mg"/>` says two incompatible things: this quantity is
unknown, and this quantity is 10 mg. The parser flags it `CCDA_CONTRADICTORY_NULL_FLAVOR` (safety-critical,
so no profile can tolerate it) and **resolves the contradiction against the number**:

```ts runnable
import { parseCcda, CCDA_WARNING_CODES } from "@cosyte/ccda";

// Synthetic progress note: invented patient, fake OIDs and ids.
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.9" extension="2015-08-01"/>
  <id root="2.16.840.1.113883.19.5.99999.1" extension="DOC-0014"/>
  <code code="11506-3" codeSystem="2.16.840.1.113883.6.1"/>
  <title>Synthetic progress note</title>
  <effectiveTime value="20240101"/>
  <recordTarget><patientRole>
    <id root="2.16.840.1.113883.19.5" extension="MRN-00042" assigningAuthorityName="Sample Hospital"/>
    <patient><name><given>Jane</given><family>Doe</family></name>
    <administrativeGenderCode code="F" codeSystem="2.16.840.1.113883.5.1"/></patient>
  </patientRole></recordTarget>
  <component><structuredBody>
    <component><section>
      <templateId root="2.16.840.1.113883.10.20.22.2.1.1" extension="2014-06-09"/>
      <code code="10160-0" codeSystem="2.16.840.1.113883.6.1"/>
      <title>Medications</title>
      <text><content ID="m1">Lisinopril</content></text>
      <entry><substanceAdministration classCode="SBADM" moodCode="EVN">
        <templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/>
        <id root="2.16.840.1.113883.19.5.99999.2" extension="MED-1"/>
        <statusCode code="active"/>
        <effectiveTime xsi:type="IVL_TS"><low value="20240101"/></effectiveTime>
        <routeCode code="C38288" codeSystem="2.16.840.1.113883.3.26.1.1"/>
        <doseQuantity nullFlavor="UNK" value="10" unit="mg"/>
        <consumable><manufacturedProduct classCode="MANU">
          <templateId root="2.16.840.1.113883.10.20.22.4.23" extension="2014-06-09"/>
          <manufacturedMaterial>
            <code code="314076" codeSystem="2.16.840.1.113883.6.88" displayName="Lisinopril 10 MG Oral Tablet"/>
          </manufacturedMaterial>
        </manufacturedProduct></consumable>
      </substanceAdministration></entry>
    </section></component>
  </structuredBody></component>
</ClinicalDocument>`;

const doc = parseCcda(xml);
const dose = doc.getMedications()[0]?.dose;
dose?.value; // => undefined
dose?.raw; // => "10"
dose?.unit; // => "mg"
dose?.nullFlavor; // => "UNK"
doc.warnings.some((w) => w.code === CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR); // => true
```

`dose.value` is `undefined`, not 10.

Nothing the document said is lost. What is withheld is the reading the parser would have
_manufactured_ from it: `value` is a `number` derived from `raw`, and `raw` is still right there. This
is the same rule `CCDA_MALFORMED_DATETIME` already applies one datatype over, where `TS` keeps `raw` and
drops the parsed `date`.

The warning itself is **class-wide**: `PQ`, `TS`, `IVL_PQ`, `IVL_TS`, `CD`, `II`, `ST`, `ED`, and `BL`
all route their `nullFlavor` through one check, as do the `INT` and `ST` arms of an observation
`<value>` (the slot that carries lab values and assessment-scale scores), which are parsed inline
rather than through the datatype layer.

**Where the withholding applies, and where it does not.** `PQ.value`, `TS.date`, and an `integer`
observation value's `value` are withheld, because they are the places in the model where a verbatim
copy survives beside a derived reading (the `integer` value carries `raw` for exactly this reason, as
`PQ` does). On `CD`, `II`, `ST`, `ED`, and `BL` the value-bearing field **is** the document's own text
(`@code`, `@extension`, the element's content) with no second copy, so withholding it would delete
what the document said rather than decline to embellish it. Those keep the field: a contradicted
`allergy.allergen.code` still returns the code, with `nullFlavor` on the same object and the warning
in `doc.warnings`.

**Where a derived reading exists above the datatype, it is withheld there instead.** The one place
this model manufactures an identifier out of an `II` is `pickMrn` (behind `getMrn()`), which
_selects_ one `<id>` from a list and flattens it to a bare `string` with the `nullFlavor` gone. So
`getMrn()` withholds when the first `patientRole/id` is null-marked:

```ts runnable
import { parseCcda } from "@cosyte/ccda";

// Synthetic header-only CCD: invented patient, fake OIDs and ids.
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <id root="2.16.840.1.113883.19.5.99999.1" extension="DOC-0015"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/>
  <title>Synthetic CCD</title>
  <effectiveTime value="20240101"/>
  <recordTarget><patientRole>
    <id nullFlavor="UNK" root="2.16.840.1.113883.19.5" extension="MRN001"/>
    <patient><name><given>Jane</given><family>Doe</family></name>
    <administrativeGenderCode code="F" codeSystem="2.16.840.1.113883.5.1"/></patient>
  </patientRole></recordTarget>
</ClinicalDocument>`;

const doc = parseCcda(xml);
doc.getMrn(); // => undefined
doc.getPatient()?.identifiers[0]?.extension; // => "MRN001"
doc.getPatient()?.identifiers[0]?.nullFlavor; // => "UNK"
```

The document marked that `<id>` unknown, so `getMrn()` gives no MRN, while the identifier itself is
still there in full.

It withholds rather than falling through to the next `<id>`. CDA R2 makes `patientRole/id` `1..*`
and nothing in the document ranks the entries, so the second id is not another MRN, it is whatever
the sending system listed second, often a plan member number, an account number, or the SSN under
`2.16.840.1.113883.4.1`. Substituting it would answer confidently from a different assigning
authority with no signal naming the substitution. A caller who knows their own authority OIDs can
resolve it from `getPatient()?.identifiers`, which still reports every id in full.

The other identity slots (`ClinicalDocument.id`, `setId`, `parentDocument/id`, entry-level `<id>`s)
are only ever reported as the whole datatype beside the warning, so there is no naked value to
withhold. `templateId` is the stated exception: document- and section-type recognition does derive a
reading from its `@root`, so a null-marked `templateId` still resolves a document type. That is
deliberate, a `templateId` is a conformance assertion about the document's shape rather than an
identifier for a person or a record, so a mis-read costs a spurious `CCDA_REQUIRED_SECTION_MISSING`, not
a misattributed clinical fact. On the emit side, `editCcda` refuses to stamp an `RPLC` revision from
a null-marked `ClinicalDocument.id` (`CcdaEditError` `CCDA_EDIT_SOURCE_MISSING_ID`) rather than copy
`root`/`extension` forward and drop the marking.

Only a _value-bearing_ assertion contradicts. Metadata that qualifies a null value is coherent and
stays silent: a `PQ` `@unit` with no `@value` (a dimension without a magnitude), an `II` `@root` with
no `@extension` (a namespace without a local identifier), and a `CD`'s `originalText`,
`<translation>`, `displayName`, or bare `@codeSystem`, which is the documented C-CDA idiom for "not
codable in the bound value set, here is the source text or an alternate coding".

**Provenance:** no normative SHALL is cited for this, and none is invented. The CDA R2 schema declares
`nullFlavor` and the value attributes independently, so the shape is schema-valid. The rule rests on
HL7 v3 datatype semantics, where `nullFlavor` marks an _exceptional value_, one with no proper value,
and on the harm ordering: of the two readings, the reassuring one is the one that can hurt a patient.

The interface also declares an optional `translate` (`$translate`) method. `buildCcda` consults it at
the same five slots (problem value, allergen, medication drug and route, and vaccine and route) and emits
any returned coding as a spec-clean CDA R2 `<translation>` alternate **beside** the primary code, an
_additional_ coding, never a substitution:

```ts runnable
import { buildCcda, type TerminologyAdapter } from "@cosyte/ccda";

const adapter: TerminologyAdapter = {
  validateCode: () => ({ valid: true }),
  // Map a SNOMED problem to an ICD-10-CM alternate; anything else is unmapped (never fabricated).
  translate: (coding) =>
    coding.code === "38341003" // Hypertension (SNOMED CT)
      ? {
          unmapped: false,
          matches: [
            {
              target: {
                system: "2.16.840.1.113883.6.90",
                code: "I10",
                display: "Essential hypertension",
              },
              relationship: "equivalent",
            },
          ],
        }
      : { unmapped: true },
};

const init = {
  patient: { mrn: "MRN-00042" },
  problems: [{ problem: { code: "38341003", displayName: "Hypertension" } }],
};
const doc = buildCcda(init, { terminology: adapter });

// The problem <value> now carries a <translation> alongside its verbatim SNOMED code;
// the parse reads the primary code unchanged and surfaces the alternate in CD.translation.
const value = doc.getProblems()[0]?.problems[0]?.value;
value?.code; // => "38341003"
value?.translation?.[0]?.code; // => "I10"
```

Here too the adapter can only ever **add**: `translate` returning `undefined` (no opinion) or
`{ unmapped: true }` emits no `<translation>` and leaves output byte-identical, only a target whose
`relationship` is `"equivalent"` is written, and the primary code is never rewritten to satisfy it. The Results and Vital Signs LOINC codes, the reaction / severity /
criticality observations, and the procedure, encounter, planned-item and family-history codes are **not**
wired for `<translation>` emission, and neither is the section-rebuild path `editCcda` uses.

## How-to guides that apply this

- [Check codes with your own terminology service](./check-codes-with-your-terminology.md).
- [Check a coded value against its value set](./check-value-set-membership.md).
