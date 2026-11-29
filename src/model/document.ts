/**
 * `CcdaDocument`, the immutable parsed-document model produced by `parseCcda`.
 * It ties the parsed pieces together: the recognized {@link DocumentType}
 * (from the root `templateId` OID, with the R2.1 `@extension` stamp checked),
 * the US Realm {@link CcdaHeader}, the framed top-level {@link CcdaSection}s
 * from a `structuredBody` (or the quarantined `nonXMLBody` content for an
 * unstructured document), and the lenient-parse warnings, frozen at the model
 * boundary so callers cannot mutate parser output after handoff.
 *
 * The convenience accessors (`getPatient`, `getMrn`, `findSection`,
 * `allSections`) answer the archetype's "whose document, what kind, what's in
 * it" in one call without re-walking the DOM.
 */

import { child, children, positionOf } from "./dom.js";
import { buildHeader, type CcdaHeader, type CcdaPatient } from "./header.js";
import { buildSection, type CcdaSection } from "./section.js";
import {
  extractClinical,
  type AllergyConcern,
  type Encounter,
  type FamilyHistory,
  type Immunization,
  type Medication,
  type PlannedItem,
  type Problem,
  type Procedure,
  type ProblemConcern,
  type ResultOrganizer,
  type SmokingStatus,
  type StatusObservation,
  type VitalSignsOrganizer,
} from "./entries/index.js";
import { parseEd, type ED } from "./types/ed.js";
import { boundTemplateId, parseIi, type II } from "./types/ii.js";
import type { ParseCtx } from "./types/_shared.js";
import { pickMrn } from "../helpers/pick-mrn.js";
import {
  documentTypeForOid,
  PATIENT_GENERATED_DOCUMENT_OID,
  R21_EXTENSION,
  readTemplateStamp,
  type DocumentType,
  type TemplateStampReading,
} from "../parser/templates.js";
import { missingRequiredSections, requiredSectionStatus } from "../parser/required-sections.js";
import { safeDerivedToken } from "../parser/tokens.js";
import type { CcdaPosition } from "../parser/types.js";
import {
  missingTemplateId,
  requiredSectionMissing,
  requiredSectionsNotEvaluated,
  templateExtensionAbsent,
  templateExtensionUnmodeledRelease,
  unknownDocumentTemplate,
} from "../parser/warnings.js";
import type { CcdaWarning } from "../parser/warnings.js";
import type { Element } from "@xmldom/xmldom";

/**
 * Constructor init for {@link CcdaDocument}. Produced by {@link buildDocument}
 * (the parts) plus the orchestrator's accumulated `warnings`. Optional keys are
 * omitted (never set to `undefined`) per `exactOptionalPropertyTypes`.
 *
 * @example
 * ```ts
 * import type { CcdaDocumentInit } from "@cosyte/ccda";
 * const init: CcdaDocumentInit = {
 *   templateIds: [],
 *   header: { recordTargets: [], relatedDocuments: [] },
 *   sections: [],
 *   problems: [],
 *   medications: [],
 *   allergies: [],
 *   results: [],
 *   vitals: [],
 *   immunizations: [],
 *   procedures: [],
 *   encounters: [],
 *   smokingStatus: [],
 *   plannedItems: [],
 *   functionalStatus: [],
 *   mentalStatus: [],
 *   familyHistory: [],
 *   pastMedicalHistory: [],
 *   warnings: [],
 * };
 * ```
 */
export interface CcdaDocumentInit {
  readonly documentType?: DocumentType;
  readonly templateIds: readonly II[];
  readonly header: CcdaHeader;
  readonly sections: readonly CcdaSection[];
  readonly problems: readonly ProblemConcern[];
  readonly medications: readonly Medication[];
  readonly allergies: readonly AllergyConcern[];
  readonly results: readonly ResultOrganizer[];
  readonly vitals: readonly VitalSignsOrganizer[];
  readonly immunizations: readonly Immunization[];
  readonly procedures: readonly Procedure[];
  readonly encounters: readonly Encounter[];
  readonly smokingStatus: readonly SmokingStatus[];
  readonly plannedItems: readonly PlannedItem[];
  readonly functionalStatus: readonly StatusObservation[];
  readonly mentalStatus: readonly StatusObservation[];
  readonly familyHistory: readonly FamilyHistory[];
  readonly pastMedicalHistory: readonly Problem[];
  readonly nonXmlBody?: ED;
  readonly warnings: readonly CcdaWarning[];
  /**
   * The {@link CcdaProfile} applied at parse time (its `name` + resolved
   * `lineage`), or absent when no profile was active. Attribution only, the
   * profile's effect is already reflected in `warnings` (tolerated deviations
   * re-badged `CCDA_PROFILE_QUIRK_APPLIED`, flagged `expected`).
   */
  readonly profile?: ProfileAttribution;
  /**
   * The spec-clean XML returned by {@link CcdaDocument.toString}. A document
   * `parseCcda` returns has its XML without this field (written from the
   * source the first time it is asked for); absent for a hand-constructed
   * document, which therefore cannot be serialized.
   *
   * @internal
   */
  readonly serialized?: string;
}

