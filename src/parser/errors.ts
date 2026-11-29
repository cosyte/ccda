/**
 * Fatal error taxonomy for the `@cosyte/ccda` parser pipeline. Seven Tier-3
 * codes cover every unrecoverable structural / safety failure; anything less
 * severe is a Tier-2 warning (see `./warnings.ts`). `CcdaParseError` is thrown
 * directly; consumers narrow via the `code` discriminant.
 *
 * The first five codes are **security fatals** raised by the hardened XML
 * substrate (`./secure-xml.ts`) before or during DOM construction, they are
 * the load-bearing defense against hostile XML (XXE, billion-laughs, oversized,
 * pathologically deep, or pathologically wide payloads). The last two cover
 * malformed input and a well-formed-but-wrong-root document.
 */

import { unprefixedKeys, type UnprefixedKeys } from "./legacy-codes.js";
import type { CcdaPosition } from "./types.js";

/**
 * Stable string codes for every Tier-3 fatal the parser may throw. Consumers
 * narrow on `err.code` to react to specific structural or safety failures.
 * Each code is its own value (`key === value`) so the set survives
 * `Object.values(...)` into a snapshot tripwire. Renaming a code is a
 * **breaking change**.
 *
 * @example
 * ```ts
 * import { parseCcda, CCDA_FATAL_CODES, CcdaParseError } from "@cosyte/ccda";
 * try {
 *   parseCcda(hostileXml);
 * } catch (err) {
 *   if (err instanceof CcdaParseError && err.code === CCDA_FATAL_CODES.CCDA_XXE_OR_DTD_PRESENT) {
 *     // reject the document, it declared a DTD / external entity
 *   }
 * }
 * ```
 */
export const CCDA_FATAL_CODES = {
  CCDA_XXE_OR_DTD_PRESENT: "CCDA_XXE_OR_DTD_PRESENT",
  CCDA_ENTITY_EXPANSION_LIMIT: "CCDA_ENTITY_EXPANSION_LIMIT",
  CCDA_INPUT_SIZE_LIMIT_EXCEEDED: "CCDA_INPUT_SIZE_LIMIT_EXCEEDED",
  CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED: "CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED",
  CCDA_NODE_COUNT_LIMIT_EXCEEDED: "CCDA_NODE_COUNT_LIMIT_EXCEEDED",
  CCDA_NOT_WELL_FORMED_XML: "CCDA_NOT_WELL_FORMED_XML",
  CCDA_NOT_A_CLINICAL_DOCUMENT: "CCDA_NOT_A_CLINICAL_DOCUMENT",
} as const;

/**
 * Discriminant type for `CcdaParseError.code`. Narrowing a caught error by
 * this code guarantees a typo-free comparison against the `CCDA_FATAL_CODES`
 * registry. The set is open: a release may add a code, so a `switch` over it
 * keeps a `default` branch.
 *
 * @example
 * ```ts
 * import type { CcdaFatalCode } from "@cosyte/ccda";
 * function describe(code: CcdaFatalCode): string {
 *   switch (code) {
 *     case "CCDA_XXE_OR_DTD_PRESENT":
 *       return "document declared a DTD or external entity";
 *     case "CCDA_ENTITY_EXPANSION_LIMIT":
 *       return "too many entity expansions";
 *     case "CCDA_INPUT_SIZE_LIMIT_EXCEEDED":
 *       return "input too large";
 *     case "CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED":
 *       return "nesting too deep";
 *     case "CCDA_NODE_COUNT_LIMIT_EXCEEDED":
 *       return "too many elements";
 *     case "CCDA_NOT_WELL_FORMED_XML":
 *       return "XML did not parse";
 *     case "CCDA_NOT_A_CLINICAL_DOCUMENT":
 *       return "root element is not ClinicalDocument";
 *     default:
 *       return `fatal: ${String(code)}`;
 *   }
 * }
 * ```
 */
export type CcdaFatalCode = (typeof CCDA_FATAL_CODES)[keyof typeof CCDA_FATAL_CODES];

