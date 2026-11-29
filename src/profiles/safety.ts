/**
 * The safety spine of the profile subsystem: the set of {@link CcdaWarningCode}s a
 * profile is **forbidden** to tolerate. A vendor profile exists to quiet known,
 * benign structural/version/deprecation noise, never to hide a deviation that
 * could change a clinical reading. Every code below flags a **safety-critical**
 * condition, among them patient identity, drug and allergen identity, the
 * allergy negation/granularity distinction, dose/route/unit, planned-vs-
 * performed, code↔narrative disagreement, an absent or unexpected code system,
 * unhandled value types, and a missing required section. The list below is the
 * authority, not that summary; tolerating any of it is refused at *definition time* by
 * `defineCcdaProfile`, so no profile, built-in or user-authored, can ever
 * downgrade one to an "expected" quirk.
 *
 * This list is deliberately conservative: when a code's clinical bearing is
 * ambiguous, it belongs here. Adding a code here can only *forbid more*; it
 * never relaxes an existing profile silently (a profile that named it would
 * start throwing, a loud, reviewable failure).
 */

import { CCDA_WARNING_CODES, type CcdaWarningCode } from "../parser/warnings.js";

/**
 * Build a genuinely immutable `ReadonlySet` view over a fixed list of values.
 *
 * `Object.freeze(new Set(...))` does **not** do this. Freezing seals an
 * object's own properties, while `Set.prototype.add` / `delete` / `clear`
 * mutate the set's internal slot, which `Object.freeze` does not touch, so
 * `frozen.delete(code)` succeeds and returns `true`. That made the freeze on
 * this set decorative: anything holding the exported reference could have
 * removed a safety-critical code at runtime and re-opened the very gate
 * `defineCcdaProfile` refuses at definition time.
 *
 * The fix is a frozen façade that exposes only the read half of the `Set`
 * surface, delegating to a `Set` closed over in this module and reachable from
 * nowhere else. `add` / `delete` / `clear` are not properties of the result at
 * all, so calling one throws `TypeError` rather than quietly succeeding, and
 * the freeze then stops anyone bolting one on.
 *
 * @internal
 */
function immutableSet<T>(values: readonly T[]): ReadonlySet<T> {
  const inner = new Set<T>(values);
  const view: ReadonlySet<T> = Object.freeze({
    get size() {
      return inner.size;
    },
    has: (value: T) => inner.has(value),
    forEach: (
      callbackfn: (value: T, value2: T, set: ReadonlySet<T>) => void,
      thisArg?: unknown,
    ) => {
      for (const v of inner) callbackfn.call(thisArg, v, v, view);
    },
    keys: () => inner.keys(),
    values: () => inner.values(),
    entries: () => inner.entries(),
    [Symbol.iterator]: () => inner[Symbol.iterator](),
  });
  return view;
}

/**
 * Warning codes no profile may list in its `tolerate` set. Genuinely immutable:
 * it exposes only the read half of the `Set` surface and is frozen, so a
 * safety-critical code cannot be deleted at runtime to smuggle it past the
 * gate. (`Object.freeze(new Set(...))` would **not** achieve this, `delete`
 * mutates an internal slot a freeze does not reach.)
 *
 * @example
 * ```ts
 * import { SAFETY_CRITICAL_CODES } from "@cosyte/ccda";
 * console.log(SAFETY_CRITICAL_CODES.has("CCDA_MISSING_DOSE_QUANTITY")); // true
 * ```
 */
