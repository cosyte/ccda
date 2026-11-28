#!/usr/bin/env tsx
/**
 * `@cosyte/ccda` PHI scanner, the CI and pre-commit half of the PHI commit gate.
 *
 * The scan itself is the shared engine, `runPhiScan` from `@cosyte/script-utils/phi-scan`: the
 * three routes (`all`, `--staged`, named paths), the walk, the union with the bytes git carries,
 * the completeness rule, the allow-list, the `--allow-fixture` refusal and its log in
 * `phi-scan-overrides.md`, the report, and the format-agnostic floor (a dashed Social Security
 * number shape and an email at an undeclared domain, over every file). This file adds only what the
 * engine cannot know: the C-CDA field detectors, as one plug-in (`CCDA_DETECTOR`), and the scope
 * this repository has always scanned.
 *
 * WHAT THE PLUG-IN READS. A target is a C-CDA document, and gets the field detectors, when it has a
 * native extension (`.xml`, `.cda`, `.ccda`), lives under `test/`, or carries a C-CDA marker
 * (`<ClinicalDocument`, `urn:hl7-org:v3`, `<recordTarget`, `<patientRole`) while not being
 * hand-written source under `src/` or `scripts/`. Detection follows the bytes, not the name, so a
 * real document saved as `notes.md` is still scanned as one. The detectors read only the element
 * text and attributes that carry each category, after decoding character references and CDATA:
 *
 *   `name/given`, `name/family`, `name`   person-name tokens not declared by a `NAME` line
 *   `birthTime@value`                     a date of birth not declared by a `DOB` line
 *   `id@extension`                        a 9-digit extension under the US SSN OID, or a bare
 *                                         numeric extension of 6 or more digits, not declared by
 *                                         an `ID` line
 *   `streetAddressLine`, `city`,          an address part not declared by `ADDR`, `CITY` or `ZIP`
 *   `postalCode`
 *   `telecom@value`                       a dialable number of 10 or more digits without `555`
 *
 * A finding names the place and the rule, and the engine prints its own sentence for the rule. No
 * finding carries the text it matched: the engine refuses a finding with any other field.
 *
 * ONE MORE FLOOR CASE, KEPT FROM THE SCANNER THIS REPLACES. The engine's floor clears a dashed SSN
 * whose digits an `ID` line declares. The scanner this file replaces flagged every dashed SSN shape
 * whatever the allow-list said, so the plug-in flags the ones the engine clears (`(ssn)`), and no
 * dashed SSN shape passes here that passed nothing before. It also reads the text with its CDATA
 * markers removed, as that scanner did, and reports a dashed SSN or an email that only that reading
 * shows: one a CDATA boundary splits.
 *
 * SCOPE. Every route reads every file, Markdown included: this repository's scan has never exempted
 * Markdown, so `isWalkReadable` and `isStagedReadable` admit every path. One literal path is read
 * by no sweeping route, `test/scripts/phi-scan.test.ts`, the scanner's own test, which embeds
 * real-looking violators on purpose; `pnpm phi-scan test/scripts/phi-scan.test.ts` still reads it.
 * One literal path is read by the floor and not by the field detectors, `CHANGELOG.md`, which is
 * generated and quotes this scanner's own negative controls (an entity-encoded name among them).
 *
 * EXIT CODES. 0 clean, 1 hits found, 2 the scan refused or could not run. The engine is loaded
 * inside the handler below rather than by a static import, so an engine that is not installed
 * refuses at 2 instead of taking node's own exit 1, which means hits found.
 */

import type { AllowList, PhiDetector, PhiFinding, PhiRule } from "@cosyte/script-utils/phi-scan";

/** The scanner's own test, read by no sweeping route. See the docblock above. */
const EXCLUDED_PATHS: ReadonlySet<string> = new Set(["test/scripts/phi-scan.test.ts"]);

