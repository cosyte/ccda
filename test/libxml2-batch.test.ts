/**
 * The batched libxml2 verdicts of `test/_helpers/libxml2.ts` are the verdicts each text gets when
 * xmllint reads it alone, over the shapes the suites ask about: a character in a name, in an
 * attribute, in text and as a reference, for code points across every plane; an unterminated
 * comment, instruction and tag; and a processing instruction whose target starts with `xml`, which
 * xmllint warns about and still reads.
 */

import { describe, expect, it } from "vitest";

import { wellFormedAlone, wellFormedEach } from "./_helpers/libxml2.js";

const ROOT = '<ClinicalDocument xmlns="urn:hl7-org:v3">';

/** Code points across every plane and the edges of the ranges XML 1.0 names. */
const CODES = [
  0x1, 0x9, 0xa, 0xd, 0x1f, 0x20, 0x7f, 0x80, 0x85, 0x9f, 0xa0, 0xb7, 0xbf, 0xc0, 0xd7, 0xf7, 0x2ff,
  0x300, 0x36f, 0x37e, 0x2000, 0x200b, 0x200c, 0x200d, 0x2028, 0x2029, 0x203f, 0x2040, 0x2070,
  0x218f, 0x2190, 0x2bff, 0x2c00, 0x2fef, 0x2ff0, 0x3000, 0x3001, 0xd7ff, 0xe000, 0xf8ff, 0xf900,
  0xfdcf, 0xfdd0, 0xfdef, 0xfdf0, 0xfffd, 0xfffe, 0xffff, 0x10000, 0x1ffff, 0x20000, 0xeffff,
  0xf0000, 0x10ffff,
];

function texts(): string[] {
  const out: string[] = [];
  for (const code of CODES) {
    const ch = code >= 0xd800 && code <= 0xdfff ? "" : String.fromCodePoint(code);
    out.push(
      `<r><a${ch}/></r>`,
      `<r a="x${ch}y"/>`,
      `<r>x${ch}y</r>`,
      `<r>&#x${code.toString(16)};</r>`,
      `${ROOT}<id${ch}root="1"/></ClinicalDocument>`,
      `${ROOT}<?xml-synthetic x${ch}y?></ClinicalDocument>`,
    );
  }
  out.push(
    `${ROOT}<title>x</title><!--</ClinicalDocument>`,
    `${ROOT}<?synthetic x</ClinicalDocument>`,
    `${ROOT}<title>x</title><id root="1"`,
    "",
    "<r/>",
  );
  return out;
}

describe("libxml2's verdicts, asked for together", () => {
  it("are the verdicts each text gets alone", { timeout: 120_000 }, async () => {
    const all = texts();
    const batched = await wellFormedEach(all);
    const alone: boolean[] = [];
    for (const xml of all) alone.push(await wellFormedAlone(xml));
    expect(batched).toEqual(alone);
    // Both verdicts occur, so the comparison is not over one kind only.
    expect(alone).toContain(true);
    expect(alone).toContain(false);
  });
});
