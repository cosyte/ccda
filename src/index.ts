/**
 * Public entry point for the `@cosyte/ccda` package, a lenient, PHI-aware
 * parser for HL7 Consolidated CDA R2.1 documents.
 *
 * `parseCcda` turns vendor-quirky C-CDA XML into an immutable
 * {@link CcdaDocument}: the recognized {@link DocumentType}, the US Realm
 * {@link CcdaHeader}, and the framed {@link CcdaSection}s, with recoverable
 * deviations surfaced as stable-coded {@link CcdaWarning}s rather than thrown.
 * The XML substrate is hardened against XXE / billion-laughs / oversized input
 * (Tier-3 {@link CcdaFatalCode}s). This module re-exports the public surface every
 * sibling `@cosyte/*` parser mirrors.
 *
 * @example
 * ```ts
 * import { parseCcda } from "@cosyte/ccda";
 * const doc = parseCcda(xml);
 * console.log(doc.documentType, doc.getPatient()?.name?.family, doc.getMrn());
 * ```
 */

/**
 * Library version string, synced with `package.json#version` at build time.
 *
 * @example
 * ```ts
 * import { VERSION } from "@cosyte/ccda";
 * console.log(VERSION);
 * ```
 */
export const VERSION: string = "0.1.13";

// Parser entry point + options.
export { parseCcda } from "./parser/index.js";
export type {
  ParseCcdaOptions,
  CcdaParseLimits,
  OnWarningCallback,
  CcdaPosition,
} from "./parser/types.js";

// Hardened XML substrate + the safety caps it enforces (tunable via options).
export { parseSecureXml, resolveLimits, DEFAULT_LIMITS } from "./parser/secure-xml.js";
export type { ResolvedLimits } from "./parser/secure-xml.js";

// Tier-2 warning registry + Tier-3 fatal registry (stable public contract).
export {
  CCDA_WARNING_CODES,
  WARNING_CODES,
  profileQuirkApplied,
  semanticCodeInvalid,
  valueSetBindingNotEvaluated,
  valueSetBindingViolated,
} from "./parser/warnings.js";
export type {
  CcdaWarningCode,
  WarningCode,
  CcdaWarning,
  BoundValueSet,
} from "./parser/warnings.js";
export {
  CCDA_FATAL_CODES,
  FATAL_CODES,
  CcdaParseError,
  CcdaProfileDefinitionError,
  CCDA_PROFILE_ERROR_CODES,
} from "./parser/errors.js";
export type { CcdaFatalCode, FatalCode, CcdaProfileErrorCode } from "./parser/errors.js";

// Document model + convenience accessors.
export { CcdaDocument, buildDocument } from "./model/document.js";
export type { CcdaDocumentInit, ProfileAttribution } from "./model/document.js";

// Spec-clean serializer (Postel's-Law emit side; symmetric with parseCcda).
export { serializeCcda } from "./serialize/index.js";

// Document editing (the read→edit→write loop): re-emit a parsed document with a
// section added or replaced, preserving every unedited section byte-faithfully
// and stamping a CDA R2 revision (`relatedDocument` RPLC + setId/versionNumber).
export {
  editCcda,
  CcdaEditError,
  CCDA_EDIT_ERROR_CODES,
  SYNTHETIC_SETID_PREFIX,
  isSyntheticSetId,
} from "./edit/index.js";
export type {
  EditCcdaOptions,
  SectionEdit,
  SectionEditMode,
  RevisionInit,
  DocumentIdInit,
  CcdaEditErrorCode,
  EditableSectionKind,
} from "./edit/index.js";

