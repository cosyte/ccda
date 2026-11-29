/**
 * Clinical-entry extraction walker. Given a `structuredBody`, it visits every
 * `<section>` (depth-first, including nested subsections), resolves each
 * section's narrative index, and runs the Problems / Medications / Allergies /
 * Results / Vital Signs / Immunizations extractors. Section recognition here is
 * **silent**, `buildSection` already emitted the section-level
 * warnings (LOINC fallback, unknown code), so re-emitting them would
 * double-count. The section-level signals raised here are about a section's
 * direct entries: `CCDA_SECTION_PLACEMENT_SUSPECT` (an entry whose home section
 * differs from the section it was found in), `CCDA_MISSING_TEMPLATE_ID` (an entry
 * statement with no `templateId`, which no extractor can route) and
 * `CCDA_PLAN_ENTRY_NOT_MODELED` for a Goal Observation (recognized, not modelled).
 */

import { child, children, positionOf } from "../dom.js";
import { buildNarrativeIndex } from "../section.js";
import {
  goalObservationNotModeled,
  missingEntryTemplateId,
  sectionPlacementSuspect,
} from "../../parser/warnings.js";
import type { ParseCtx } from "../types/_shared.js";
import {
  ENTRY_ROOT_OTHER_SECTIONS,
  ENTRY_ROOT_TO_SECTION,
  GOAL_OBSERVATION,
  anyEntryAct,
  childEntries,
  sectionKeyOf,
  templateRoots,
} from "./shared.js";
import { extractProblems, type ProblemConcern } from "./problem.js";
import { extractMedications, type Medication } from "./medication.js";
import { extractAllergies, type AllergyConcern } from "./allergy.js";
import { extractResults, type ResultOrganizer } from "./result.js";
import { extractVitals, type VitalSignsOrganizer } from "./vital.js";
import { extractImmunizations, type Immunization } from "./immunization.js";
import { extractProcedures, type Procedure } from "./procedure.js";
import { extractEncounters, type Encounter } from "./encounter.js";
import { extractSmokingStatus, type SmokingStatus } from "./social-history.js";
import { extractPlannedItems, type PlannedItem } from "./plan-of-treatment.js";
import {
  extractFunctionalStatus,
  extractMentalStatus,
  type StatusObservation,
} from "./functional-mental-status.js";
import { extractFamilyHistory, type FamilyHistory } from "./family-history.js";
import { extractPastMedicalHistory } from "./past-medical-history.js";
import { withPartitionMemo } from "./subject.js";
import type { Problem } from "./problem.js";
import type { Element } from "@xmldom/xmldom";

/**
 * The clinical entries extracted from a document body: the reconciliation triad
 * (Problems, Medications, Allergies), the discrete-data sections (Results, Vital
 * Signs, Immunizations), Procedures, Encounters, Social-History smoking
 * status, and the remaining clinical sections (Plan of Treatment,
 * Functional/Mental Status, Family/Past Medical History). Empty
 * arrays when a body carries none.
 *
 * @example
 * ```ts
 * import type { ClinicalEntries } from "@cosyte/ccda";
 * function summarize(e: ClinicalEntries): number {
 *   return e.problems.length + e.medications.length + e.allergies.length;
 * }
 * ```
 */
export interface ClinicalEntries {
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
}

/**
 * Extract the reconciliation triad from a `structuredBody` element. Walks every
 * section, runs each triad extractor, and flags misplaced entries. Never
 * throws; an unstructured document (no `structuredBody`) is handled by the
 * caller and never reaches here.
 *
 * @example
 * ```ts
 * import { extractClinical } from "@cosyte/ccda";
 * const entries = extractClinical(structuredBodyEl, ctx);
 * console.log(entries.problems.length);
 * ```
 */
export function extractClinical(structuredBody: Element, ctx: ParseCtx): ClinicalEntries {
  // Every family's extractor reads each section's subject partition; it is worked out once per
  // section for this walk instead of once per family.
  return withPartitionMemo(() => extractAll(structuredBody, ctx));
}