/**
 * The fatal codes keyed by their names before the `CCDA_` prefix, each holding the current code:
 * `FATAL_CODES.NOT_WELL_FORMED_XML` is `"CCDA_NOT_WELL_FORMED_XML"`.
 *
 * @deprecated Use {@link CCDA_FATAL_CODES}, whose keys carry the prefix. Removed in the next minor
 * release.
 *
 * @example
 * ```ts
 * import { FATAL_CODES } from "@cosyte/ccda";
 * FATAL_CODES.NOT_WELL_FORMED_XML; // "CCDA_NOT_WELL_FORMED_XML"
 * ```
 */
export const FATAL_CODES: UnprefixedKeys<typeof CCDA_FATAL_CODES> =
  unprefixedKeys(CCDA_FATAL_CODES);

/**
 * The old name of {@link CcdaFatalCode}.
 *
 * @deprecated Use {@link CcdaFatalCode}. Removed in the next minor release.
 *
 * @example
 * ```ts
 * import type { FatalCode } from "@cosyte/ccda";
 * const code: FatalCode = "CCDA_NOT_WELL_FORMED_XML";
 * ```
 */
export type FatalCode = CcdaFatalCode;

/**
 * The frozen message registry for the Tier-3 fatals, the mirror of
 * `WARNING_MESSAGES` in `./warnings.ts`: one constant string per
 * {@link CcdaFatalCode}, and nothing from the document ever contributes a
 * character.
 *
 * `CCDA_NOT_A_CLINICAL_DOCUMENT` is the reason this registry exists rather than a
 * set of template literals. It used to report `Root element is <X>`, copying an
 * XML local name (which a sender controls, unbounded) into `err.message` and,
 * under `{ strict: true }`, into `err.stack` and whatever an error reporter
 * ships onward. The limit messages named their byte counts; a caller already
 * knows the cap it passed, and the size is on the input it holds.
 *
 * @internal
 */
export const FATAL_MESSAGES: Readonly<Record<CcdaFatalCode, string>> = Object.freeze({
  CCDA_XXE_OR_DTD_PRESENT:
    "Input declares a DTD/DOCTYPE or custom entity; rejected to prevent XXE / external-entity attacks.",
  CCDA_ENTITY_EXPANSION_LIMIT: "Input exceeds the custom entity-reference cap.",
  CCDA_INPUT_SIZE_LIMIT_EXCEEDED: "Input exceeds the byte cap.",
  CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED: "Element nesting exceeds the depth cap.",
  CCDA_NODE_COUNT_LIMIT_EXCEEDED: "Element count exceeds the node cap.",
  CCDA_NOT_WELL_FORMED_XML: "Input is not well-formed XML.",
  CCDA_NOT_A_CLINICAL_DOCUMENT:
    "The root element is not a ClinicalDocument in the HL7 v3 namespace.",
});

/**
 * Thrown by `parseCcda` (and the secure XML substrate it calls) when the
 * input violates one of the seven unrecoverable Tier-3 rules, a declared
 * DTD/external entity, entity-expansion or size/depth/node-count limits,
 * malformed XML, or a well-formed document whose root is not
 * `ClinicalDocument`. Carries a bounded structural {@link CcdaPosition} and a
 * `message` taken whole from {@link FATAL_MESSAGES}; unlike some sibling parsers
 * it retains no raw input snippet, precisely because C-CDA payloads are clinical
 * documents and any snippet would risk leaking PHI. Nothing the document said
 * reaches `err.message` or, under `{ strict: true }`, `err.stack`.
 *
 * @example
 * ```ts
 * import { parseCcda, CcdaParseError } from "@cosyte/ccda";
 * try {
 *   parseCcda(raw);
 * } catch (err) {
 *   if (err instanceof CcdaParseError && err.code === "CCDA_NOT_A_CLINICAL_DOCUMENT") {
 *     // err.position, err.code available, no PHI in either
 *   }
 * }
 * ```
 */
export class CcdaParseError extends Error {
  public readonly code: CcdaFatalCode;
  public readonly position: CcdaPosition;

  /**
   * Construct a new `CcdaParseError`. All three fields are required so every
   * thrower populates a code, a message (which must come from
   * {@link FATAL_MESSAGES}, never be built from the input), and a structural
   * position.
   *
   * @internal
   */
  public constructor(code: CcdaFatalCode, message: string, position: CcdaPosition) {
    super(message);
    this.name = "CcdaParseError";
    this.code = code;
    this.position = position;
  }
}