/**
 * PHI-free attribution for the {@link CcdaProfile} a document was parsed under,
 * just the profile's `name` and resolved `lineage`, not the whole profile
 * object. Mirrors the sibling `@cosyte/hl7` `msg.profile` shape.
 *
 * @example
 * ```ts
 * import { parseCcda, ccdaProfiles } from "@cosyte/ccda";
 * const doc = parseCcda(xml, { profile: ccdaProfiles.smartScorecard });
 * console.log(doc.profile?.name); // "smartScorecard"
 * ```
 */
export interface ProfileAttribution {
  readonly name: string;
  readonly lineage: readonly string[];
}

/**
 * The mark every {@link CcdaDocument} carries on its prototype. It is a registered symbol, so a
 * document made by the CommonJS build still reads as a document to the ES module build (and the
 * reverse), where an `instanceof` check would refuse it. @internal
 */
const DOCUMENT_BRAND: unique symbol = Symbol.for("@cosyte/ccda.CcdaDocument");

/**
 * Whether `value` is a {@link CcdaDocument} made by this package, from either of its builds. A
 * plain object with a `toString` is not one, whatever it returns.
 *
 * @internal
 */
export function isCcdaDocument(value: unknown): value is CcdaDocument {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { readonly [DOCUMENT_BRAND]?: unknown })[DOCUMENT_BRAND] === true
  );
}

/**
 * A document's XML text: the string, or the function that writes it on first use. Exactly one of
 * the two is set; `toString` swaps the writer for its string the first time it runs.
 *
 * @internal
 */
interface DocumentText {
  value?: string;
  write?: (() => string) | undefined;
  /**
   * Whether the text is known to be written as the writer writes it (`TreeDocument.writtenEnd`
   * of its read is its length) and to pass the default limits, so an edit can be made on it
   * without reading it into a tree first (`../edit/text-read.ts`).
   */
  written?: boolean;
}

/** Set a document's text; assigned in the class's static block, which can reach `#text`. @internal */
let attachText: (doc: CcdaDocument, text: DocumentText) => void;

/** A document's text, if it has one this class can reach; assigned in the same static block. @internal */
let textOf: (doc: CcdaDocument) => DocumentText | undefined;

/**
 * Construct a document whose XML is written by `write` the first time `toString` asks for it, and
 * then kept. `parseCcda` passes a function that builds the source's DOM again and serializes it,
 * so a parse that never asks for its XML never writes it. The text is the same either way: the
 * same source read by the same parser gives the same tree, and the same tree the same XML.
 *
 * Not on the package entry point: `CcdaDocumentInit` keeps its one `serialized` string, and this
 * is the internal way to set the text lazily without adding a public field.
 *
 * @internal
 */
export function documentWithText(
  init: CcdaDocumentInit,
  write: () => string,
  written = false,
): CcdaDocument {
  const doc = new CcdaDocument(init);
  attachText(doc, written ? { write, written } : { write });
  return doc;
}

/**
 * A document whose XML is `serialized`, as `new CcdaDocument({ ...init, serialized })` makes it,
 * with `written` recorded beside it (see {@link writtenXml}).
 *
 * @internal
 */
export function documentWithXml(
  init: CcdaDocumentInit,
  serialized: string,
  written: boolean,
): CcdaDocument {
  const doc = new CcdaDocument({ ...init, serialized });
  if (written) markWritten(doc);
  return doc;
}

/**
 * The document's XML when it is known to be written as the writer writes it and to pass the
 * default limits (the parse that made the document found it so, or an edit of it did), else
 * `undefined`. Writes the XML first if it has not been written yet.
 *
 * @internal
 */
export function writtenXml(doc: CcdaDocument): string | undefined {
  return textOf(doc)?.written === true ? doc.toString() : undefined;
}

/**
 * Record that the document's XML, as `toString` returns it, is written as the writer writes it
 * and passes the default limits: an edit read it whole and found it so. A document made by
 * another copy of this package is left as it is.
 *
 * @internal
 */
export function markWritten(doc: CcdaDocument): void {
  const text = textOf(doc);
  if (text !== undefined) text.written = true;
}

/**
 * The immutable parsed C-CDA document. Carries the recognized identity, the
 * header, the top-level sections (empty for an unstructured document, see
 * `nonXmlBody`), and the frozen lenient-parse warnings.
 *
 * @example
 * ```ts
 * import { parseCcda } from "@cosyte/ccda";
 * const doc = parseCcda(xml);
 * console.log(doc.documentType, doc.getPatient()?.name?.family, doc.getMrn());
 * ```
 */