/** Read by the floor and not by the field detectors. See the docblock above. */
const STRUCTURED_EXEMPT_PATHS: ReadonlySet<string> = new Set(["CHANGELOG.md"]);

/** The HL7 v3 OID of a United States Social Security number. */
const SSN_ROOT_OID = "2.16.840.1.113883.4.1";

/** Honorific, degree and suffix words in a bare `<name>`, which identify nobody. */
const NAME_NOISE_TOKENS: ReadonlySet<string> = new Set([
  "MD",
  "DO",
  "DR",
  "MR",
  "MRS",
  "MS",
  "MISS",
  "JR",
  "SR",
  "II",
  "III",
  "IV",
  "RN",
  "NP",
  "PA",
  "PHD",
  "DDS",
  "DMD",
  "ESQ",
  "PROF",
  "FNP",
  "APRN",
]);

/** Every place the plug-in may name, declared to the engine. */
const PLACES = [
  "name/given",
  "name/family",
  "name",
  "birthTime@value",
  "id@extension",
  "streetAddressLine",
  "city",
  "postalCode",
  "telecom@value",
  "(ssn)",
  "(email)",
] as const;

type Place = (typeof PLACES)[number];

function safeFromCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
  try {
    return String.fromCodePoint(cp);
  } catch {
    return "";
  }
}

/**
 * Decode character references and the five predefined entities, so `&#x53;mith` cannot carry a
 * name past the comparison. `&amp;` is decoded last, so a literal `&` is not read twice.
 */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => safeFromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => safeFromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

/** Replace every CDATA section with its inner text. */
function stripCdata(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)]]>/g, (_m, inner: string) => inner);
}

function reEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The one-based line of an offset. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

/**
 * The direct text of every leaf `<localName>` element, prefix and case tolerant, decoded, with its
 * offset. An element with child elements yields an empty body and is skipped; its children are
 * matched on their own.
 */
function* leafTexts(text: string, localName: string): Generator<[string, number]> {
  const n = reEscape(localName);
  const re = new RegExp(`<(?:[\\w.-]+:)?${n}\\b[^>]*>([^<]*)</(?:[\\w.-]+:)?${n}\\s*>`, "gi");
  for (const m of text.matchAll(re)) {
    const body = m[1];
    if (body !== undefined && body.length > 0) yield [decodeXmlEntities(body), m.index];
  }
}

/** The attributes of one start-tag body, names lower-cased and unprefixed, values decoded. */
function parseAttrs(tagBody: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of tagBody.matchAll(re)) {
    const name = (m[1] ?? "").toLowerCase().replace(/^[\w.-]+:/, "");
    if (name.length > 0) out[name] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return out;
}

/** The attributes of every `<localName ...>` start tag, with its offset. */
function* elementTags(
  text: string,
  localName: string,
): Generator<[Record<string, string>, number]> {
  const n = reEscape(localName);
  const re = new RegExp(`<(?:[\\w.-]+:)?${n}\\b([^>]*?)/?>`, "gi");
  for (const m of text.matchAll(re)) yield [parseAttrs(m[1] ?? ""), m.index];
}

/** Name tokens: a single Latin letter is an initial and dropped; a single CJK character is kept. */
function nameTokens(value: string): string[] {
  const out: string[] = [];
  for (const raw of value.split(/[^\p{L}]+/u)) {
    if (raw.length === 0 || !/\p{L}/u.test(raw)) continue;
    const isCjk = /[぀-ヿ㐀-鿿가-힯]/u.test(raw);
    if (raw.length < 2 && !isCjk) continue;
    out.push(raw);
  }
  return out;
}

/** A birth time as `YYYYMMDD`, `YYYYMM` or `YYYY`, or null for a value that is not a date. */
function normalizeDob(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 8) {
    const d = digits.slice(0, 8);
    const month = Number(d.slice(4, 6));
    const day = Number(d.slice(6, 8));
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return d;
  }
  if (/^\d{6}$/.test(digits)) {
    const month = Number(digits.slice(4, 6));
    if (month < 1 || month > 12) return null;
    return digits;
  }
  if (/^\d{4}$/.test(digits)) return digits;
  return null;
}

