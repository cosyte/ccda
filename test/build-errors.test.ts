import { describe, expect, it } from "vitest";
import { sortedCodeSet } from "@cosyte/test-utils";

import {
  buildCcda,
  CcdaBuildError,
  CcdaProfileDefinitionError,
  CCDA_BUILD_ERROR_CODES,
  CCDA_PROFILE_ERROR_CODES,
  defineCcdaProfile,
  type BuildCcdaInit,
  type CcdaBuildErrorCode,
  type CcdaProfileErrorCode,
  type DefineCcdaProfileOptions,
} from "../src/index.js";

/**
 * Everything `buildCcda` and `defineCcdaProfile` throw is one of the library's own coded errors,
 * and no build refusal quotes the timestamp, code, or display name it was handed. Each code below
 * has an input that triggers it, and each build input plants a marker where the caller's data
 * goes, so a message that echoed it would fail here.
 */

const MARKER = "SYNTHMARKER";
const PATIENT = { mrn: "SYNTH-1" } as const;
const PROBLEM = { code: "59621000", displayName: "Essential hypertension" } as const;

/** One input per build code, each carrying the marker in the data the refusal is about. */
const BUILD_CASES: Readonly<Record<CcdaBuildErrorCode, unknown>> = {
  CCDA_BUILD_UNSUPPORTED_DOCUMENT_TYPE: { documentType: MARKER, patient: PATIENT },
  CCDA_BUILD_FIELD_NOT_CARRIED: { patient: PATIENT, hospitalCourse: MARKER },
  CCDA_BUILD_INVALID_TIMESTAMP: {
    patient: PATIENT,
    problems: [{ problem: PROBLEM, onset: MARKER }],
  },
  CCDA_BUILD_FORBIDDEN_CHARACTER: {
    patient: PATIENT,
    problems: [{ problem: { code: "59621000", displayName: `${MARKER}\u0001` } }],
  },
  CCDA_BUILD_CODE_REQUIRED: { patient: PATIENT, problems: [{ problem: MARKER }] },
  CCDA_BUILD_DISPLAY_NAME_REQUIRED: {
    patient: PATIENT,
    problems: [{ problem: { code: MARKER, displayName: "" } }],
  },
  CCDA_BUILD_RESOLUTION_WITHOUT_RESOLVED_STATUS: {
    patient: PATIENT,
    problems: [{ problem: PROBLEM, status: MARKER, resolution: "20240101" }],
  },
  CCDA_BUILD_ALLERGEN_REQUIRED: { patient: PATIENT, allergies: [{}] },
  CCDA_BUILD_RESULT_VALUE_FORM: {
    patient: PATIENT,
    results: [
      {
        code: { code: "24323-8", displayName: "Comprehensive metabolic panel" },
        results: [{ test: { code: "2345-7", displayName: MARKER } }],
      },
    ],
  },
  CCDA_BUILD_PROCEDURE_VALUE_REQUIRED: {
    patient: PATIENT,
    procedures: [{ kind: "observation", code: { code: "36228007", displayName: MARKER } }],
  },
  CCDA_BUILD_EMPTY_ORGANIZER: { patient: PATIENT, functionalStatusOrganizers: [{ findings: [] }] },
};

/** One definition per profile code. */
const PROFILE_CASES: Readonly<Record<CcdaProfileErrorCode, unknown>> = {
  CCDA_PROFILE_OPTIONS_REQUIRED: undefined,
  CCDA_PROFILE_NAME_REQUIRED: { name: "  " },
  CCDA_PROFILE_UNKNOWN_OPTION: { name: "synthetic", tolerates: [] },
  CCDA_PROFILE_UNKNOWN_WARNING_CODE: {
    name: "synthetic",
    tolerate: [{ code: "MISSING_TEMPLATE_ID", rationale: "Synthetic." }],
  },
  CCDA_PROFILE_SAFETY_CRITICAL_CODE: {
    name: "synthetic",
    tolerate: [{ code: "CCDA_MISSING_DOSE_QUANTITY", rationale: "Synthetic." }],
  },
  CCDA_PROFILE_RATIONALE_REQUIRED: {
    name: "synthetic",
    tolerate: [{ code: "CCDA_MISSING_TEMPLATE_ID", rationale: "" }],
  },
};

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("buildCcda refusals", () => {
  it("lists every code, key equal to value", () => {
    expect(sortedCodeSet(CCDA_BUILD_ERROR_CODES)).toEqual(Object.keys(BUILD_CASES).sort());
    for (const [key, value] of Object.entries(CCDA_BUILD_ERROR_CODES)) expect(value).toBe(key);
  });

  it.each(Object.entries(BUILD_CASES))(
    "throws %s as a CcdaBuildError, quoting none of the input",
    (code, init) => {
      const error = thrownBy(() => buildCcda(init as BuildCcdaInit));
      expect(error).toBeInstanceOf(CcdaBuildError);
      expect(error).not.toBeInstanceOf(TypeError);
      const built = error as CcdaBuildError;
      expect(built.code).toBe(code);
      expect(built.name).toBe("CcdaBuildError");
      expect(built.message).not.toContain(MARKER);
    },
  );
});

describe("defineCcdaProfile refusals", () => {
  it("lists every code, key equal to value", () => {
    expect(sortedCodeSet(CCDA_PROFILE_ERROR_CODES)).toEqual(Object.keys(PROFILE_CASES).sort());
    for (const [key, value] of Object.entries(CCDA_PROFILE_ERROR_CODES)) expect(value).toBe(key);
  });

  it.each(Object.entries(PROFILE_CASES))(
    "throws %s as a coded CcdaProfileDefinitionError",
    (code, options) => {
      const error = thrownBy(() => defineCcdaProfile(options as DefineCcdaProfileOptions));
      expect(error).toBeInstanceOf(CcdaProfileDefinitionError);
      expect((error as CcdaProfileDefinitionError).code).toBe(code);
    },
  );
});