export const SAFETY_CRITICAL_CODES: ReadonlySet<CcdaWarningCode> = immutableSet<CcdaWarningCode>([
  // Patient identity, wrong patient is catastrophic.
  CCDA_WARNING_CODES.CCDA_MISSING_ASSIGNING_AUTHORITY,
  CCDA_WARNING_CODES.CCDA_MULTIPLE_RECORD_TARGETS,
  // Whose data this is. A <subject> declaration on a section or a clinical
  // statement overrides the document's record target for everything it governs
  // (CDA R2 "primary target of the entries recorded in a section"), so the
  // content under one is another person's: a relative's, a donor's, a contact's.
  // It sits above every other entry on this list, because every other entry
  // assumes the entry belongs to the patient. It is also the ONLY code that says
  // WHOSE data it is, and stating that precisely matters: the governed entry is
  // withheld from every record-target read path, so every warning that rides the
  // reading of that entry (its codes, units, narrative reconciliation,
  // CCDA_PLAN_ENTRY_NOT_MODELED) goes quiet with it, since it is never built. The
  // diagnostics that read a section's entries REGARDLESS of withholding do still
  // fire about it, by design: CCDA_SECTION_PLACEMENT_SUSPECT walks every entry
  // (`flagMisplacedEntries`), and the family-history extractor reads every entry
  // too. Neither says anything about whose data it is, and neither is
  // safety-critical, so a consumer that quieted this one would see an entry
  // vanish with nothing said about why.
  // Tolerating it could only ever buy silence about another patient's clinical
  // data being present, never about a benign structural quirk. Provenance,
  // stated so it is not mistaken for a traced constraint: no normative SHALL is
  // cited. That Section.subject is 0..1 and conducts to the entries it governs
  // is base CDA R2 structure plus C-CDA's context-conduction rule, and the
  // classification rests on the harm ordering this file encodes.
  CCDA_WARNING_CODES.CCDA_SUBJECT_CONTEXT_OVERRIDE,
  // Allergy safety, the negation/granularity distinctions must never be quieted.
  CCDA_WARNING_CODES.CCDA_NEGATION_VS_NULLFLAVOR_AMBIGUOUS,
  CCDA_WARNING_CODES.CCDA_ALLERGEN_GRANULARITY_SUSPECT,
  // Medication safety, dose / route / timing.
  CCDA_WARNING_CODES.CCDA_MISSING_DOSE_QUANTITY,
  CCDA_WARNING_CODES.CCDA_MISSING_ROUTE_CODE,
  CCDA_WARNING_CODES.CCDA_MULTIPLE_EFFECTIVE_TIMES_UNRESOLVED,
  // Results / vitals units, a wrong unit silently corrupts the value.
  CCDA_WARNING_CODES.CCDA_NON_UCUM_UNIT,
  CCDA_WARNING_CODES.CCDA_UCUM_CASE_SUSPECT,
  CCDA_WARNING_CODES.CCDA_MISSING_UNIT_ON_PQ,
  // Value integrity, code↔narrative disagreement and unmodeled value types.
  CCDA_WARNING_CODES.CCDA_CODE_NARRATIVE_MISMATCH,
  CCDA_WARNING_CODES.CCDA_NARRATIVE_REFERENCE_BROKEN,
  CCDA_WARNING_CODES.CCDA_RESULT_VALUE_TYPE_UNHANDLED,
  // Wrong/unknown code system for a clinical slot, the same "can't vouch for
  // this code" harm family as CCDA_CODE_NARRATIVE_MISMATCH; fires on the
  // problem / medication / allergen / route / vaccine slots. Distinct from
  // CCDA_DEPRECATED_CODE_SYSTEM (a *known* legacy system with preserved meaning,
  // which is defensibly tolerable), this is an *unexpected/wrong* one.
  CCDA_WARNING_CODES.CCDA_UNEXPECTED_CODE_SYSTEM,
  // No code system at all on an asserted code, strictly worse than
  // CCDA_UNEXPECTED_CODE_SYSTEM: there the system is wrong but known, so a reader
  // can still tell what was meant; here the symbol names no terminology, and
  // "250.00" is diabetes in ICD-9-CM and something else elsewhere. It is also
  // the *lone* signal, exactly the CCDA_MALFORMED_DATETIME argument: with no
  // system the value can never reach a TerminologyAdapter (which validates a
  // system + code pair), so CCDA_SEMANTIC_CODE_INVALID can never fire behind it.
  // Tolerating it would restore the silent-pass defect it exists to fix.
  // Provenance, stated so it is not mistaken for a traced constraint: no
  // normative SHALL is cited (the CD datatype leaves @codeSystem optional).
  // The classification rests on the harm ordering above, which is what this
  // set has always encoded, per the "when clinical bearing is ambiguous it
  // belongs here" rule in this file's header.
  CCDA_WARNING_CODES.CCDA_MISSING_CODE_SYSTEM,
  // The mirror of CCDA_MISSING_CODE_SYSTEM: a coded slot that is present but names
  // no symbol and declares no nullFlavor. A system without a code identifies a
  // concept no better than a code without a system, and the missing
  // `nullFlavor` is precisely what makes it undeclared rather than a
  // conforming "unknown". Same classification as CCDA_MISSING_DOSE_QUANTITY, and
  // for the same reason: an undeclared absence at a safety-critical slot,
  // where a reader cannot tell an absent concept from one lost in
  // transformation. It is also effectively the lone signal: with no symbol there
  // is nothing for a TerminologyAdapter to recognise, so CCDA_SEMANTIC_CODE_INVALID
  // is not a signal that can be relied on behind it.
  CCDA_WARNING_CODES.CCDA_MISSING_CODE_VALUE,
  // A substanceAdministration with no coded product on any arm the parser
  // reads: the drug or vaccine identity itself is missing. Strictly worse than
  // CCDA_MISSING_DOSE_QUANTITY (already here), which loses how much of a known
  // drug; this loses *which drug*, while dose, route and timing survive and
  // make the record look complete. Never tolerable.
  CCDA_WARNING_CODES.CCDA_MISSING_PRODUCT_CODE,
  // One manufacturedProduct whose arms name different drugs: both arms of the
  // CDA R2 choice, or a repeated arm of one kind. An arm names its @code when it
  // asserts one, and otherwise the codings its <translation> alternates assert
  // (a fallback, never an addition, so this can only fire more, never less).
  // Arms disagree when they share no coding at all, and, where BOTH named their
  // product only through translations, also when each names a coding the other
  // does not and two of those are in the same code system under different
  // symbols. An extra alternate one arm offers and the other stayed quiet about
  // is not a disagreement: a <translation> elaborates its own concept.
  // Worse than CCDA_MISSING_PRODUCT_CODE in one respect:
  // there the drug is absent, here the document names two and nothing in it
  // ranks them, so any pick the parser makes is a coin flip presented as a
  // reading. It is the lone signal, by construction, CCDA_MISSING_PRODUCT_CODE is
  // suppressed behind it (it would assert the false "no arm yielded a code")
  // and the withheld product means checkCodeSlot has nothing to check, so no
  // code-system or terminology warning can fire in its place. Tolerating it
  // would restore the silent drop of one of two named drugs. Provenance,
  // stated so it is not mistaken for a traced constraint: no normative SHALL
  // is cited; that ManufacturedProduct models one participant rather than two
  // is base CDA R2 structure, and the classification rests on the harm
  // ordering.
  CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_ARM_CONFLICT,
  // No manufacturedProduct arm asserts a primary @code and the product is named
  // only in a <translation> alternate (the nullFlavor="OTH" plus <translation>
  // idiom). Selection reads primaries only, deliberately, so the product slot
  // comes back empty while the document names the drug one element down. On the
  // nullFlavor-marked shape, the documented idiom, that used to be ENTIRELY
  // silent and this is the lone signal: CCDA_MISSING_PRODUCT_CODE cannot fire, an arm
  // did carry a <code>, and checkCodeSlot is quiet by design on a
  // nullFlavor-only slot because a declared nullFlavor is a complete statement
  // that the concept is unknown, which here it is not. (On the variant that
  // asserts neither a symbol nor a nullFlavor, CCDA_MISSING_CODE_VALUE fires beside
  // it and is itself untolerable, so the classification does not depend on being
  // alone there.) Tolerating it would restore a silent product slot over a named
  // drug: the CCDA_MISSING_PRODUCT_CODE harm exactly, one markup layer down, and
  // where the arm holding the translation is not the one returned as the CD the
  // coding is not on the model at all, only in the re-serialized document.
  // Provenance, stated so it is not mistaken for a traced constraint: no
  // normative SHALL is cited. That a <translation> carries an alternate coding
  // of the same concept is v3 datatype semantics, and the classification rests
  // on the harm ordering.
  CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY,
  // One product arm carrying more than one <code>, which CDA R2 models as at
  // most one per arm. Here and NOT with CCDA_MEDICATION_PRODUCT_ARM_REPEATED, which
  // is tolerable, and the difference is selection. With two ARMS the one naming
  // a product is the one read, so wherever that code fires alone a drug the
  // document names came back. With two <code>s on ONE arm, selection reads the
  // arm's lead <code> only (widening it would displace richer sibling codings on
  // equal symbols and take CCDA_CODE_NARRATIVE_MISMATCH and CCDA_MISSING_CODE_VALUE with
  // them), so whatever a later sibling says is never on the returned CD. That
  // leaves a state where this code fires ALONE and a named drug is lost: a lead
  // <code> asserting a nullFlavor beside a sibling naming an RxNorm product, so
  // the slot reads empty over a document that names the drug one element along.
  // Nothing else can fire there. CCDA_MISSING_PRODUCT_CODE cannot (a <code> exists),
  // the conflict rule cannot (an exceptional value is not a rival drug), and
  // checkCodeSlot is quiet by design on a nullFlavor-only slot. That is
  // CCDA_MEDICATION_PRODUCT_CODE_TRANSLATION_ONLY's harm with a sibling <code> in
  // place of a <translation>, and tolerating it would restore the same silent
  // empty product slot. It over-fires on the benign identical repeat on purpose:
  // splitting that off would let what the codings SAY decide whether a
  // structural deviation is named, the inversion the repeated-arm code refuses
  // one layer out, and the over-fire costs a warning while the under-fire costs
  // a drug. Provenance, stated so it is not mistaken for a traced constraint: no
  // normative SHALL is cited. That Material.code and LabeledDrug.code are each
  // 0..1 is base CDA R2 structure, and the classification rests on the harm
  // ordering.
  CCDA_WARNING_CODES.CCDA_MEDICATION_PRODUCT_CODE_REPEATED,
  // A nullFlavor asserted beside a populated value, e.g. a doseQuantity that
  // says both "unknown" and "10 mg". The document contradicts itself, and of
  // the two readings the reassuring one is the one that can hurt a patient,
  // which is the whole harm this file's ordering exists to encode. It is the
  // lone signal on the shapes where the derived reading is withheld (a PQ
  // with no `value` never reaches CCDA_MISSING_UNIT_ON_PQ, a TS with no `date`
  // never reaches CCDA_MALFORMED_DATETIME), and on the shapes where the value is
  // kept (CD, II, ST, ED, BL) it is the *only* thing standing between a naive
  // consumer and a value the document disowned. Tolerating it would restore
  // the silent pass in both directions. Provenance, stated so it is not
  // mistaken for a traced constraint: no normative SHALL is cited, the CDA R2
  // schema declares nullFlavor and the value attributes independently. The
  // classification rests on v3 datatype semantics (a nullFlavor marks an
  // exceptional value, one with no proper value) and on the harm ordering.
  CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
  // A malformed HL7 v3 datetime, medication timing / problem active-vs-
  // resolved (effectiveTime) is safety-critical, and the parsed date is
  // *already dropped* on malformation, so this warning is the only surviving
  // signal that a datetime was lost. Never quiet the lone signal.
  CCDA_WARNING_CODES.CCDA_MALFORMED_DATETIME,
  // Status / mood, active-vs-resolved and planned-vs-performed conflation.
  CCDA_WARNING_CODES.CCDA_PROBLEM_STATUS_INDETERMINATE,
  CCDA_WARNING_CODES.CCDA_PLANNED_VS_PERFORMED_AMBIGUOUS,
  CCDA_WARNING_CODES.CCDA_PROCEDURE_MOOD_UNEXPECTED,
  // Conformance floor, a missing SHALL section is a real gap, not vendor noise.
  CCDA_WARNING_CODES.CCDA_REQUIRED_SECTION_MISSING,
  // The profile marker itself is not a tolerable deviation.
  CCDA_WARNING_CODES.CCDA_PROFILE_QUIRK_APPLIED,
]);

/**
 * True when `code` is safety-critical and therefore forbidden in a profile's
 * `tolerate` set.
 *
 * @example
 * ```ts
 * import { isSafetyCriticalCode } from "@cosyte/ccda";
 * console.log(isSafetyCriticalCode("CCDA_DEPRECATED_LOINC")); // false
 * console.log(isSafetyCriticalCode("CCDA_CODE_NARRATIVE_MISMATCH")); // true
 * ```
 */
export function isSafetyCriticalCode(code: CcdaWarningCode): boolean {
  return SAFETY_CRITICAL_CODES.has(code);
}
