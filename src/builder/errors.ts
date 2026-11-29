/**
 * The coded error `buildCcda` throws when it refuses its input, and the registry of the codes it
 * carries. A refusal names the field and the rule it broke, never the value handed in: a
 * timestamp, a code, or a display name is the caller's clinical data, and the caller already
 * knows what they passed.
 */

/**
 * Stable string codes for every refusal {@link CcdaBuildError} carries, one entry per code with
 * the key equal to the value, so `Object.values` lists the whole set. The set is open: a release
 * may add a code, so a `switch` over it keeps a `default` branch.
 *
 * @example
 * ```ts
 * import { buildCcda, CcdaBuildError, CCDA_BUILD_ERROR_CODES } from "@cosyte/ccda";
 * try {
 *   buildCcda({ patient: { mrn: "SYNTH-1", birthTime: "July 2026" } });
 * } catch (err) {
 *   const invalid = CCDA_BUILD_ERROR_CODES.CCDA_BUILD_INVALID_TIMESTAMP;
 *   if (err instanceof CcdaBuildError && err.code === invalid) {
 *     // write the date as an HL7 v3 TS, such as "20260721"
 *   }
 * }
 * ```
 */
export const CCDA_BUILD_ERROR_CODES = {
  CCDA_BUILD_UNSUPPORTED_DOCUMENT_TYPE: "CCDA_BUILD_UNSUPPORTED_DOCUMENT_TYPE",
  CCDA_BUILD_FIELD_NOT_CARRIED: "CCDA_BUILD_FIELD_NOT_CARRIED",
  CCDA_BUILD_INVALID_TIMESTAMP: "CCDA_BUILD_INVALID_TIMESTAMP",
  CCDA_BUILD_FORBIDDEN_CHARACTER: "CCDA_BUILD_FORBIDDEN_CHARACTER",
  CCDA_BUILD_CODE_REQUIRED: "CCDA_BUILD_CODE_REQUIRED",
  CCDA_BUILD_DISPLAY_NAME_REQUIRED: "CCDA_BUILD_DISPLAY_NAME_REQUIRED",
  CCDA_BUILD_RESOLUTION_WITHOUT_RESOLVED_STATUS: "CCDA_BUILD_RESOLUTION_WITHOUT_RESOLVED_STATUS",
  CCDA_BUILD_ALLERGEN_REQUIRED: "CCDA_BUILD_ALLERGEN_REQUIRED",
  CCDA_BUILD_RESULT_VALUE_FORM: "CCDA_BUILD_RESULT_VALUE_FORM",
  CCDA_BUILD_PROCEDURE_VALUE_REQUIRED: "CCDA_BUILD_PROCEDURE_VALUE_REQUIRED",
  CCDA_BUILD_EMPTY_ORGANIZER: "CCDA_BUILD_EMPTY_ORGANIZER",
} as const;

/**
 * The code a {@link CcdaBuildError} carries: the union of the values of
 * {@link CCDA_BUILD_ERROR_CODES}.
 *
 * @example
 * ```ts
 * import type { CcdaBuildErrorCode } from "@cosyte/ccda";
 * const code: CcdaBuildErrorCode = "CCDA_BUILD_INVALID_TIMESTAMP";
 * ```
 */
export type CcdaBuildErrorCode =
  (typeof CCDA_BUILD_ERROR_CODES)[keyof typeof CCDA_BUILD_ERROR_CODES];

/**
 * Thrown by `buildCcda`, and by `editCcda` for the section content it builds, when the input
 * cannot be written as a truthful C-CDA document: an unsupported document type, content the type
 * does not carry, a malformed timestamp, a character XML forbids, or a coded entry missing what
 * its template requires. Narrow with `instanceof`, then on `code`. The message names the field and
 * the rule, never a value from the input.
 *
 * @example
 * ```ts
 * import { buildCcda, CcdaBuildError } from "@cosyte/ccda";
 * try {
 *   buildCcda({ patient: { mrn: "SYNTH-1", birthTime: "2026-07-21" } });
 * } catch (err) {
 *   if (err instanceof CcdaBuildError && err.code === "CCDA_BUILD_INVALID_TIMESTAMP") {
 *     // write the date as an HL7 v3 TS, such as "20260721"
 *   }
 * }
 * ```
 */
export class CcdaBuildError extends Error {
  /** The stable {@link CcdaBuildErrorCode} discriminant. */
  public readonly code: CcdaBuildErrorCode;

  /**
   * Construct a new `CcdaBuildError`.
   *
   * @param code - The stable refusal code.
   * @param message - An explanation naming the field and the rule, never a value from the input.
   * @internal
   */
  public constructor(code: CcdaBuildErrorCode, message: string) {
    super(message);
    this.name = "CcdaBuildError";
    this.code = code;
  }
}