/** True when the text carries a C-CDA structural marker. */
function hasCdaMarker(text: string): boolean {
  return (
    /<(?:[\w.-]+:)?ClinicalDocument\b/i.test(text) ||
    /urn:hl7-org:v3/i.test(text) ||
    /<(?:[\w.-]+:)?recordTarget\b/i.test(text) ||
    /<(?:[\w.-]+:)?patientRole\b/i.test(text)
  );
}

/**
 * Hand-written source under `src/` or `scripts/`. It SUBTRACTS the field detectors from a file that
 * mentions a C-CDA marker in a comment or an example string, so do not widen it: a file it newly
 * matched would lose the field detectors.
 */
function isSourceCode(path: string): boolean {
  return (
    /\.(?:ts|tsx|js|mjs|cjs)$/i.test(path) &&
    (path.startsWith("src/") || path.startsWith("scripts/"))
  );
}

/** Whether a target gets the field detectors. See the docblock above. */
function looksLikeCda(text: string, path: string): boolean {
  if (/\.(?:xml|cda|ccda)$/i.test(path)) return true;
  if (path.startsWith("test/")) return true;
  return hasCdaMarker(text) && !isSourceCode(path);
}

/** The field findings for one C-CDA document. */
function cdaFindings(source: string, allow: AllowList): PhiFinding[] {
  const text = stripCdata(source);
  const found: PhiFinding[] = [];
  const add = (place: Place, rule: PhiRule, offset: number): void => {
    found.push({ place, rule, line: lineAt(text, offset) });
  };

  for (const loc of ["given", "family"] as const) {
    for (const [body, at] of leafTexts(text, loc)) {
      for (const tok of nameTokens(body)) {
        if (NAME_NOISE_TOKENS.has(tok.toUpperCase())) continue;
        if (!allow.names.has(tok.toUpperCase())) add(`name/${loc}`, "name", at);
      }
    }
  }
  for (const [body, at] of leafTexts(text, "name")) {
    for (const tok of nameTokens(body)) {
      if (NAME_NOISE_TOKENS.has(tok.toUpperCase())) continue;
      if (!allow.names.has(tok.toUpperCase())) add("name", "name", at);
    }
  }

  for (const [attrs, at] of elementTags(text, "birthTime")) {
    const v = attrs["value"];
    if (v === undefined) continue;
    const dob = normalizeDob(v);
    if (dob !== null && !allow.dobs.has(dob)) add("birthTime@value", "birth-date", at);
  }

  for (const [attrs, at] of elementTags(text, "id")) {
    const root = (attrs["root"] ?? "").trim();
    const ext = (attrs["extension"] ?? "").trim();
    if (ext.length === 0) continue;
    const extUpper = ext.toUpperCase();
    const digits = ext.replace(/\D/g, "");
    if (root === SSN_ROOT_OID) {
      if (/^\d{9}$/.test(digits) && !allow.ids.has(extUpper) && !allow.ids.has(digits)) {
        add("id@extension", "ssn", at);
      }
      continue;
    }
    if (/^\d{6,}$/.test(ext) && !allow.ids.has(extUpper)) add("id@extension", "identifier", at);
  }

  for (const [body, at] of leafTexts(text, "streetAddressLine")) {
    const street = body.trim();
    if (/^\d+\s+\p{L}/u.test(street) && !allow.addresses.has(street.toLowerCase())) {
      add("streetAddressLine", "address", at);
    }
  }
  for (const [body, at] of leafTexts(text, "city")) {
    for (const tok of nameTokens(body)) {
      if (!allow.cities.has(tok.toUpperCase())) add("city", "address", at);
    }
  }
  for (const [body, at] of leafTexts(text, "postalCode")) {
    const zip = body.trim();
    if (/^\d{5}(?:-\d{4})?$/.test(zip) && !allow.zips.has(zip)) add("postalCode", "address", at);
  }

  for (const [attrs, at] of elementTags(text, "telecom")) {
    const v = attrs["value"];
    if (v === undefined || v.length === 0 || /^mailto:/i.test(v)) continue;
    const digits = v.replace(/\D/g, "");
    if (digits.length >= 10 && !digits.includes("555")) add("telecom@value", "phone", at);
  }

  return found;
}