// Document builder (the emit *factory*, symmetric with parseCcda): construct a
// spec-clean C-CDA R2.1 CCD, Referral Note or Discharge Summary from structured
// input, round-tripping through the same parse model.
export { buildCcda, CcdaBuildError, CCDA_BUILD_ERROR_CODES } from "./builder/index.js";
export type {
  CcdaBuildErrorCode,
  BuildableDocumentType,
  BuildCcdaInit,
  BuildCcdaOptions,
  BuildCcdaPatient,
  BuildCcdaEncompassingEncounter,
  BuildCcdaProblem,
  BuildCcdaAllergy,
  BuildCcdaMedication,
  BuildCcdaResultPanel,
  BuildCcdaResult,
  BuildCcdaVitalsPanel,
  BuildCcdaVital,
  BuildCcdaImmunization,
  BuildCcdaProcedure,
  BuildCcdaEncounter,
  BuildCcdaSmokingStatus,
  BuildCcdaFunctionalStatus,
  BuildCcdaFunctionalStatusOrganizer,
  BuildCcdaSelfCareActivity,
  BuildCcdaMentalStatus,
  BuildCcdaMentalStatusOrganizer,
  BuildCcdaAssessmentScale,
  BuildCcdaAssessmentScaleItem,
  BuildCcdaPlannedItem,
  BuildCcdaPlannedAct,
  BuildCcdaPlannedOrder,
  BuildCcdaPlannedObservation,
  BuildCcdaPlannedImmunization,
  BuildCcdaFamilyHistory,
  BuildCcdaFamilyMember,
  BuildCcdaFamilyHistoryObservation,
  PlannedActMood,
  PlannedOrderMood,
  BuildQuantity,
  BuildCode,
} from "./builder/index.js";

// Header + patient + section models.
export { buildHeader } from "./model/header.js";
export type {
  CcdaHeader,
  CcdaPatient,
  HumanName,
  RelatedDocument,
  ParentDocument,
  CcdaAuthor,
  CcdaAuthoringDevice,
  CcdaAuthorship,
  CcdaCustodian,
  CcdaEncompassingEncounter,
  CcdaEntryAuthorship,
  CcdaOrganization,
} from "./model/header.js";
export { buildSection, buildNarrativeIndex } from "./model/section.js";
export type { CcdaSection } from "./model/section.js";

// Clinical entry layer: the reconciliation triad (Problems, Medications,
// Allergies) plus the discrete-data sections (Results, Vital Signs,
// Immunizations) and their shared observation-value machinery.
export {
  extractClinical,
  extractProblems,
  extractMedications,
  extractAllergies,
  extractResults,
  extractVitals,
  extractImmunizations,
  extractProcedures,
  extractEncounters,
  extractSmokingStatus,
  extractPlannedItems,
  extractFunctionalStatus,
  extractMentalStatus,
  extractFamilyHistory,
  extractPastMedicalHistory,
  checkUcumUnit,
  readObservationValue,
  readReferenceRange,
} from "./model/entries/index.js";
export type {
  ClinicalEntries,
  Problem,
  ProblemConcern,
  ProblemStatus,
  Medication,
  MedicationFrequency,
  Allergy,
  AllergyConcern,
  AllergyReaction,
  Result,
  ResultOrganizer,
  VitalSign,
  VitalSignsOrganizer,
  Immunization,
  Procedure,
  ProcedureKind,
  ProcedureDisposition,
  Encounter,
  SmokingStatus,
  PlannedItem,
  PlannedItemKind,
  StatusDomain,
  StatusObservation,
  SupportingObservation,
  FamilyHistory,
  FamilyHistoryObservation,
  FamilyMember,
  EventDisposition,
  ObservationValue,
  ReferenceRange,
  ConcernStatus,
} from "./model/entries/index.js";

// Computable UCUM unit validation (zero-dep grammar) used by the entry layer.
export { isValidUcumUnit, isUcumCaseSuspect } from "./model/ucum.js";

// Code-system OIDs + slot validation used by the entry layer.
export {
  SNOMED_CT_OID,
  RXNORM_OID,
  ICD10_CM_OID,
  ICD10_PCS_OID,
  ICD9_CM_DX_OID,
  ICD9_CM_PROC_OID,
  LOINC_OID,
  NDC_OID,
  UNII_OID,
  NCI_ROUTE_OID,
  CVX_OID,
  INTERPRETATION_OID,
  // Deprecated names of the OIDs above, removed in the next minor release.
  SNOMED_CT,
  RXNORM,
  ICD10_CM,
  ICD10_PCS,
  ICD9_CM_DX,
  ICD9_CM_PROC,
  LOINC,
  NDC,
  UNII,
  NCI_ROUTE,
  CVX,
  INTERPRETATION,
  checkCodeSlot,
  checkLoincDeprecation,
  looksProductLevel,
} from "./model/code-systems.js";
export type { CodeSlot } from "./model/code-systems.js";

