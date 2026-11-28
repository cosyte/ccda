/**
 * libxml2's verdict on a text, through `xmllint-wasm`: well-formed XML 1.0 or not.
 *
 * Each `validateXML` call starts the WebAssembly build of xmllint anew, which costs tens of
 * milliseconds, while reading a short text costs well under one. So the verdicts a test needs are
 * asked for together: {@link wellFormedEach} hands every text to one `validateXML` call as its own
 * file and reads each file's verdict from the errors that name it. A verdict is kept for the rest of
 * the test file, keyed by the exact text, so {@link prefetch} in a `beforeAll` lets the cases of a
 * table each read theirs without starting xmllint again.
 *
 * A file is well-formed when no error names it; a warning that names it (xmllint warns, and still
 * exits 0, on a processing instruction whose target starts with `xml`) is not an error. When the
 * run as a whole is invalid and no error names any of its files, the attribution cannot be trusted,
 * so each text is asked for alone. `test/libxml2-batch.test.ts` holds the batched verdicts equal to
 * the single ones.
 */

import { validateXML } from "xmllint-wasm";

const verdicts = new Map<string, boolean>();

/** The file name the `index`th text of a batch is handed to xmllint under. */
const fileName = (index: number): string => `doc-${String(index)}.xml`;

/** libxml2's verdict on one text, asked for alone. */
export async function wellFormedAlone(xml: string): Promise<boolean> {
  const result = await validateXML({
    xml: [{ fileName: "doc.xml", contents: xml }],
    normalization: "format",
  });
  return result.valid;
}

/** libxml2's verdict on each text, in order, asked for in one `validateXML` call. */
export async function wellFormedEach(xmls: readonly string[]): Promise<boolean[]> {
  const todo = [...new Set(xmls.filter((xml) => !verdicts.has(xml)))];
  if (todo.length > 0) {
    const result = await validateXML({
      xml: todo.map((contents, index) => ({ fileName: fileName(index), contents })),
      normalization: "format",
    });
    const named = new Set<string>();
    for (const error of result.errors) {
      if (error.loc !== null && !/^\s*\S+\s+warning\b/u.test(error.message)) {
        named.add(error.loc.fileName);
      }
    }
    const refused = new Set(todo.map((_, index) => fileName(index)).filter((n) => named.has(n)));
    if (!result.valid && refused.size === 0) {
      for (const xml of todo) verdicts.set(xml, await wellFormedAlone(xml));
    } else {
      todo.forEach((xml, index) => verdicts.set(xml, !refused.has(fileName(index))));
    }
  }
  return xmls.map((xml) => verdicts.get(xml) === true);
}

/** libxml2's verdict on one text, from the verdicts already asked for when it is among them. */
export async function wellFormed(xml: string): Promise<boolean> {
  const [verdict] = await wellFormedEach([xml]);
  return verdict === true;
}

/** Ask for the verdicts on these texts now, so the cases that read them start no xmllint. */
export async function prefetch(xmls: readonly string[]): Promise<void> {
  await wellFormedEach(xmls);
}