const DASHED_SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

/** The dashed SSN shapes the engine's floor clears through an `ID` line. See the docblock above. */
function declaredDashedSsnFindings(text: string, allow: AllowList): PhiFinding[] {
  const found: PhiFinding[] = [];
  for (const m of text.matchAll(DASHED_SSN)) {
    const declared = allow.ids.has(m[0].toUpperCase()) || allow.ids.has(m[0].replace(/\D/g, ""));
    if (declared) found.push({ place: "(ssn)", rule: "ssn", line: lineAt(text, m.index) });
  }
  return found;
}

/** Each match of a pattern, counted by its text. */
function matchCounts(text: string, pattern: RegExp): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(pattern)) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  return counts;
}

/**
 * The dashed SSN shapes and the emails at an undeclared domain that only the text with its CDATA
 * markers removed holds, such as a shape whose last group starts a CDATA section. The engine's floor reads the raw
 * bytes, where the markers split the shape; the scanner this file replaces read the text without
 * them. A match the raw text also holds is the floor's to report, and is skipped here. CDATA
 * markers hold no line break, so a line number is the same in both texts.
 */
function cdataSplitFindings(text: string, allow: AllowList): PhiFinding[] {
  const stripped = stripCdata(text);
  if (stripped === text) return [];
  const found: PhiFinding[] = [];
  const rawSsns = matchCounts(text, DASHED_SSN);
  for (const m of stripped.matchAll(DASHED_SSN)) {
    const left = rawSsns.get(m[0]) ?? 0;
    if (left > 0) rawSsns.set(m[0], left - 1);
    else found.push({ place: "(ssn)", rule: "ssn", line: lineAt(stripped, m.index) });
  }
  const rawEmails = matchCounts(text, EMAIL);
  for (const m of stripped.matchAll(EMAIL)) {
    const left = rawEmails.get(m[0]) ?? 0;
    if (left > 0) {
      rawEmails.set(m[0], left - 1);
      continue;
    }
    const domain = (m[1] ?? "").toLowerCase();
    if (allow.emails.has(m[0].toLowerCase()) || allow.emailDomains.has(domain)) continue;
    found.push({ place: "(email)", rule: "email", line: lineAt(stripped, m.index) });
  }
  return found;
}

/** The C-CDA field detectors, as one plug-in of the shared engine. */
const CCDA_DETECTOR: PhiDetector = {
  name: "ccda",
  places: PLACES,
  detect({ path, text, allow }) {
    const found = [...declaredDashedSsnFindings(text, allow), ...cdataSplitFindings(text, allow)];
    if (looksLikeCda(stripCdata(text), path) && !STRUCTURED_EXEMPT_PATHS.has(path)) {
      found.push(...cdaFindings(text, allow));
    }
    return found;
  },
};

function refuseOnFailure(err: unknown): number {
  process.stderr.write(
    `[phi-scan] the scan failed and did not complete: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  return 2;
}

void import("@cosyte/script-utils/phi-scan")
  .then(({ runPhiScan }) =>
    runPhiScan({
      exitCodes: { clean: 0, hits: 1, refuse: 2 },
      scanRoots: ["."],
      isWalkReadable: () => true,
      isStagedReadable: () => true,
      excludedPaths: EXCLUDED_PATHS,
      detectors: [CCDA_DETECTOR],
    }),
  )
  .catch(refuseOnFailure)
  .then((exitCode) => process.exit(exitCode));