export class CcdaDocument {
  /** The recognized document type, or `undefined` when the root `templateId` is unrecognized/absent. */
  public readonly documentType: DocumentType | undefined;
  /** The root `templateId`s, in document order (raw recognition signal). */
  public readonly templateIds: readonly II[];
  /** The parsed US Realm Header. */
  public readonly header: CcdaHeader;
  /** Top-level framed sections from the `structuredBody`. Empty for an unstructured document. */
  public readonly sections: readonly CcdaSection[];
  /** Extracted Problem Concern Acts (across all sections). Empty when none. */
  public readonly problems: readonly ProblemConcern[];
  /** Extracted Medication Activities (across all sections). Empty when none. */
  public readonly medications: readonly Medication[];
  /** Extracted Allergy Concern Acts (across all sections). Empty when none. */
  public readonly allergies: readonly AllergyConcern[];
  /** Extracted Result Organizers, lab/diagnostic panels (across all sections). Empty when none. */
  public readonly results: readonly ResultOrganizer[];
  /** Extracted Vital Signs Organizers, vital-reading clusters (across all sections). Empty when none. */
  public readonly vitals: readonly VitalSignsOrganizer[];
  /** Extracted Immunization Activities (across all sections). Empty when none. */
  public readonly immunizations: readonly Immunization[];
  /** Extracted procedures, performed or planned (across all sections). Empty when none. */
  public readonly procedures: readonly Procedure[];
  /** Extracted Encounter Activities, visits/admissions (across all sections). Empty when none. */
  public readonly encounters: readonly Encounter[];
  /** Extracted Smoking Status observations from Social History. Empty when none. */
  public readonly smokingStatus: readonly SmokingStatus[];
  /** Extracted planned items from the Plan of Treatment, all future/ordered (across all sections). Empty when none. */
  public readonly plannedItems: readonly PlannedItem[];
  /** Extracted Functional Status findings (across all sections). Empty when none. */
  public readonly functionalStatus: readonly StatusObservation[];
  /** Extracted Mental Status findings (across all sections). Empty when none. */
  public readonly mentalStatus: readonly StatusObservation[];
  /** Extracted Family History Organizers, one per relative (across all sections). Empty when none. */
  public readonly familyHistory: readonly FamilyHistory[];
  /** Extracted Past Medical History problems, bare historical Problem Observations. Empty when none. */
  public readonly pastMedicalHistory: readonly Problem[];
  /** The quarantined `nonXMLBody` content for an unstructured document (base64 never decoded). */
  public readonly nonXmlBody: ED | undefined;
  /** Lenient-parse warnings, frozen at the model boundary. */
  public readonly warnings: readonly CcdaWarning[];
  /** The profile applied at parse time (name + lineage), or `undefined` when none was active. */
  public readonly profile: ProfileAttribution | undefined;

  /**
   * The document's spec-clean XML, written now or on first use; `undefined` for a hand-constructed
   * doc. Shared by reference with every document {@link CcdaDocument.withWarnings} derives, so the
   * text is written at most once for all of them. @internal
   */
  #text: DocumentText | undefined;

