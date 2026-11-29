/**
 * Public builder surface for `@cosyte/ccda`, the conservative *emit* factory
 * `buildCcda`, symmetric with `parseCcda` and mirroring the sibling
 * `@cosyte/hl7`'s `buildMessage`. Re-exported from the package root.
 */

export { buildCcda } from "./build-ccda.js";
export { CcdaBuildError, CCDA_BUILD_ERROR_CODES, type CcdaBuildErrorCode } from "./errors.js";
export type {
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
} from "./build-ccda.js";