/**
 * Stable string codes for every refusal {@link CcdaProfileDefinitionError}
 * carries, one entry per code with the key equal to the value. The set is open:
 * a release may add a code, so a `switch` over it keeps a `default` branch.
 *
 * @example
 * ```ts
 * import { defineCcdaProfile, CcdaProfileDefinitionError, CCDA_PROFILE_ERROR_CODES } from "@cosyte/ccda";
 * try {
 *   defineCcdaProfile({ name: "" });
 * } catch (err) {
 *   const nameRequired = CCDA_PROFILE_ERROR_CODES.CCDA_PROFILE_NAME_REQUIRED;
 *   if (err instanceof CcdaProfileDefinitionError && err.code === nameRequired) {
 *     // give the profile a name
 *   }
 * }
 * ```
 */
export const CCDA_PROFILE_ERROR_CODES = {
  CCDA_PROFILE_OPTIONS_REQUIRED: "CCDA_PROFILE_OPTIONS_REQUIRED",
  CCDA_PROFILE_NAME_REQUIRED: "CCDA_PROFILE_NAME_REQUIRED",
  CCDA_PROFILE_UNKNOWN_OPTION: "CCDA_PROFILE_UNKNOWN_OPTION",
  CCDA_PROFILE_UNKNOWN_WARNING_CODE: "CCDA_PROFILE_UNKNOWN_WARNING_CODE",
  CCDA_PROFILE_SAFETY_CRITICAL_CODE: "CCDA_PROFILE_SAFETY_CRITICAL_CODE",
  CCDA_PROFILE_RATIONALE_REQUIRED: "CCDA_PROFILE_RATIONALE_REQUIRED",
} as const;

/**
 * The code a {@link CcdaProfileDefinitionError} carries: the union of the
 * values of {@link CCDA_PROFILE_ERROR_CODES}.
 *
 * @example
 * ```ts
 * import type { CcdaProfileErrorCode } from "@cosyte/ccda";
 * const code: CcdaProfileErrorCode = "CCDA_PROFILE_SAFETY_CRITICAL_CODE";
 * ```
 */
export type CcdaProfileErrorCode =
  (typeof CCDA_PROFILE_ERROR_CODES)[keyof typeof CCDA_PROFILE_ERROR_CODES];

/**
 * Thrown by `defineCcdaProfile` when a profile definition is structurally
 * invalid, a missing/empty `name`, an unknown option key, a `tolerate` entry
 * whose `code` is not a real {@link CcdaWarningCode}, a missing `rationale`, or,
 * the load-bearing safety rule, an attempt to tolerate a **safety-critical**
 * warning code. Each refusal carries its own `code` from
 * {@link CCDA_PROFILE_ERROR_CODES}. Distinct from {@link CcdaParseError} (which
 * is about a *document*): this is about a malformed *profile*, so it is never
 * part of the lenient parse path and carries no `CcdaPosition`.
 *
 * @example
 * ```ts
 * import { defineCcdaProfile, CcdaProfileDefinitionError } from "@cosyte/ccda";
 * try {
 *   defineCcdaProfile({ name: "bad", tolerate: [{ code: "CCDA_MISSING_DOSE_QUANTITY", rationale: "x" }] });
 * } catch (err) {
 *   if (err instanceof CcdaProfileDefinitionError && err.code === "CCDA_PROFILE_SAFETY_CRITICAL_CODE") {
 *     // a profile may never tolerate a safety-critical code
 *   }
 * }
 * ```
 */
export class CcdaProfileDefinitionError extends Error {
  /** The stable {@link CcdaProfileErrorCode} discriminant. */
  public readonly code: CcdaProfileErrorCode;
  /** The offending profile's name, when known at throw time. */
  public readonly profileName: string | undefined;

  /**
   * Construct a new `CcdaProfileDefinitionError`.
   *
   * @internal
   */
  public constructor(code: CcdaProfileErrorCode, message: string, profileName?: string) {
    super(message);
    this.name = "CcdaProfileDefinitionError";
    this.code = code;
    this.profileName = profileName;
  }
}