/** {@link extractClinical}'s walk, under the partition memo. @internal */
function extractAll(structuredBody: Element, ctx: ParseCtx): ClinicalEntries {
  const problems: ProblemConcern[] = [];
  const medications: Medication[] = [];
  const allergies: AllergyConcern[] = [];
  const results: ResultOrganizer[] = [];
  const vitals: VitalSignsOrganizer[] = [];
  const immunizations: Immunization[] = [];
  const procedures: Procedure[] = [];
  const encounters: Encounter[] = [];
  const smokingStatus: SmokingStatus[] = [];
  const plannedItems: PlannedItem[] = [];
  const functionalStatus: StatusObservation[] = [];
  const mentalStatus: StatusObservation[] = [];
  const familyHistory: FamilyHistory[] = [];
  const pastMedicalHistory: Problem[] = [];

  for (const sectionEl of allSectionElements(structuredBody)) {
    const key = sectionKeyOf(sectionEl);
    const narrativeById = narrativeIndexOf(sectionEl);

    problems.push(...extractProblems(sectionEl, narrativeById, ctx));
    medications.push(...extractMedications(sectionEl, narrativeById, ctx));
    allergies.push(...extractAllergies(sectionEl, narrativeById, ctx));
    results.push(...extractResults(sectionEl, narrativeById, ctx));
    vitals.push(...extractVitals(sectionEl, narrativeById, ctx));
    immunizations.push(...extractImmunizations(sectionEl, narrativeById, ctx));
    procedures.push(...extractProcedures(sectionEl, narrativeById, ctx));
    encounters.push(...extractEncounters(sectionEl, narrativeById, ctx));
    smokingStatus.push(...extractSmokingStatus(sectionEl, narrativeById, ctx));
    plannedItems.push(...extractPlannedItems(sectionEl, narrativeById, ctx));
    functionalStatus.push(...extractFunctionalStatus(sectionEl, narrativeById, ctx));
    mentalStatus.push(...extractMentalStatus(sectionEl, narrativeById, ctx));
    familyHistory.push(...extractFamilyHistory(sectionEl, narrativeById, ctx));
    pastMedicalHistory.push(...extractPastMedicalHistory(sectionEl, narrativeById, ctx));

    flagMisplacedEntries(sectionEl, key, ctx);
    reportUnreadEntries(sectionEl, ctx);
  }

  return {
    problems,
    medications,
    allergies,
    results,
    vitals,
    immunizations,
    procedures,
    encounters,
    smokingStatus,
    plannedItems,
    functionalStatus,
    mentalStatus,
    familyHistory,
    pastMedicalHistory,
  };
}

/** Every `<section>` element under a body, depth-first (top-level then nested). @internal */
function allSectionElements(structuredBody: Element): readonly Element[] {
  const out: Element[] = [];
  const visit = (sectionEl: Element): void => {
    out.push(sectionEl);
    for (const comp of children(sectionEl, "component")) {
      const nested = child(comp, "section");
      if (nested !== undefined) visit(nested);
    }
  };
  for (const comp of children(structuredBody, "component")) {
    const sectionEl = child(comp, "section");
    if (sectionEl !== undefined) visit(sectionEl);
  }
  return out;
}

/** The narrative `ID` index for a section's `<text>`, or an empty map. @internal */
function narrativeIndexOf(sectionEl: Element): ReadonlyMap<string, string> {
  const textEl = child(sectionEl, "text");
  return textEl === undefined ? new Map() : buildNarrativeIndex(textEl);
}

/** Emit `CCDA_SECTION_PLACEMENT_SUSPECT` for a triad entry sitting in the wrong section. @internal */
function flagMisplacedEntries(
  sectionEl: Element,
  sectionKey: string | undefined,
  ctx: ParseCtx,
): void {
  if (sectionKey === undefined) return;
  for (const entry of childEntries(sectionEl)) {
    const act = anyEntryAct(entry);
    if (act === undefined) continue;
    for (const root of templateRoots(act)) {
      const home = ENTRY_ROOT_TO_SECTION.get(root);
      if (home !== undefined && home !== sectionKey) {
        if (ENTRY_ROOT_OTHER_SECTIONS.get(root)?.has(sectionKey) === true) continue;
        ctx.emit(sectionPlacementSuspect(positionOf(act), home));
        break;
      }
    }
  }
}

/**
 * Report a section's direct entry that no extractor reads, at the statement that
 * holds it, so its content is never dropped in silence:
 *
 * - a statement with **no `templateId`** draws `CCDA_MISSING_TEMPLATE_ID`. Every
 *   entry family is routed by `templateId` root alone, so such an entry reaches
 *   no model field whatever section it sits in;
 * - a **Goal Observation** draws `CCDA_PLAN_ENTRY_NOT_MODELED`. Goals are recognized
 *   and not modelled.
 *
 * Every direct entry is checked, in every section, recognized or not, the way
 * {@link flagMisplacedEntries} walks them. An entry an overriding `<subject>`
 * governs is checked too: it is withheld and reported as such
 * (`CCDA_SUBJECT_CONTEXT_OVERRIDE`), and these reports say a different true thing
 * about it. A statement nested inside an entry is not checked here. @internal
 */
function reportUnreadEntries(sectionEl: Element, ctx: ParseCtx): void {
  for (const entry of childEntries(sectionEl)) {
    const act = anyEntryAct(entry);
    if (act === undefined) continue;
    const roots = templateRoots(act);
    if (roots.length === 0) {
      ctx.emit(missingEntryTemplateId(positionOf(act)));
    } else if (roots.includes(GOAL_OBSERVATION)) {
      ctx.emit(goalObservationNotModeled(positionOf(act)));
    }
  }
}