// Bring-your-own terminology adapter, the pluggable semantic-validation contract.
export type {
  TerminologyAdapter,
  TerminologyCoding,
  ValidateCodeResult,
  TranslateMatch,
  TranslateResult,
} from "./model/terminology.js";

// Bring-your-own value-set source, the pluggable membership contract for the
// value set each checked slot's C-CDA R2.1 binding names, plus the declared
// binding table itself (identifiers and provenance, never member codes).
export type {
  ValueSetSource,
  ValueSetMembershipQuery,
  ValueSetMembership,
} from "./model/terminology.js";
export { valueSetBinding, valueSetBindings } from "./model/value-set-bindings.js";
export type {
  ValueSetBinding,
  ValueSetBindingSource,
  ValueSetBindingStrength,
} from "./model/value-set-bindings.js";

// Recognition tables, document types + section catalog.
export {
  documentTypeForOid,
  sectionForTemplateRoot,
  sectionForLoinc,
  DOCUMENT_TYPES,
  CDA_DOCUMENT_OID,
  R21_EXTENSION,
} from "./parser/templates.js";
export type { DocumentType, SectionInfo } from "./parser/templates.js";

// Which C-CDA release this package targets, as a value, plus the closed table of
// document-template version stamps it can NAME and the three-state reading of
// one. Naming a later release is not targeting it: CCDA_CONFORMANCE_RELEASE does
// not move because R30_EXTENSION is recognized.
export {
  CCDA_CONFORMANCE_RELEASE,
  CCDA_RELEASES,
  CCDA_RELEASE_STAMPS,
  R30_EXTENSION,
  readTemplateStamp,
  releaseForTemplateExtension,
} from "./parser/templates.js";
export type { CcdaRelease, CcdaReleaseStamp, TemplateStampReading } from "./parser/templates.js";

// Per-document-type required-section (SHALL) validation tables, and the
// per-type verification state that says how much of each type's obligation was
// read off the normative C-CDA R2.1 source.
export {
  requiredSectionKeys,
  missingRequiredSections,
  requiredSectionStatus,
  requiredSectionStatuses,
  type RequiredSectionEvaluation,
  type RequiredSectionOptions,
  type RequiredSectionSource,
  type RequiredSectionStatus,
  type RequiredSectionVerification,
  type TracedRequiredSection,
  type UnassertedRequiredSection,
  type UnassertedSectionReason,
} from "./parser/required-sections.js";

// HL7 v3 datatype layer (interfaces + parsers + null-flavor / datetime helpers).
export * from "./model/types/index.js";

// HL7 v3 namespaces.
export { V3_NS, XSI_NS, SDTC_NS, isRecognizedNamespace } from "./parser/namespaces.js";

// Namespace-aware DOM read helpers.
export { attr, child, children, childElements, text, xsiType, positionOf } from "./model/dom.js";

// MRN selection helper (overridable by a later profile-aware variant).
export { pickMrn } from "./helpers/pick-mrn.js";

// Vendor/conformance profile system: the engine (`defineCcdaProfile`), the
// built-in registry with provenance (`ccdaProfiles`, `getCcdaProfile`,
// `listCcdaProfiles`), the process-scoped default (`set/getDefaultCcdaProfile`),
// the runtime tolerance transform (`applyProfile`, `wrapEmitterWithProfile`),
// and the safety gate (`SAFETY_CRITICAL_CODES`, `isSafetyCriticalCode`).
export {
  defineCcdaProfile,
  ccdaProfiles,
  getCcdaProfile,
  listCcdaProfiles,
  setDefaultCcdaProfile,
  getDefaultCcdaProfile,
  applyProfile,
  wrapEmitterWithProfile,
  SAFETY_CRITICAL_CODES,
  isSafetyCriticalCode,
} from "./profiles/index.js";
export type {
  CcdaProfile,
  DefineCcdaProfileOptions,
  QuirkTolerance,
  QuirkMatch,
  ProfileProvenance,
} from "./profiles/index.js";
