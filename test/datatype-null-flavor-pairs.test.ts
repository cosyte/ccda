/**
 * The exact shape `parseBl`, `parseSt` and `parseEd` return, and when each one reports a
 * `nullFlavor` declared beside a value. Every value here is invented: a boolean, a short title, a
 * plain-text body and a local reference.
 *
 * The shapes are compared with `toStrictEqual`, so a field the element did not carry must be
 * absent from the result, not present and `undefined`.
 */

import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import type { Element } from "@xmldom/xmldom";

import { parseBl, parseEd, parseSt, CCDA_WARNING_CODES, type CcdaWarning } from "../src/index.js";

const NS = "urn:hl7-org:v3";

/** Parse a standalone HL7 v3 element fragment. */
function el(fragment: string): Element {
  const xml = `<wrap xmlns="${NS}">${fragment}</wrap>`;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const root = doc.documentElement;
  if (root === null || root.firstChild === null) throw new Error("fixture parse failed");
  return root.firstChild as Element;
}

function ctx(): { warnings: CcdaWarning[]; emit: (w: CcdaWarning) => void } {
  const warnings: CcdaWarning[] = [];
  return { warnings, emit: (w) => warnings.push(w) };
}

/** The one warning a contradictory pair raises, named for the datatype that carried it. */
function expectContradiction(warnings: readonly CcdaWarning[], datatype: string): void {
  expect(warnings.map((w) => w.code)).toStrictEqual([
    CCDA_WARNING_CODES.CCDA_CONTRADICTORY_NULL_FLAVOR,
  ]);
  expect(warnings[0]?.message.startsWith(`${datatype} element declares a nullFlavor`)).toBe(true);
}

describe("BL", () => {
  it("returns only the value when no nullFlavor is declared", () => {
    const c = ctx();
    expect(parseBl(el(`<value value="true"/>`), c)).toStrictEqual({ value: true });
    expect(c.warnings).toStrictEqual([]);
  });

  it("returns only the nullFlavor, with no warning, when no value is declared", () => {
    const c = ctx();
    expect(parseBl(el(`<value nullFlavor="NI"/>`), c)).toStrictEqual({ nullFlavor: "NI" });
    expect(c.warnings).toStrictEqual([]);
  });

  it("keeps both and warns once, naming BL, when a value and a nullFlavor are declared", () => {
    const c = ctx();
    expect(parseBl(el(`<value value="false" nullFlavor="NI"/>`), c)).toStrictEqual({
      value: false,
      nullFlavor: "NI",
    });
    expectContradiction(c.warnings, "BL");
  });
});

describe("ST", () => {
  it("returns only the text when no nullFlavor is declared", () => {
    const c = ctx();
    expect(parseSt(el(`<title>Sample title</title>`), c)).toStrictEqual({ value: "Sample title" });
    expect(c.warnings).toStrictEqual([]);
  });

  it("returns only the nullFlavor, with no warning, when the element is empty", () => {
    const c = ctx();
    expect(parseSt(el(`<title nullFlavor="UNK"/>`), c)).toStrictEqual({ nullFlavor: "UNK" });
    expect(c.warnings).toStrictEqual([]);
  });

  it("keeps both and warns once, naming ST, when text and a nullFlavor are declared", () => {
    const c = ctx();
    expect(parseSt(el(`<title nullFlavor="UNK">Sample title</title>`), c)).toStrictEqual({
      value: "Sample title",
      nullFlavor: "UNK",
    });
    expectContradiction(c.warnings, "ST");
  });
});

describe("ED", () => {
  it("returns only the inline text when nothing else is declared", () => {
    const c = ctx();
    expect(parseEd(el(`<text>Sample note</text>`), c)).toStrictEqual({ value: "Sample note" });
    expect(c.warnings).toStrictEqual([]);
  });

  it("returns only the reference when the element holds no text of its own", () => {
    const c = ctx();
    expect(parseEd(el(`<text><reference value="#note-1"/></text>`), c)).toStrictEqual({
      reference: "#note-1",
    });
    expect(c.warnings).toStrictEqual([]);
  });

  it("leaves the reference out when the reference element has no value", () => {
    const c = ctx();
    expect(
      parseEd(el(`<text mediaType="text/plain" representation="TXT"><reference/></text>`), c),
    ).toStrictEqual({ mediaType: "text/plain", representation: "TXT" });
    expect(c.warnings).toStrictEqual([]);
  });

  it("returns only the nullFlavor, with no warning, when neither text nor a reference is declared", () => {
    const c = ctx();
    expect(parseEd(el(`<text nullFlavor="MSK"/>`), c)).toStrictEqual({ nullFlavor: "MSK" });
    expect(c.warnings).toStrictEqual([]);
  });

  it("warns once, naming ED, when inline text and a nullFlavor are declared", () => {
    const c = ctx();
    expect(parseEd(el(`<text nullFlavor="MSK">Sample note</text>`), c)).toStrictEqual({
      value: "Sample note",
      nullFlavor: "MSK",
    });
    expectContradiction(c.warnings, "ED");
  });

  it("warns once, naming ED, when only a reference and a nullFlavor are declared", () => {
    const c = ctx();
    expect(
      parseEd(el(`<text nullFlavor="MSK"><reference value="#note-1"/></text>`), c),
    ).toStrictEqual({ reference: "#note-1", nullFlavor: "MSK" });
    expectContradiction(c.warnings, "ED");
  });
});