  static {
    // On the prototype rather than each instance, so a document's own keys stay its model fields.
    Object.defineProperty(this.prototype, DOCUMENT_BRAND, { value: true });
    attachText = (doc, text) => {
      doc.#text = text;
    };
    // A document made by another copy of this package (its other build) keeps its text where this
    // class cannot reach it, and has none here.
    textOf = (doc) => (#text in doc ? doc.#text : undefined);
  }

  /**
   * Construct a `CcdaDocument`. Freezes the `warnings` array (after a `slice`)
   * so callers cannot mutate parser output after handoff.
   *
   * @internal
   */
  public constructor(init: CcdaDocumentInit) {
    this.documentType = init.documentType;
    this.templateIds = init.templateIds;
    this.header = init.header;
    this.sections = init.sections;
    this.problems = init.problems;
    this.medications = init.medications;
    this.allergies = init.allergies;
    this.results = init.results;
    this.vitals = init.vitals;
    this.immunizations = init.immunizations;
    this.procedures = init.procedures;
    this.encounters = init.encounters;
    this.smokingStatus = init.smokingStatus;
    this.plannedItems = init.plannedItems;
    this.functionalStatus = init.functionalStatus;
    this.mentalStatus = init.mentalStatus;
    this.familyHistory = init.familyHistory;
    this.pastMedicalHistory = init.pastMedicalHistory;
    this.nonXmlBody = init.nonXmlBody;
    this.warnings = Object.freeze(init.warnings.slice());
    this.profile = init.profile;
    this.#text = init.serialized === undefined ? undefined : { value: init.serialized };
  }

  /**
   * Serialize this document back to spec-clean C-CDA XML, the conservative
   * *emit* half of the Postel's-Law contract. Returns the faithful re-emission
   * of the source the parser read (no silent loss of unmodeled content), with a
   * guaranteed XML declaration. Serialization is a fixed point:
   * `parseCcda(doc.toString()).toString() === doc.toString()`.
   *
   * @returns The spec-clean XML text.
   * @throws {Error} If this document was hand-constructed (not produced by
   *   {@link parseCcda}) and so retains no source document to emit.
   * @example
   * ```ts
   * const doc = parseCcda(xml);
   * const xmlOut = doc.toString();
   * ```
   */
  public toString(): string {
    const text = this.#text;
    if (text === undefined) {
      throw new Error(
        "CcdaDocument.toString: no source document retained. Only documents produced " +
          "by parseCcda can be serialized.",
      );
    }
    if (text.value === undefined) {
      // A DocumentText always carries one of the two; the writer is dropped once it has run, so
      // what it holds (the source text) is released and the string is kept instead.
      text.value = (text.write as () => string)();
      text.write = undefined;
    }
    return text.value;
  }

  /**
   * Return a **new** `CcdaDocument` with `additional` warnings appended,
   * structurally sharing every parsed field (header, sections, entries, and the
   * serialized snapshot) with this instance by reference. The original is never
   * mutated. A downstream pass (e.g. profile-aware validation) uses
   * this to annotate a document without re-parsing.
   *
   * @param additional - Warnings to append after the existing ones.
   * @returns A new document; this instance is unchanged.
   * @example
   * ```ts
   * const annotated = doc.withWarnings([
   *   { code: "CCDA_SECTION_PLACEMENT_SUSPECT", message: "...", position: {} },
   * ]);
   * // doc.warnings is unchanged; annotated.warnings has the extra entry.
   * ```
   */
  public withWarnings(additional: readonly CcdaWarning[]): CcdaDocument {
    const init: {
      documentType?: DocumentType;
      templateIds: readonly II[];
      header: CcdaHeader;
      sections: readonly CcdaSection[];
      problems: readonly ProblemConcern[];
      medications: readonly Medication[];
      allergies: readonly AllergyConcern[];
      results: readonly ResultOrganizer[];
      vitals: readonly VitalSignsOrganizer[];
      immunizations: readonly Immunization[];
      procedures: readonly Procedure[];
      encounters: readonly Encounter[];
      smokingStatus: readonly SmokingStatus[];
      plannedItems: readonly PlannedItem[];
      functionalStatus: readonly StatusObservation[];
      mentalStatus: readonly StatusObservation[];
      familyHistory: readonly FamilyHistory[];
      pastMedicalHistory: readonly Problem[];
      nonXmlBody?: ED;
      profile?: ProfileAttribution;
      warnings: readonly CcdaWarning[];
    } = {
      templateIds: this.templateIds,
      header: this.header,
      sections: this.sections,
      problems: this.problems,
      medications: this.medications,
      allergies: this.allergies,
      results: this.results,
      vitals: this.vitals,
      immunizations: this.immunizations,
      procedures: this.procedures,
      encounters: this.encounters,
      smokingStatus: this.smokingStatus,
      plannedItems: this.plannedItems,
      functionalStatus: this.functionalStatus,
      mentalStatus: this.mentalStatus,
      familyHistory: this.familyHistory,
      pastMedicalHistory: this.pastMedicalHistory,
      warnings: [...this.warnings, ...additional],
    };
    if (this.documentType !== undefined) init.documentType = this.documentType;
    if (this.nonXmlBody !== undefined) init.nonXmlBody = this.nonXmlBody;
    if (this.profile !== undefined) init.profile = this.profile;
    const annotated = new CcdaDocument(init);
    annotated.#text = this.#text;
    return annotated;
  }

  /**
   * The first `recordTarget` patient, or `undefined` when the document carries
   * none. A document with multiple record targets emits
   * `CCDA_MULTIPLE_RECORD_TARGETS` at parse time; this returns the first.
   *
   * @example
   * ```ts
   * const p = doc.getPatient();
   * console.log(p?.name?.family ?? "unknown patient");
   * ```
   */
  public getPatient(): CcdaPatient | undefined {
    return this.header.recordTargets[0];
  }

  /**
   * The patient's MRN string, the **first** `patientRole/id` extension (see
   * {@link pickMrn}). `undefined` when there is no patient, when that id has no
   * `extension`, or when it carries a `nullFlavor`: the document disowned that
   * identifier, and a bare `string` return has nowhere to carry the marking that
   * qualified it. It withholds rather than falling through to the next `<id>`,
   * since nothing in a C-CDA ranks `patientRole/id` entries and the next one is
   * as likely to be an account or member number. The verbatim value is still
   * reachable at `getPatient()?.identifiers`, where the `nullFlavor` travels
   * with it.
   *
   * @example
   * ```ts
   * console.log(doc.getMrn() ?? "no MRN");
   * ```
   */
  public getMrn(): string | undefined {
    const patient = this.getPatient();
    return patient === undefined ? undefined : pickMrn(patient.identifiers);
  }

  /**
   * Find the first recognized section with the given catalog `key`, searching
   * top-level sections then their subsections (depth-first). Returns
   * `undefined` when no recognized section matches.
   *
   * @example
   * ```ts
   * const allergies = doc.findSection("allergies");
   * console.log(allergies?.narrativeText);
   * ```
   */
  public findSection(key: string): CcdaSection | undefined {
    for (const section of this.allSections()) {
      if (section.key === key) return section;
    }
    return undefined;
  }

  /**
   * Every section in the document, flattened depth-first (top-level sections
   * followed by their nested subsections). Order is document order.
   *
   * @example
   * ```ts
   * for (const s of doc.allSections()) console.log(s.key ?? "(unrecognized)");
   * ```
   */
  public allSections(): readonly CcdaSection[] {
    const out: CcdaSection[] = [];
    const visit = (section: CcdaSection): void => {
      out.push(section);
      for (const sub of section.subsections) visit(sub);
    };
    for (const section of this.sections) visit(section);
    return out;
  }

  /**
   * The patient's Problem Concern Acts, each wrapping one or more coded
   * problems with an active/resolved status. Empty when the document carries no
   * Problems entries.
   *
   * @example
   * ```ts
   * const active = doc.getProblems().filter((c) => c.status === "active");
   * console.log(active[0]?.problems[0]?.value?.code);
   * ```
   */
  public getProblems(): readonly ProblemConcern[] {
    return this.problems;
  }

  /**
   * The patient's Medication Activities, each carrying the RxNorm drug, dose,
   * route, and timing. Empty when the document carries no Medications entries.
   *
   * @example
   * ```ts
   * for (const m of doc.getMedications()) console.log(m.drug?.code, m.dose?.value);
   * ```
   */
  public getMedications(): readonly Medication[] {
    return this.medications;
  }

  /**
   * The patient's Allergy Concern Acts, each wrapping one or more
   * allergy/intolerance observations (including the "No Known Allergies"
   * negated form). Empty when the document carries no Allergies entries.
   *
   * @example
   * ```ts
   * const nka = doc.getAllergies().some((c) => c.allergies.some((a) => a.noKnownAllergy));
   * ```
   */
  public getAllergies(): readonly AllergyConcern[] {
    return this.allergies;
  }

  /**
   * The patient's Result Organizers, lab/diagnostic panels, each carrying its
   * member Result Observations with UCUM-checked values and reference ranges.
   * Empty when the document carries no Results entries.
   *
   * @example
   * ```ts
   * for (const panel of doc.getResults())
   *   for (const r of panel.results) console.log(r.code?.code, r.interpretation?.code);
   * ```
   */
  public getResults(): readonly ResultOrganizer[] {
    return this.results;
  }

  /**
   * The patient's Vital Signs Organizers, reading clusters, each carrying its
   * member Vital Sign Observations with UCUM-checked `PQ` values. Empty when the
   * document carries no Vital Signs entries.
   *
   * @example
   * ```ts
   * for (const cluster of doc.getVitals())
   *   for (const v of cluster.vitals) console.log(v.code?.code, v.value);
   * ```
   */
  public getVitals(): readonly VitalSignsOrganizer[] {
    return this.vitals;
  }

  /**
   * The patient's Immunization Activities, each carrying the CVX vaccine, dose,
   * route, and date (including the `refused` not-administered form). Empty when
   * the document carries no Immunizations entries.
   *
   * @example
   * ```ts
   * const given = doc.getImmunizations().filter((i) => i.refused !== true);
   * console.log(given[0]?.vaccine?.code);
   * ```
   */
  public getImmunizations(): readonly Immunization[] {
    return this.immunizations;
  }

  /**
   * The patient's procedures, each carrying its procedure `code`, status, and a
   * `disposition` of `"performed"` vs `"planned"` derived from `moodCode` (never
   * conflated). Empty when the document carries no Procedures entries.
   *
   * @example
   * ```ts
   * const performed = doc.getProcedures().filter((p) => p.disposition === "performed");
   * console.log(performed[0]?.code?.code);
   * ```
   */
  public getProcedures(): readonly Procedure[] {
    return this.procedures;
  }

  /**
   * The patient's Encounter Activities, each carrying the encounter type `code`,
   * status, and visit period. Empty when the document carries no Encounters
   * entries.
   *
   * @example
   * ```ts
   * for (const e of doc.getEncounters()) console.log(e.code?.code, e.effectiveTime);
   * ```
   */
  public getEncounters(): readonly Encounter[] {
    return this.encounters;
  }

  /**
   * The patient's Smoking Status observations (from Social History), each
   * carrying the SNOMED smoking-status `value` and an `unknown` flag for the
   * explicitly-unknown form. Empty when the document records no smoking status.
   *
   * @example
   * ```ts
   * const known = doc.getSmokingStatus().filter((s) => !s.unknown);
   * console.log(known[0]?.value?.code);
   * ```
   */
  public getSmokingStatus(): readonly SmokingStatus[] {
    return this.smokingStatus;
  }

  /**
   * The patient's planned items from the Plan of Treatment, each future/ordered
   * (never performed), carrying its planned `code`, `kind`, and a `disposition`
   * of `"planned"` derived from `moodCode` (never read as performed). Empty when
   * the document carries no Plan of Treatment entries.
   *
   * **Two bounds, because a quiet result here is not a complete one.** This
   * returns **seven** entry templates and the Plan of Treatment Section admits
   * **eleven**: Instruction (`…22.4.20`), Handoff Communication Participants
   * (`…22.4.141`), Nutrition Recommendation (`…22.4.130`) and Goal Observation
   * (`…22.4.121`) are not acts planned for the patient and are not returned;
   * each is reported with `CCDA_PLAN_ENTRY_NOT_MODELED` instead (the first three where
   * planned items are read, a Goal Observation wherever it is a section's direct
   * entry). A Goal Observation is the clearest of the four: it is
   * `moodCode="GOL"`, which this parser calls neither performed nor planned. And a planned entry is reached as a direct `<entry>` act or nested
   * inside a **Planned Intervention Act** (`…22.4.146`), the one container R2.1
   * lets hold all seven inline. **Nesting is not solved in general**: R2.1 also
   * puts planned acts inside a Nutrition Recommendation (`…22.4.130`, six of the
   * seven) and a Planned Intervention Act inside an Intervention Act
   * (`…22.4.131`), and a planned entry in either is still not reached. All of it
   * re-serializes faithfully, so `toString()` is the fallback.
   *
   * @example
   * ```ts
   * const orders = doc.getPlannedItems().filter((p) => p.kind === "medicationActivity");
   * console.log(orders[0]?.code?.code);
   * ```
   */
  public getPlannedItems(): readonly PlannedItem[] {
    return this.plannedItems;
  }

  /**
   * The patient's Functional Status findings, ADLs, mobility, and self-care
   * observations (plus any scored assessment scales). Empty when the document
   * carries no Functional Status entries.
   *
   * @example
   * ```ts
   * const scales = doc.getFunctionalStatus().filter((o) => o.assessmentScale);
   * console.log(scales[0]?.code?.code);
   * ```
   */
  public getFunctionalStatus(): readonly StatusObservation[] {
    return this.functionalStatus;
  }

  /**
   * The patient's Mental Status findings, cognition and mood observations (plus
   * any scored assessment scales such as a PHQ-9). Empty when the document
   * carries no Mental Status entries.
   *
   * @example
   * ```ts
   * for (const o of doc.getMentalStatus()) console.log(o.code?.code, o.value?.kind);
   * ```
   */
  public getMentalStatus(): readonly StatusObservation[] {
    return this.mentalStatus;
  }

  /**
   * The patient's Family History, one {@link FamilyHistory} per relative, each
   * carrying the relative's structured identity and their recorded conditions.
   * Empty when the document carries no Family History entries.
   *
   * @example
   * ```ts
   * for (const h of doc.getFamilyHistory())
   *   console.log(h.relative.relationship?.code, h.observations.length);
   * ```
   */
  public getFamilyHistory(): readonly FamilyHistory[] {
    return this.familyHistory;
  }

  /**
   * The patient's Past Medical History, historical problems carried as bare
   * Problem Observations (distinct from the active-concern Problems section).
   * Empty when the document carries no Past Medical History entries.
   *
   * @example
   * ```ts
   * console.log(doc.getPastMedicalHistory()[0]?.value?.code);
   * ```
   */
  public getPastMedicalHistory(): readonly Problem[] {
    return this.pastMedicalHistory;
  }
}

/**
 * Build the {@link CcdaDocumentInit} parts (everything except `warnings`) from a
 * `ClinicalDocument` root element. Recognizes the document type, parses the
 * header, and frames the body, a `structuredBody` yields sections; a
 * `nonXMLBody` yields the quarantined `nonXmlBody` content. Never throws; the
 * orchestrator supplies `warnings` and constructs the {@link CcdaDocument}.
 *
 * @example
 * ```ts
 * import { buildDocument, CcdaDocument } from "@cosyte/ccda";
 * const parts = buildDocument(root, ctx);
 * const doc = new CcdaDocument({ ...parts, warnings: [] });
 * ```
 */
export function buildDocument(root: Element, ctx: ParseCtx): Omit<CcdaDocumentInit, "warnings"> {
  const templateIds = children(root, "templateId")
    .map((t) => parseIi(t, ctx))
    .filter((t): t is II => t !== undefined)
    .map(boundTemplateId);

  const { documentType, stamp } = recognizeDocumentType(root, templateIds, ctx);

  const header = buildHeader(root, ctx);

  const out: {
    documentType?: DocumentType;
    templateIds: readonly II[];
    header: CcdaHeader;
    sections: readonly CcdaSection[];
    problems: readonly ProblemConcern[];
    medications: readonly Medication[];
    allergies: readonly AllergyConcern[];
    results: readonly ResultOrganizer[];
    vitals: readonly VitalSignsOrganizer[];
    immunizations: readonly Immunization[];
    procedures: readonly Procedure[];
    encounters: readonly Encounter[];
    smokingStatus: readonly SmokingStatus[];
    plannedItems: readonly PlannedItem[];
    functionalStatus: readonly StatusObservation[];
    mentalStatus: readonly StatusObservation[];
    familyHistory: readonly FamilyHistory[];
    pastMedicalHistory: readonly Problem[];
    nonXmlBody?: ED;
  } = {
    templateIds,
    header,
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
  };
  if (documentType !== undefined) out.documentType = documentType;

  const component = child(root, "component");
  if (component !== undefined) {
    const structuredBody = child(component, "structuredBody");
    if (structuredBody !== undefined) {
      // The header's author reading is the enclosing level for every top-level
      // section, which is what makes a section or an entry with no `author` of
      // its own report the document's, marked inherited, rather than nothing.
      out.sections = children(structuredBody, "component")
        .map((comp) => child(comp, "section"))
        .filter((s): s is Element => s !== undefined)
        .map((s) => buildSection(s, ctx, header.authorship));
      const entries = extractClinical(structuredBody, ctx);
      out.problems = entries.problems;
      out.medications = entries.medications;
      out.allergies = entries.allergies;
      out.results = entries.results;
      out.vitals = entries.vitals;
      out.immunizations = entries.immunizations;
      out.procedures = entries.procedures;
      out.encounters = entries.encounters;
      out.smokingStatus = entries.smokingStatus;
      out.plannedItems = entries.plannedItems;
      out.functionalStatus = entries.functionalStatus;
      out.mentalStatus = entries.mentalStatus;
      out.familyHistory = entries.familyHistory;
      out.pastMedicalHistory = entries.pastMedicalHistory;
      validateRequiredSections(root, documentType, out.sections, ctx, stamp);
    } else {
      const nonXmlBody = child(component, "nonXMLBody");
      if (nonXmlBody !== undefined) {
        const ed = parseEd(child(nonXmlBody, "text"), ctx);
        if (ed !== undefined) out.nonXmlBody = ed;
      }
    }
  }

  return out;
}

/**
 * Recognize the {@link DocumentType} from the root `templateId`s, and read that
 * templateId's version stamp into a {@link TemplateStampReading}. Emits
 * `CCDA_MISSING_TEMPLATE_ID` when none are present, one of the two **stamp
 * diagnostics** for the matched type's `templateId`, and
 * `CCDA_UNKNOWN_DOCUMENT_TEMPLATE` when `templateId`s are present but none map to a
 * recognized type. The generic US Realm Header / CDA-base templates are not in
 * the document-type table, so they are naturally passed over, only a specific
 * document-type `templateId` resolves a {@link DocumentType}.
 *
 * **The two stamp diagnostics are distinct codes and say different things.** A
 * `templateId` carrying **no** `@extension` at all raises
 * `CCDA_TEMPLATE_EXTENSION_ABSENT`, whose message ("no @extension version stamp …
 * may pre-date R2.1") is exactly right for an R1.1-origin document and is
 * unchanged. A `templateId` carrying an `@extension` that is not the R2.1 stamp
 * raises `CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE` instead: for a document stamped
 * `2024-05-01` the older message was false in both halves, because it carries a
 * stamp and it post-dates R2.1 rather than pre-dating it. Exactly one of the two
 * fires, for exactly the matched `templateId`.
 *
 * Both stamp codes carry a `position.templateId` here (see
 * {@link templateIdPosition}), naming the **matched** root, the one the warning
 * is actually about. The other two deliberately carry none.
 * `CCDA_MISSING_TEMPLATE_ID` has no template to name. `CCDA_UNKNOWN_DOCUMENT_TEMPLATE`
 * has too many: its subject is the templateId **set** naming no type, and the
 * obvious pick, the first root in document order, is the US Realm Header stamp
 * on essentially every real C-CDA. Populating it with a near-constant would let
 * a profile author write a `match` that reads like narrowing and in practice
 * tolerates the code on every document, which is a worse failure than the empty
 * field it replaced.
 *
 * @internal
 */
function recognizeDocumentType(
  root: Element,
  templateIds: readonly II[],
  ctx: ParseCtx,
): { readonly documentType: DocumentType | undefined; readonly stamp: TemplateStampReading } {
  if (templateIds.length === 0) {
    ctx.emit(missingTemplateId(positionOf(root)));
    return { documentType: undefined, stamp: "unstamped" };
  }

  const { documentType, stamp, matched } = readDocumentTemplate(templateIds);
  if (matched === undefined) {
    ctx.emit(unknownDocumentTemplate(positionOf(root)));
    return { documentType, stamp };
  }

  // The per-templateId diagnostic reads the MATCHED tid's own extension, and the
  // two stamp codes keep their own narrow meanings: CCDA_TEMPLATE_EXTENSION_ABSENT is
  // "this tid carried no @extension" and is deliberately NOT re-pointed at the
  // existential test (widening it is a separate, reviewable change to an
  // established warning), while CCDA_TEMPLATE_EXTENSION_UNMODELED_RELEASE is "this
  // tid carried a stamp that is not the R2.1 one". So a dual-stamped document
  // can legitimately raise either while still being R2.1-scoped.
  //
  // A `2024-05-01` stamp (r30-stamped) still draws the unmodelled-release code:
  // its required sections are checked against 5.0.0, but its sections and
  // entries are read with the R2.1 catalogs, and the stamp's own message says so.
  const tidStamp = readTemplateStamp(matched.extension);
  if (tidStamp === "unstamped") {
    ctx.emit(templateExtensionAbsent(templateIdPosition(root, matched.root)));
  } else if (tidStamp === "unmodeled-release" || tidStamp === "r30-stamped") {
    ctx.emit(
      templateExtensionUnmodeledRelease(
        templateIdPosition(root, matched.root),
        /* v8 ignore next -- both readings are made only from a present extension */
        matched.extension ?? "",
      ),
    );
  }
  return { documentType, stamp };
}

/**
 * What {@link readDocumentTemplate} returns: a recognized type with the
 * `templateId` that resolved it, or no type, no match and the `unstamped`
 * reading. @internal
 */
type DocumentTemplateReading =
  | {
      readonly documentType: DocumentType;
      readonly stamp: TemplateStampReading;
      readonly matched: II & { readonly root: string };
    }
  | {
      readonly documentType: undefined;
      readonly stamp: "unstamped";
      readonly matched: undefined;
    };

/**
 * The {@link DocumentType} a document's `templateId` set resolves to, the
 * `templateId` that resolved it, and the {@link TemplateStampReading} its SHALL
 * required-section tables are read under. Pure: it emits nothing, so the parse
 * and an edit can share it.
 *
 * **It is the one reading both `parseCcda` and `editCcda` take**, which is what
 * keeps an edit checked under the rule set its document was parsed under.
 * Through `0.1.3` `editCcda` took the default R2.1 reading, so an R1.1-origin
 * document parsed under the reduced set was edited under the full one, and an
 * edit that kept every section the parse asserted could still be refused for a
 * section only the R2.1 stamp requires. It reads the `templateIds` a
 * {@link CcdaDocument} already carries, so no new field was needed to thread it.
 *
 * The first `templateId` whose root names a recognized type resolves it. The
 * R2.1 test is EXISTENTIAL, deliberately, because the Schematron context
 * predicate it stands in for is:
 *   `cda:ClinicalDocument[cda:templateId[@root='…' and @extension='2015-08-01']]`
 * That matches when ANY templateId child carries both, in any order. Reading
 * only the matched tid's extension would be first-match-wins, which is a
 * different predicate: a document carrying the bare root first and the stamped
 * root second is squarely inside the rule's context, yet would be read as
 * unstamped and would silently DROP two safety-critical warnings on sibling
 * ordering alone. That dual-stamp shape is the ordinary backward-compat form,
 * not an exotic one, so the scan matches the XPath rather than the loop that
 * happens to be here.
 *
 * It governs the later stamps too, and that is the point worth stating: a
 * document carrying the resolving root twice, once stamped `2015-08-01` and once
 * stamped `2024-05-01` or for an unmodelled release, is inside the rule's
 * context and stays R2.1-scoped. Only without an R2.1 stamp on that root does
 * `2024-05-01` read `r30-stamped` and select the C-CDA 5.0.0 table.
 *
 * **The Patient Generated Document header resolves last.** It is a header that
 * sits beside a document type, not a type of its own in the guide, so it names
 * the type only when no other `templateId` resolves one, whatever the order:
 * a CCD that also carries the header reads `ccd`.
 *
 * @internal
 */
export function readDocumentTemplate(templateIds: readonly II[]): DocumentTemplateReading {
  return (
    firstDocumentTemplate(templateIds, (root) => root !== PATIENT_GENERATED_DOCUMENT_OID) ??
    firstDocumentTemplate(templateIds, (root) => root === PATIENT_GENERATED_DOCUMENT_OID) ?? {
      documentType: undefined,
      stamp: "unstamped",
      matched: undefined,
    }
  );
}

/**
 * The first `templateId` whose root `accept`s and names a recognized type, read
 * as {@link readDocumentTemplate} describes, or `undefined`. @internal
 */
function firstDocumentTemplate(
  templateIds: readonly II[],
  accept: (root: string) => boolean,
): DocumentTemplateReading | undefined {
  for (const tid of templateIds) {
    const root = tid.root;
    if (root === undefined || !accept(root)) continue;
    const documentType = documentTypeForOid(root);
    if (documentType === undefined) continue;
    const r21Stamped = templateIds.some((t) => t.root === root && t.extension === R21_EXTENSION);
    return {
      documentType,
      stamp: r21Stamped ? "r21-stamped" : readTemplateStamp(tid.extension),
      matched: { ...tid, root },
    };
  }
  return undefined;
}

/**
 * Build a {@link CcdaPosition} for `el` that also names the template OID the
 * warning is about, so a `QuirkTolerance` keyed on `templateId` can match it.
 *
 * The OID is **bounded, not copied**: `templateId` is a consumer-controlled
 * `II.root`, so it is echoed only when it has the shape of an HL7 v3 UID and is
 * `<withheld>` otherwise, exactly as `position.sectionCode` is bounded on the
 * LOINC shape. The roots reaching here have already been through
 * `boundTemplateId`; re-bounding at the site is idempotent and keeps the bound
 * visible where the field is set rather than one call away.
 *
 * @internal
 */
function templateIdPosition(el: Element, root: string): CcdaPosition {
  return { ...positionOf(el), templateId: safeDerivedToken(root, "uid") };
}

/**
 * Emit `CCDA_REQUIRED_SECTION_MISSING` for each SHALL section a recognized
 * {@link DocumentType} requires but the document does not carry. Collects the
 * recognized catalog `key`s present across the framed sections and their
 * subsections (depth-first), then flags the conservative SHALL set from
 * {@link missingRequiredSections}. A no-op when the document type is
 * unrecognized (nothing to validate against). Never throws.
 *
 * **A `2024-05-01` stamp is checked against C-CDA 5.0.0**, where 5.0.0 has the
 * document type, through the same {@link missingRequiredSections} call.
 *
 * **A stamp naming a release this package has not read stops the check and says
 * so**, and so does a `2024-05-01` document of a type 5.0.0 does not publish.
 * Such a document is outside every table: it draws one
 * `CCDA_REQUIRED_SECTIONS_NOT_EVALUATED` and
 * no `CCDA_REQUIRED_SECTION_MISSING` at all. It is reported rather than reduced,
 * because the alternative was silent: through `0.0.15` the same document took
 * the R1.1-origin reduction and a `2024-05-01` CCD carrying neither Social
 * History nor Vital Signs drew nothing whatsoever.
 *
 * The report is emitted for every recognized type, including the ones whose
 * SHALL table is empty. "Not evaluated" is a statement about this parse, and it
 * is equally true where the table happens to assert nothing; making it
 * conditional on the table's size would make the loudest signal available
 * exactly where a reader is least able to tell the two emptinesses apart.
 *
 * @internal
 */
function validateRequiredSections(
  root: Element,
  documentType: DocumentType | undefined,
  sections: readonly CcdaSection[],
  ctx: ParseCtx,
  stamp: TemplateStampReading,
): void {
  if (documentType === undefined) return;
  if (requiredSectionStatus(documentType, { stamp }).evaluation === "not-evaluated") {
    ctx.emit(requiredSectionsNotEvaluated(positionOf(root)));
    return;
  }
  const presentKeys = new Set<string>();
  const visit = (section: CcdaSection): void => {
    if (section.key !== undefined) presentKeys.add(section.key);
    for (const sub of section.subsections) visit(sub);
  };
  for (const section of sections) visit(section);
  for (const key of missingRequiredSections(documentType, presentKeys, { stamp })) {
    ctx.emit(requiredSectionMissing(positionOf(root), key));
  }
}
