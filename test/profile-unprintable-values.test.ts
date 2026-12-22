/**
 * `defineCcdaProfile` refuses a value it cannot print with its own error, never with the `TypeError`
 * that printing the value throws.
 */

import { describe, expect, it } from "vitest";

import {
  defineCcdaProfile,
  CcdaProfileDefinitionError,
  type DefineCcdaProfileOptions,
} from "../src/index.js";

/** Values `JSON.stringify` throws on, each with how a refusal shows it. */
const cyclic: Record<string, unknown> = {};
cyclic["self"] = cyclic;
const UNPRINTABLE: readonly (readonly [string, unknown, string])[] = [
  ["a BigInt", 1n, "[unprintable bigint]"],
  ["an object that contains itself", cyclic, "[unprintable object]"],
  [
    "an object whose conversion throws",
    {
      toJSON: (): never => {
        throw new Error("no text form");
      },
    },
    "[unprintable object]",
  ],
];

/** The error a definition throws, whatever its class. */
function thrownBy(opts: unknown): unknown {
  try {
    defineCcdaProfile(opts as DefineCcdaProfileOptions);
  } catch (error) {
    return error;
  }
  return expect.unreachable("the definition was accepted");
}

function refusal(opts: unknown): CcdaProfileDefinitionError {
  const error = thrownBy(opts);
  expect(error).toBeInstanceOf(CcdaProfileDefinitionError);
  return error as CcdaProfileDefinitionError;
}

describe("a profile name that cannot be printed", () => {
  it.each(UNPRINTABLE)("refuses %s with the profile error", (_label, name, shown) => {
    const error = refusal({ name });
    expect(error.message).toBe(
      `defineCcdaProfile: 'name' is required and must be a non-empty string. Received: ${shown}.`,
    );
    expect(error.profileName).toBeUndefined();
    expect(error.code).toBe("CCDA_PROFILE_NAME_REQUIRED");
  });

  it("refuses a symbol with the profile error, and shows it as undefined", () => {
    expect(refusal({ name: Symbol("site") }).message).toBe(
      "defineCcdaProfile: 'name' is required and must be a non-empty string. Received: undefined.",
    );
  });
});

describe("a profile name made only of spaces", () => {
  it("is refused with a message that shows the name", () => {
    const error = refusal({ name: "  " });
    expect(error.message).toBe(
      "defineCcdaProfile: 'name' is required and must be a non-empty string. Received: \"  \".",
    );
    expect(error.code).toBe("CCDA_PROFILE_NAME_REQUIRED");
    expect(error.profileName).toBe("  ");
  });
});

describe("any other option that cannot be printed", () => {
  it.each(UNPRINTABLE)("refuses a tolerated code that is %s", (_label, value, shown) => {
    const error = refusal({ name: "site", tolerate: [{ code: value, rationale: "sample" }] });
    expect(error.message).toBe(
      `Profile 'site' tolerate entry has unknown warning code ${shown}. Only codes in CCDA_WARNING_CODES may be tolerated.`,
    );
    expect(error.profileName).toBe("site");
  });
});
