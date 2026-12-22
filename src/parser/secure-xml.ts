/**
 * Hardened XML substrate for `@cosyte/ccda`. This is the single place the
 * package builds a tree from untrusted input, and it owns the security
 * posture. A parse builds the compact tree of `./xml-tree.ts` when that reader
 * vouches for the text and an `@xmldom/xmldom` DOM otherwise; every check below
 * runs around both the same way:
 *
 * - **No DTD / DOCTYPE.** Any `<!DOCTYPE` or `<!ENTITY` declaration is rejected
 *   outright (`CCDA_XXE_OR_DTD_PRESENT`) before the DOM is built, this is the
 *   XXE / external-entity defense.
 * - **No external entity resolver.** `@xmldom/xmldom` is DOM-only and never
 *   dereferences external/system entities (no filesystem or network fetch);
 *   we additionally cap custom entity references (`CCDA_ENTITY_EXPANSION_LIMIT`) as
 *   billion-laughs defense-in-depth.
 * - **Size / depth / node-count caps.** Oversized payloads
 *   (`CCDA_INPUT_SIZE_LIMIT_EXCEEDED`), pathological nesting
 *   (`CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED`), and pathological fan-out
 *   (`CCDA_NODE_COUNT_LIMIT_EXCEEDED`) are rejected.
 * - **Base64 quarantine.** Embedded base64 (`<text mediaType=... representation="B64">`,
 *   nonXMLBody) is never decoded here, it survives as inert text in the DOM.
 *
 * A UTF-8 BOM is stripped (emitting `CCDA_ENCODING_BOM_STRIPPED`). Malformed XML
 * surfaces as `CCDA_NOT_WELL_FORMED_XML`, and so does an element holding two attributes with one
 * namespace and local name under two prefixes, which `@xmldom/xmldom` would build with one of them
 * dropped. Everything here is pure and synchronous.
 *
 * It also owns the **foreign-namespace sweep** that raises
 * `CCDA_UNKNOWN_NAMESPACE_PREFIX`, which is a placement decision rather than an
 * accident. The model layer's child lookups (`../model/dom.ts`) are scoped to
 * `urn:hl7-org:v3`, so an element outside the recognized set is invisible to
 * every stage above this one: there is no navigation step that could notice it.
 * The depth / node-count walk here is the package's only exhaustive traversal,
 * so the sweep rides on it and costs no second pass.
 */

import type { Document, Element } from "@xmldom/xmldom";

import { positionOf } from "../model/dom.js";
import { CcdaParseError, CCDA_FATAL_CODES, FATAL_MESSAGES } from "./errors.js";
import { isRecognizedNamespace } from "./namespaces.js";
import { hasMarkupExcluded, isMarkupExcluded, isXmlChar } from "./xml-chars.js";
import type { CcdaParseLimits } from "./types.js";
import { encodingBomStripped, unknownNamespacePrefix, type CcdaWarning } from "./warnings.js";
import { domOfTree } from "./tree-dom.js";
import { readDocument, type TreeDocument, type TreeShape } from "./xml-tree.js";
import { xmldom } from "./xmldom.js";

/** Fully-resolved safety caps, every field present (defaults merged in), as `resolveLimits` returns them. */
export interface ResolvedLimits {
  readonly maxInputBytes: number;
  readonly maxDepth: number;
  readonly maxNodeCount: number;
  readonly maxEntityExpansions: number;
}

/**
 * Library-default safety caps applied before DOM construction. Tuned to admit
 * real C-CDA documents (which can embed sizeable base64 images) while still
 * bounding hostile input. A caller may tighten any of them through
 * `ParseCcdaOptions.limits` and can never raise one.
 *
 * @example
 * ```ts
 * import { DEFAULT_LIMITS } from "@cosyte/ccda";
 * console.log(DEFAULT_LIMITS.maxInputBytes); // 30000000
 * ```
 */
export const DEFAULT_LIMITS: ResolvedLimits = Object.freeze({
  maxInputBytes: 30_000_000,
  maxDepth: 1000,
  maxNodeCount: 1_000_000,
  maxEntityExpansions: 1000,
});

/** Element node type per the DOM spec (`Node.ELEMENT_NODE`). @internal */
const ELEMENT_NODE = 1 as const;

/** A UTF-8 byte order mark, as the first UTF-16 code unit of a decoded text. @internal */
const BYTE_ORDER_MARK = 0xfeff;

/** The five XML predefined entities, always legal, never counted toward the expansion cap. @internal */
const PREDEFINED_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

/**
 * The one scan of the input text before the DOM is built. Each match is one of these, told
 * apart by its first character:
 *
 * - `<`: a declared DTD or entity (`<!DOCTYPE`, `<!ENTITY`), the XXE / external-entity attack
 *   surface;
 * - `&`: an entity reference `&name;` (predefined ones are told apart after the match), or, when
 *   `#` follows the `&`, a character reference `&#...;`, whose code point is checked;
 * - a carriage return: the one character XML 1.0's end-of-line handling rewrites (section 2.11);
 * - a character XML 1.0 forbids (`./xml-chars.ts`): a C0 control other than tab, line feed and
 *   carriage return, an unpaired surrogate (the `u` flag reads a pair as one character, so only an
 *   unpaired one matches the surrogate range), U+FFFE or U+FFFF;
 * - anything else: a character outside ASCII that XML 1.0 allows in a document but neither as
 *   white space nor in a name (`hasMarkupExcluded` in `./xml-chars.ts`, read from the XML 1.0
 *   productions), such as U+0080, NEL or a no-break space: kept as it is, but allowed only where
 *   character data is ({@link misplacedCharacter}). With the `i` flag the class also matches the
 *   two Greek letters that fold to MICRO SIGN (U+00B5), U+039C and U+03BC; for a text holding one
 *   of those the walk runs, finds nothing, and the text reads as it did.
 *
 * The DTD alternatives and the entity half of the `&` alternative are the two patterns this module
 * ran as separate passes before (`/<!DOCTYPE|<!ENTITY/iu`, then `/&[a-z_][\w.-]*;/giu` over the
 * whole text), with the same flags, so they match exactly what those matched: no DTD match can
 * overlap an entity reference (one holds no `&`, the other no `<`), and a character reference
 * (`&#`) cannot overlap one either, so the references found are the same ones in the same order.
 * One global scan of a string with few matches is several times cheaper than the two passes. The
 * last alternative, one character class, lets the parse skip the end-of-line rewrite when there is
 * nothing for it to rewrite, finds in the same scan a character no XML parser may accept, which
 * `@xmldom/xmldom` and the compact reader would otherwise read into the document without a word
 * (so does the character reference half of the `&` alternative), and finds the characters the
 * markup walk looks for, so a text without one pays for no walk.
 *
 * The last class holds the class of `hasMarkupExcluded` (`./xml-chars.ts`), and
 * `test/markup-set.test.ts` checks the two against every code point. The pattern is written in a
 * function, not as a module constant, so a test that runs the gate is traced to it; each call
 * returns a new pattern object, so no scan starts where another stopped.
 *
 * @internal
 */
export function gatePattern(): RegExp {
  return /<!DOCTYPE|<!ENTITY|&(?:[a-z_][\w.-]*|#x?[0-9a-f]+);|[\0-\x08\x0B-\x1F\uD800-\uDFFF\uFFFE\uFFFF\u0080-\u00B6\u00B8-\u00BF\u00D7\u00F7\u037E\u2000-\u200B\u200E-\u203E\u2041-\u206F\u2190-\u2BFF\u2FF0-\u3000\uE000-\uF8FF\uFDD0-\uFDEF\u{F0000}-\u{10FFFF}]/giu;
}

/** `<`, the first character of a {@link gatePattern} match on a DTD or entity declaration. @internal */
const LESS_THAN = 0x3c;

/** `&`, the first character of a {@link gatePattern} match on an entity reference. @internal */
const AMPERSAND = 0x26;

/** `#`, the second character of a {@link gatePattern} match on a character reference. @internal */
const HASH = 0x23;

/** `x`, the third character of a {@link gatePattern} match on a hexadecimal character reference. @internal */
const LOWER_X = 0x78;

/** `X`: `&#X...;` is not a character reference in XML, so the gate leaves it to the parser. @internal */
const UPPER_X = 0x58;

/** A carriage return, the one character end-of-line handling rewrites. @internal */
const CARRIAGE_RETURN = 0x0d;

/** The first code point outside ASCII. @internal */
const FIRST_NON_ASCII = 0x80;

/**
 * Merge caller-supplied limit overrides over {@link DEFAULT_LIMITS}. A limit only
 * tightens: each resolved cap is the smaller of the override and the default, so
 * a value above the default resolves to the default, and so does a value that is
 * not a number at all (`NaN`), which would otherwise compare false against every
 * size and lift the cap. Honors `exactOptionalPropertyTypes`: an omitted override
 * key falls back to the default rather than producing `undefined`.
 *
 * @example
 * ```ts
 * import { resolveLimits } from "@cosyte/ccda";
 * console.log(resolveLimits({ maxDepth: 200 }).maxDepth); // 200
 * console.log(resolveLimits({ maxDepth: 5000 }).maxDepth); // 1000, the default
 * ```
 */
export function resolveLimits(overrides?: CcdaParseLimits): ResolvedLimits {
  return {
    maxInputBytes: tighten(overrides?.maxInputBytes, DEFAULT_LIMITS.maxInputBytes),
    maxDepth: tighten(overrides?.maxDepth, DEFAULT_LIMITS.maxDepth),
    maxNodeCount: tighten(overrides?.maxNodeCount, DEFAULT_LIMITS.maxNodeCount),
    maxEntityExpansions: tighten(
      overrides?.maxEntityExpansions,
      DEFAULT_LIMITS.maxEntityExpansions,
    ),
  };
}

/**
 * One resolved cap: the override when it is below the default, else the default. An option to
 * raise a cap would turn a hardened parser into an exploitable one on somebody else's deployment.
 *
 * @internal
 */
function tighten(override: number | undefined, cap: number): number {
  if (override === undefined || Number.isNaN(override)) return cap;
  return Math.min(override, cap);
}

/**
 * Strip a leading UTF-8 BOM and run the pre-parse safety gauntlet (size,
 * DTD/DOCTYPE, entity-reference cap), then build a DOM with a hardened
 * `@xmldom/xmldom` `DOMParser`, then enforce the depth / node-count caps on
 * the constructed tree. Returns the root `Document`. Emits
 * `CCDA_ENCODING_BOM_STRIPPED` via `emit` when a BOM was removed.
 *
 * Throws a {@link CcdaParseError} carrying a PHI-free {@link CcdaPosition} for
 * any safety violation or malformed XML, never returns a partially-built
 * document.
 *
 * `CCDA_UNKNOWN_NAMESPACE_PREFIX` goes to `reportForeignNamespace` rather than to
 * `emit`, and that separation is load-bearing rather than tidy. This function
 * runs before `parseCcda`'s root gate and before any clinical parsing, and in
 * strict mode the emitter escalates the **first** warning it is handed. Routing
 * a whole-document observation through `emit` here would therefore let it
 * preempt `CCDA_NOT_A_CLINICAL_DOCUMENT` on a document that is not a C-CDA at all,
 * and preempt a safety-critical per-element code such as `CCDA_MISSING_CODE_SYSTEM`
 * on one that is. `parseCcda` passes a collector and replays it **after** the
 * model is built, so those keep their precedence. The parameter defaults to
 * `emit` for a caller using this function on its own, where there is no later
 * stage to defer to.
 *
 * @example
 * ```ts
 * import { parseSecureXml, resolveLimits } from "@cosyte/ccda";
 * const doc = parseSecureXml("<ClinicalDocument/>", resolveLimits(), () => {});
 * console.log(doc.documentElement?.localName); // "ClinicalDocument"
 * ```
 */
export function parseSecureXml(
  raw: string,
  limits: ResolvedLimits,
  emit: (warning: CcdaWarning) => void,
  reportForeignNamespace: (warning: CcdaWarning) => void = emit,
): Document {
  const accepted = acceptSource(raw, limits, emit);
  const doc = buildDom(accepted.source, accepted.lineBreaksToNormalize);
  enforceStructureLimits(doc.documentElement, limits, reportForeignNamespace);
  return doc;
}

/**
 * {@link parseSecureXml} for `editCcda`, which edits the document it returns: the same gate,
 * limits, fatals and document, with the document built from the compact reader's tree
 * (`./tree-dom.ts`) when the reader reads the text, rather than by `@xmldom/xmldom`'s parser.
 * Foreign namespaces go to `emit`, and only when no limit is exceeded (see
 * {@link enforceShapeLimits}).
 *
 * @internal
 */
export function parseSecureDom(
  raw: string,
  limits: ResolvedLimits,
  emit: (warning: CcdaWarning) => void,
): Document {
  const read = parseSecureEditable(raw, limits, emit);
  return read.dom === undefined ? domOfTree(read.tree) : read.dom;
}

/**
 * What {@link parseSecureEditable} read: the compact tree and the text it was read from, when that
 * text is already written as the writer writes it, else the `@xmldom/xmldom` document
 * {@link parseSecureDom} returns.
 *
 * @internal
 */
export type SecureEditable =
  | { readonly dom: undefined; readonly tree: TreeDocument; readonly text: string }
  | { readonly dom: Document; readonly tree: undefined; readonly text: undefined };

/**
 * {@link parseSecureDom}, for an edit that can be made on the text: the same gate, limits, fatals
 * and warnings, and for a text the compact reader finds already written in the writer's form
 * (`TreeDocument.writtenEnd`), its tree and the text (line endings normalized) instead of a DOM.
 *
 * @internal
 */
export function parseSecureEditable(
  raw: string,
  limits: ResolvedLimits,
  emit: (warning: CcdaWarning) => void,
): SecureEditable {
  const { source, lineBreaksToNormalize } = acceptSource(raw, limits, emit);
  const text = lineBreaksToNormalize ? normalizeLineEndings(source) : source;
  const tree = readDocument(text);
  if (tree === undefined) {
    const doc = buildDom(source, lineBreaksToNormalize);
    enforceStructureLimits(doc.documentElement, limits, emit);
    return { dom: doc, tree: undefined, text: undefined };
  }
  enforceShapeLimits(tree.shape, limits, emit);
  if (tree.writtenEnd === -1) return { dom: domOfTree(tree), tree: undefined, text: undefined };
  return { dom: undefined, tree, text };
}

/**
 * The text a tree was built from, and what the gate found in it: what {@link parseSecureSource}
 * returns beside the tree, so a caller can build the same tree again later instead of keeping it.
 *
 * @internal
 */
export interface SecureSource {
  /**
   * The root element, checked against every limit: an element of the compact tree
   * `./xml-tree.ts` reads, or of an `@xmldom/xmldom` document for a text that reader hands back.
   * The model reads the two alike.
   */
  readonly root: Element | null;
  /** The `@xmldom/xmldom` document the root belongs to, when it was built with `@xmldom/xmldom`. */
  readonly dom: Document | undefined;
  /** The text it was built from: the input with a leading byte order mark removed. */
  readonly source: string;
  /** Whether the text holds a character XML's end-of-line handling rewrites. */
  readonly lineBreaksToNormalize: boolean;
  /**
   * Where the written document ends in the text the compact reader read, when that text is already
   * written as the writer writes it (`TreeDocument.writtenEnd`); else -1, as for a text read with
   * `@xmldom/xmldom`.
   */
  readonly writtenEnd: number;
}

/**
 * {@link parseSecureXml} for `parseCcda`: the same gate, limits and namespace sweep, around the
 * compact tree of `./xml-tree.ts` rather than an `@xmldom/xmldom` document wherever that reader
 * vouches for the text (`@xmldom/xmldom` reads the rest, as it always did). Returns the cleaned
 * text and what its gate scan found beside the root, so `parseCcda` can keep the text and write the
 * document's XML when a caller asks for it, from a tree {@link rebuildDom} builds then, rather than
 * keeping a tree for the document's life.
 *
 * @internal
 */
export function parseSecureSource(
  raw: string,
  limits: ResolvedLimits,
  emit: (warning: CcdaWarning) => void,
  reportForeignNamespace: (warning: CcdaWarning) => void,
): SecureSource {
  const accepted = acceptSource(raw, limits, emit);
  const { source, lineBreaksToNormalize } = accepted;
  const tree = readDocument(lineBreaksToNormalize ? normalizeLineEndings(source) : source);
  if (tree !== undefined) {
    enforceShapeLimits(tree.shape, limits, reportForeignNamespace);
    // The model reads the members the two trees share; it is typed against the larger one.
    return {
      root: tree.root as unknown as Element,
      dom: undefined,
      source,
      lineBreaksToNormalize,
      writtenEnd: tree.writtenEnd,
    };
  }
  const dom = buildDom(source, lineBreaksToNormalize);
  enforceStructureLimits(dom.documentElement, limits, reportForeignNamespace);
  return { root: dom.documentElement, dom, source, lineBreaksToNormalize, writtenEnd: -1 };
}

/**
 * XML 1.0's end-of-line handling (section 2.11): a carriage return followed by a line feed, and a
 * carriage return on its own, each become one line feed. Nothing else is rewritten. NEL (U+0085),
 * LINE SEPARATOR (U+2028) and PARAGRAPH SEPARATOR (U+2029) are line breaks only in XML 1.1; in an
 * XML 1.0 document they are characters of the text and are kept as they were written.
 * `@xmldom/xmldom`'s own `normalizeLineEndings` rewrites them too, as XML 1.1 does, so it is never
 * used: {@link buildDom} hands this function to its parser instead.
 *
 * @internal
 */
export function normalizeLineEndings(source: string): string {
  // A carriage return and the line feed after it, if there is one: one line break. The pattern is
  // written here, not as a module constant, so a test that calls this function is traced to it.
  return source.replace(/\r\n?/g, "\n");
}

/**
 * Strip a leading byte order mark (emitting `CCDA_ENCODING_BOM_STRIPPED`), refuse an input over the
 * size cap, and run the gate scan. Returns the text a tree is built from and what the scan found.
 * `editCcda` runs it alone on a text it already knows is written and within the other limits.
 *
 * @internal
 */
export function acceptSource(
  raw: string,
  limits: ResolvedLimits,
  emit: (warning: CcdaWarning) => void,
): Pick<SecureSource, "source" | "lineBreaksToNormalize"> {
  let source = raw;
  if (source.charCodeAt(0) === BYTE_ORDER_MARK) {
    source = source.slice(1);
    emit(encodingBomStripped({}));
  }

  const byteLength = Buffer.byteLength(source, "utf8");
  if (byteLength > limits.maxInputBytes) {
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_INPUT_SIZE_LIMIT_EXCEEDED,
      FATAL_MESSAGES.CCDA_INPUT_SIZE_LIMIT_EXCEEDED,
      {},
    );
  }

  const lineBreaksToNormalize = gateScan(source, limits);
  return { source, lineBreaksToNormalize };
}

/**
 * Build the DOM of a text {@link parseSecureSource} accepted, again, for writing it out. The same
 * parser reads the same text to the same tree, so the limits, the gate and the namespace sweep
 * that passed on it the first time are not repeated. Its elements carry no line or column: this
 * tree is serialized, never read for a position.
 *
 * @internal
 */
export function rebuildDom(
  accepted: Pick<SecureSource, "source" | "lineBreaksToNormalize">,
): Document {
  // Without the locator: a line and column are read only by a warning or an error, and the parse
  // that raised those has run. xmldom's tracking of them is most of what a parse of a long text
  // node costs, and nothing else in the tree depends on it.
  return buildDom(accepted.source, accepted.lineBreaksToNormalize, false);
}

/**
 * The gate, in one scan of the text ({@link gatePattern}): throw `CCDA_XXE_OR_DTD_PRESENT` for a declared
 * DTD or entity anywhere, else `CCDA_ENTITY_EXPANSION_LIMIT` when the custom entity references exceed
 * the cap, else `CCDA_NOT_WELL_FORMED_XML` when the text holds a character XML 1.0 forbids, written
 * raw or as a character reference; return whether the text holds a carriage return, the one
 * character the end-of-line handling rewrites.
 *
 * Such a character is refused rather than read with a warning: XML 1.0 makes it a well-formedness
 * error (section 2.2, and the Legal Character constraint of section 4.1), so the text is not XML,
 * every conforming parser rejects it, and a document read from it would carry the character into
 * any XML written back out. The fatal names no character and no place, like every other
 * `CCDA_NOT_WELL_FORMED_XML`. A forbidden character written raw is refused wherever it sits, comments,
 * CDATA sections and processing instructions included, since none of them may hold one. A
 * character reference is refused only where XML expands it, in text content and attribute values:
 * inside a comment, a CDATA section or a processing instruction `&#1;` is plain text, not a
 * reference (XML 1.0 productions [15], [16] and [20], and section 4.4), and the document is
 * well-formed ({@link anyExpanded}). A character outside ASCII that XML 1.0 allows in a document
 * but neither as white space nor in a name is refused with the same fatal only where XML 1.0 allows
 * no character data ({@link misplacedCharacter}).
 *
 * A declared DTD outranks the entity cap wherever it sits, as it did when the two were separate
 * passes with the DTD check first: a count over the cap does not throw until the scan has
 * finished without finding one. Predefined (`&amp;` and the rest) and numeric (`&#...;`)
 * references are never counted. With DTDs rejected these references could only be undefined
 * anyway; the cap is billion-laughs defense-in-depth.
 *
 * @internal
 */
function gateScan(source: string, limits: ResolvedLimits): boolean {
  let count = 0;
  let over = false;
  let lineBreaks = false;
  let markupExcluded = false;
  let forbidden = false;
  // Where each character reference naming a forbidden code point starts, in text order: one in a
  // comment, a CDATA section or a processing instruction is not a reference, so whether it makes the
  // text ill-formed is decided after the scan, and only when there is one.
  let forbiddenReferences: number[] | undefined;
  const gate = gatePattern();
  for (let match = gate.exec(source); match !== null; match = gate.exec(source)) {
    const token = match[0];
    const first = token.charCodeAt(0);
    if (first === LESS_THAN) {
      throw new CcdaParseError(
        CCDA_FATAL_CODES.CCDA_XXE_OR_DTD_PRESENT,
        FATAL_MESSAGES.CCDA_XXE_OR_DTD_PRESENT,
        {},
      );
    }
    if (first !== AMPERSAND) {
      if (first === CARRIAGE_RETURN) {
        lineBreaks = true;
      } else if (isXmlChar(token.codePointAt(0) as number)) {
        // A character XML 1.0 allows: one the markup walk looks for (or a letter that folds to one).
        markupExcluded = true;
      } else {
        forbidden = true;
      }
    } else if (token.charCodeAt(1) === HASH) {
      if (!forbidden && namesForbiddenCharacter(token)) {
        (forbiddenReferences ??= []).push(match.index);
      }
    } else if (!over && !PREDEFINED_ENTITIES.has(token.slice(1, -1).toLowerCase())) {
      // Compared at each custom reference, as the separate pass did, so a cap a caller set below
      // zero is exceeded by the first custom reference and never by a text with none.
      count += 1;
      over = count > limits.maxEntityExpansions;
    }
  }
  if (over) {
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_ENTITY_EXPANSION_LIMIT,
      FATAL_MESSAGES.CCDA_ENTITY_EXPANSION_LIMIT,
      {},
    );
  }
  if (
    forbidden ||
    (forbiddenReferences !== undefined && anyExpanded(source, forbiddenReferences)) ||
    (markupExcluded && misplacedCharacter(source))
  ) {
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_NOT_WELL_FORMED_XML,
      FATAL_MESSAGES.CCDA_NOT_WELL_FORMED_XML,
      {},
    );
  }
  return lineBreaks;
}

/**
 * Where the first XML 1.0 white space (production [3]: space, tab, line feed, carriage return)
 * sits in a string, or -1. The pattern is written in the function, not as a module constant, so a
 * test that calls it is traced to it.
 *
 * @internal
 */
function firstXmlSpace(text: string): number {
  return text.search(/[ \t\n\r]/u);
}

/**
 * Whether a character outside ASCII that XML 1.0 allows in a document but neither as white space
 * nor in a name (`hasMarkupExcluded` in `./xml-chars.ts`) sits where XML 1.0 allows only
 * those: in a tag outside its attribute values, in an end tag, in a processing instruction's target
 * or an XML declaration, or outside the root element. Run only when the gate found such a
 * character, so a text without one pays nothing.
 *
 * Such a character between the parts of a tag makes the text not well-formed, and libxml2 refuses
 * it. `@xmldom/xmldom` reads U+0080 there as white space, and reads a tag holding any other of them
 * (a no-break space, NEL, LINE SEPARATOR) as text, `<` and all, without a word: an element and its
 * attributes would gain a wrong split or become narrative text. It is refused here, with the same
 * fatal as any other text that is not XML. Character data, attribute values, comments, CDATA
 * sections and the data of a processing instruction may hold them, and keep them.
 *
 * One walk from the start of the text, `<` by `<`, never revisiting a character, as
 * {@link anyExpanded} walks. A tag is read to the `>` that closes it outside quotes, and counted
 * open (a start tag), closed (an end tag) or neither (an empty element), so text outside the root
 * is known. A construct that never closes ends the walk with a refusal: such a text is not
 * well-formed either way. Any other `<!` construct is read as a tag; the gate has refused a
 * declared DTD already, and none other is well-formed.
 *
 * In a tag each character outside ASCII is looked up by its code point, so a character above
 * U+FFFF is found at its first code unit; its second, a lone surrogate on its own, is never found.
 *
 * @internal
 */
export function misplacedCharacter(source: string): boolean {
  let depth = 0;
  let at = 0;
  for (;;) {
    const lt = source.indexOf("<", at);
    const textEnd = lt === -1 ? source.length : lt;
    if (depth === 0 && hasMarkupExcluded(source.slice(at, textEnd))) return true;
    if (lt === -1) return false;
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end === -1) return true;
      // The target runs to the first white space; an XML declaration holds no character data.
      const instruction = source.slice(lt + 2, end);
      const space = firstXmlSpace(instruction);
      const target = space === -1 ? instruction : instruction.slice(0, space);
      if (hasMarkupExcluded(target === "xml" ? instruction : target)) return true;
      at = end + 2;
      continue;
    }
    const skipped = UNEXPANDED.find(({ open }) => source.startsWith(open, lt));
    if (skipped !== undefined) {
      const end = source.indexOf(skipped.close, lt + skipped.open.length);
      if (end === -1) return true;
      at = end + skipped.close.length;
      continue;
    }
    // A start tag, an end tag or another `<!` construct: read to its `>` outside quotes.
    let quote = 0;
    let end = lt + 1;
    for (; end < source.length; end++) {
      const code = source.charCodeAt(end);
      if (code >= FIRST_NON_ASCII) {
        if (quote === 0 && isMarkupExcluded(source.codePointAt(end) as number)) return true;
      } else if (quote !== 0) {
        if (code === quote) quote = 0;
      } else if (code === 0x22 || code === 0x27) {
        quote = code;
      } else if (code === 0x3e) {
        break;
      }
    }
    if (end === source.length) return true;
    if (source.charCodeAt(lt + 1) === 0x2f) depth -= 1;
    else if (source.charCodeAt(end - 1) !== 0x2f) depth += 1;
    at = end + 1;
  }
}

/**
 * Whether a character reference `&#...;` or `&#x...;` (as {@link gatePattern} matched it) names a code
 * point XML 1.0 forbids. `&#X...;` (an upper-case X) and decimal digits mixed with letters are
 * not character references at all; the gate leaves those to the parser, as before.
 *
 * @internal
 */
function namesForbiddenCharacter(token: string): boolean {
  const third = token.charCodeAt(2);
  if (third === UPPER_X) return false;
  const hex = third === LOWER_X;
  const digits = token.slice(hex ? 3 : 2, -1);
  if (!hex && !/^[0-9]+$/u.test(digits)) return false;
  // Nine or more digits name a number past 0x10FFFF unless they start with zeros, so leading
  // zeros are dropped first and a longer run is past the last code point without being summed.
  const significant = digits.replace(/^0+/u, "");
  if (significant.length > 8) return true;
  return !isXmlChar(significant === "" ? 0 : Number.parseInt(significant, hex ? 16 : 10));
}

/**
 * A comment, a CDATA section and a processing instruction, each by how it opens and closes: the
 * three places XML does not expand a character reference. @internal
 */
const UNEXPANDED: readonly { readonly open: string; readonly close: string }[] = [
  { open: "<!--", close: "-->" },
  { open: "<![CDATA[", close: "]]>" },
  { open: "<?", close: "?>" },
];

/**
 * Whether any of these offsets (each the start of a character reference, in ascending order) lies
 * outside every comment, CDATA section and processing instruction, where XML expands it. Run only
 * when the gate found a reference to a forbidden code point, so a text without one pays nothing.
 *
 * One walk from the start of the text, `<` by `<`, never revisiting a character: a construct opened
 * at a `<` is skipped whole to its close, so a `<!--` inside a CDATA section or a `]]>` inside a
 * comment is read as the text it is. An attribute value cannot hold a `<`, so no construct starts
 * inside one. A construct that never closes ends the walk with a refusal: such a text is not
 * well-formed either way, and stopping there keeps a text of many unclosed openers linear (a lazy
 * regular expression over the same three spans retries from each opener, quadratic in them).
 *
 * @internal
 */
function anyExpanded(source: string, offsets: readonly number[]): boolean {
  let at = 0;
  for (const offset of offsets) {
    // Past `at`, nothing is read yet; an offset before it sits inside the construct last skipped.
    while (at <= offset) {
      const lt = source.indexOf("<", at);
      if (lt === -1 || lt > offset) return true;
      const construct = UNEXPANDED.find(({ open }) => source.startsWith(open, lt));
      if (construct === undefined) {
        at = lt + 1;
        continue;
      }
      const close = source.indexOf(construct.close, lt + construct.open.length);
      if (close === -1) return true;
      at = close + construct.close.length;
    }
  }
  return false;
}

/** The end-of-line handling for a text with no line break to rewrite: the text itself. @internal */
function keepLineEndings(source: string): string {
  return source;
}

/**
 * Construct the DOM with a hardened parser. The `onError` handler tolerates
 * `warning`/`error` levels (Postel's Law, the lenient parser recovers what it
 * can) but converts any `fatalError` into a PHI-safe `CCDA_NOT_WELL_FORMED_XML`
 * fatal. `@xmldom/xmldom` also throws directly for some malformed inputs; those
 * are caught and normalized to the same fatal. A null document element is left
 * for the caller's root gate to reject. An element `@xmldom/xmldom` built with fewer attributes than
 * its start tag carried, two of them sharing a namespace and a local name, is refused after the
 * build with the same fatal, and so is a name holding a character XML 1.0 allows in none
 * ({@link checkingDomBuilder}).
 *
 * @internal
 */
function buildDom(source: string, lineBreaksToNormalize: boolean, locate = true): Document {
  const { DOMParser } = xmldom();
  const parser = new DOMParser({
    domHandler: checkingDomBuilder(DOMParser),
    locator: locate,
    // XML 1.0's end-of-line handling, which xmldom applies to the whole text before it parses. Its
    // own default is XML 1.1's, which also rewrites NEL, LINE SEPARATOR and PARAGRAPH SEPARATOR,
    // so ours replaces it. On a text with no carriage return the replacement is the identity, so
    // the text is passed through as it is instead of being scanned again.
    normalizeLineEndings: lineBreaksToNormalize ? normalizeLineEndings : keepLineEndings,
    onError: (level: "warning" | "error" | "fatalError"): void => {
      if (level === "fatalError") {
        throw new CcdaParseError(
          CCDA_FATAL_CODES.CCDA_NOT_WELL_FORMED_XML,
          FATAL_MESSAGES.CCDA_NOT_WELL_FORMED_XML,
          {},
        );
      }
    },
  });

  let doc: Document;
  try {
    doc = parser.parseFromString(source, "application/xml");
  } catch (err) {
    /* v8 ignore next -- @xmldom/xmldom wraps an error thrown from onError in its own ParseError, so no CcdaParseError reaches this catch; kept so one would pass through unchanged */
    if (err instanceof CcdaParseError) throw err;
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_NOT_WELL_FORMED_XML,
      FATAL_MESSAGES.CCDA_NOT_WELL_FORMED_XML,
      {},
    );
  }
  if (ILL_FORMED.has(doc)) {
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_NOT_WELL_FORMED_XML,
      FATAL_MESSAGES.CCDA_NOT_WELL_FORMED_XML,
      {},
    );
  }
  return doc;
}

/**
 * The attributes of one start tag, as `@xmldom/xmldom`'s SAX reader hands them to its DOM builder:
 * every attribute written, namespace declarations included. @internal
 */
interface SaxAttributes {
  readonly length: number;
  getQName(index: number): string;
}

/** The part of `@xmldom/xmldom`'s DOM builder ({@link checkingDomBuilder}) this module touches. @internal */
interface DomBuilder {
  readonly doc: Document;
  readonly currentElement: Element;
  startElement(
    namespaceURI: string | null,
    localName: string,
    qName: string,
    attrs: SaxAttributes,
  ): void;
  processingInstruction(target: string, data: string): void;
}

/** A DOM builder class, as `DOMParser`'s `domHandler` option takes it. @internal */
type DomBuilderClass = new (options: object) => DomBuilder;

/**
 * Every document {@link buildDom} built in which an element came out with fewer attributes than
 * its start tag carried, or a name holds a character XML 1.0 allows in none. Weak, so a document
 * refused or dropped is not kept. @internal
 */
const ILL_FORMED = new WeakSet<Document>();

/** {@link checkingDomBuilder}'s class, made the first time a DOM is built. @internal */
let checkingBuilder: DomBuilderClass | undefined;

/**
 * `@xmldom/xmldom`'s own DOM builder, with two checks added. An element left holding fewer
 * attributes than its start tag carried, or a name holding a character XML 1.0 allows in none,
 * marks its document in {@link ILL_FORMED}, which {@link buildDom} refuses after the build.
 *
 * Namespaces in XML 1.0 (section 6.3) makes an element not well formed when two of its attributes
 * have the same local name and prefixes bound to the same namespace (`p:a` and `q:a`, with `p` and
 * `q` bound to one URI, whether declared on the element or above it). `@xmldom/xmldom` refuses two
 * attributes with the same written name, but not these: it adds each attribute by namespace and
 * local name, so the later one replaces the earlier and the element is built with one of them,
 * without a word. A walk of the finished tree cannot see the one dropped, so the count is compared
 * where the element is built, and that comparison is the whole check: with a written name repeated
 * already fatal, a shorter element means exactly such a pair. It is one comparison per element,
 * so the parse stays linear in the text and inside the limits it already enforces.
 *
 * XML 1.0 ends the characters a name may hold at U+EFFFF (productions [4] and [4a]);
 * `@xmldom/xmldom` lets a name run to U+10FFFF. {@link misplacedCharacter} refuses such a character
 * from the text alone, but it pairs quotes tag by tag, and a malformed tag with an odd number of
 * them, which `@xmldom/xmldom` recovers from as text, leaves it taking markup for attribute values
 * from there on. A name it missed that way was read and written out, and the XML written, where
 * the malformed tag is escaped text and the quotes pair again, was refused by the next parse. So
 * the names the parser read are checked where the tree is built, whatever the walk made of the
 * text: elements, attributes and processing instruction targets.
 *
 * The base class is the one `DOMParser` uses when no `domHandler` is given, read from a parser
 * rather than imported, as `@xmldom/xmldom` does not export it from its entry point.
 * `test/security.test.ts` runs every case this check exists for, so a version of `@xmldom/xmldom`
 * that builds or names the class differently fails there.
 *
 * @internal
 */
function checkingDomBuilder(DOMParser: ReturnType<typeof xmldom>["DOMParser"]): DomBuilderClass {
  checkingBuilder ??= extendDomBuilder(
    (new DOMParser() as unknown as { readonly domHandler: DomBuilderClass }).domHandler,
  );
  return checkingBuilder;
}

/**
 * The class {@link checkingDomBuilder} describes, made from `@xmldom/xmldom`'s own. That function
 * calls it once and keeps the class, so it is exported for a test to call it itself.
 *
 * @internal
 */
export function extendDomBuilder(Base: DomBuilderClass): DomBuilderClass {
  return class extends Base {
    override startElement(
      namespaceURI: string | null,
      localName: string,
      qName: string,
      attrs: SaxAttributes,
    ): void {
      super.startElement(namespaceURI, localName, qName, attrs);
      let refused =
        this.currentElement.attributes.length !== attrs.length || hasMarkupExcluded(qName);
      for (let i = 0; i < attrs.length; i++) refused ||= hasMarkupExcluded(attrs.getQName(i));
      if (refused) ILL_FORMED.add(this.doc);
    }

    override processingInstruction(target: string, data: string): void {
      super.processingInstruction(target, data);
      if (hasMarkupExcluded(target)) ILL_FORMED.add(this.doc);
    }
  };
}

/**
 * {@link enforceStructureLimits} for the compact tree, from the shape its reader counted rather than
 * a walk: the same fatal, at the same element, and the same namespace warnings in the same order,
 * with one difference no caller sees: the warnings are reported only when no limit is exceeded
 * (the one caller drops what was reported when a fatal is thrown).
 *
 * The walk visits elements level by level, each level in document order, and at each element
 * checks the depth, then the count. So the first element deeper than `maxDepth` is the first, in
 * document order, of the first level past it, at place 1 + the elements above that level; the
 * first past `maxNodeCount` is at the first place greater than it; whichever comes first throws,
 * the depth when both fall on one element. A limit that is not a number never throws, as no
 * comparison with it holds. A namespace is reported at its first element in that order: its
 * shallowest, the first in document order among those; the namespaces in the order of those
 * elements.
 *
 * @internal
 */
function enforceShapeLimits(
  shape: TreeShape,
  limits: ResolvedLimits,
  reportForeignNamespace: (warning: CcdaWarning) => void,
): void {
  const { perDepth, firstAtDepth } = shape;
  let total = 0;
  let tooDeepAt = Number.POSITIVE_INFINITY;
  let tooDeep: Element | undefined;
  for (let level = 0; level < perDepth.length; level++) {
    if (tooDeep === undefined && level + 1 > limits.maxDepth) {
      tooDeepAt = total + 1;
      tooDeep = firstAtDepth[level] as unknown as Element;
    }
    total += perDepth[level] as number;
  }
  const max = limits.maxNodeCount;
  const overCountAt =
    total > max ? (Number.isFinite(max) ? Math.max(1, Math.floor(max) + 1) : 1) : Infinity;
  if (tooDeep !== undefined && tooDeepAt <= overCountAt) {
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED,
      FATAL_MESSAGES.CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED,
      positionOf(tooDeep),
    );
  }
  if (overCountAt !== Infinity) {
    throw new CcdaParseError(
      CCDA_FATAL_CODES.CCDA_NODE_COUNT_LIMIT_EXCEEDED,
      FATAL_MESSAGES.CCDA_NODE_COUNT_LIMIT_EXCEEDED,
      {},
    );
  }
  const { namespaceElements, namespaceDepths, namespaceIndexes } = shape;
  const foreign: number[] = [];
  for (let slot = 0; slot < namespaceElements.length; slot++) {
    const el = namespaceElements[slot] as TreeShape["namespaceElements"][number];
    if (!isRecognizedNamespace(el.namespaceURI)) foreign.push(slot);
  }
  foreign.sort(
    (a, b) =>
      (namespaceDepths[a] as number) - (namespaceDepths[b] as number) ||
      (namespaceIndexes[a] as number) - (namespaceIndexes[b] as number),
  );
  for (const slot of foreign) {
    const el = namespaceElements[slot] as unknown as Element;
    reportForeignNamespace(unknownNamespacePrefix(positionOf(el)));
  }
}

/**
 * Walk the constructed DOM iteratively (no recursion, itself a depth-attack
 * surface) to enforce `maxDepth` and `maxNodeCount`, and to sweep for elements
 * outside the recognized namespace set. Counts element nodes only; throws
 * `CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED` for over-deep nesting and
 * `CCDA_NODE_COUNT_LIMIT_EXCEEDED` for excessive fan-out.
 *
 * **The namespace sweep reports once per distinct foreign namespace**, not once
 * per foreign element: a vendor extension block is one deviation however many
 * nodes it spans. **That bounds the benign case, not a hostile one, and it must
 * not be described as a defence.** A document declaring a distinct namespace on
 * every element still produces one warning per element, bounded only by
 * `maxNodeCount`, exactly as every other per-element warning in this parser is.
 * An element with no namespace at all counts as foreign, matching
 * {@link isRecognizedNamespace}, which treats a `null` URI that way; it is
 * tracked by its own flag rather than by a sentinel key, so no namespace URI a
 * document could carry can collide with it.
 *
 * **The position is the shallowest use of that namespace, and the leftmost
 * among those, NOT the first in document order.** This walk is level-order: it
 * has to be, because it enforces a depth cap, and a depth-first version of it
 * would be the recursion this function exists to avoid. So a namespace used
 * deep inside the body and again on a shallow header sibling is reported at the
 * shallow one. `line` and `column` still locate the element the warning names
 * exactly; they simply do not name the earliest such element.
 *
 * Neither the namespace URI nor the prefix reaches the warning: the message
 * comes whole from the frozen registry and the position carries the bounded
 * element **local name**. The URIs held in `seenNamespaces` are a loop-local
 * dedup key and are never read out.
 *
 * @internal
 */
function enforceStructureLimits(
  root: Element | null,
  limits: ResolvedLimits,
  reportForeignNamespace: (warning: CcdaWarning) => void,
): void {
  /* v8 ignore next -- buildDom has already thrown CCDA_NOT_WELL_FORMED_XML for a source with no root element, and readTree returns none */
  if (root === null) return;

  let nodeCount = 0;
  const seenNamespaces = new Set<string>();
  let seenNoNamespace = false;
  // Every element of a level is at the same depth, so the level carries the depth once rather
  // than a record per element.
  let level: Element[] = [root];
  let depth = 1;

  while (level.length > 0) {
    const next: Element[] = [];
    for (const node of level) {
      nodeCount += 1;
      if (depth > limits.maxDepth) {
        throw new CcdaParseError(
          CCDA_FATAL_CODES.CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED,
          FATAL_MESSAGES.CCDA_ELEMENT_DEPTH_LIMIT_EXCEEDED,
          positionOf(node),
        );
      }
      if (nodeCount > limits.maxNodeCount) {
        throw new CcdaParseError(
          CCDA_FATAL_CODES.CCDA_NODE_COUNT_LIMIT_EXCEEDED,
          FATAL_MESSAGES.CCDA_NODE_COUNT_LIMIT_EXCEEDED,
          {},
        );
      }
      const namespaceUri = node.namespaceURI;
      if (!isRecognizedNamespace(namespaceUri)) {
        if (namespaceUri === null) {
          if (!seenNoNamespace) {
            seenNoNamespace = true;
            reportForeignNamespace(unknownNamespacePrefix(positionOf(node)));
          }
        } else if (!seenNamespaces.has(namespaceUri)) {
          seenNamespaces.add(namespaceUri);
          reportForeignNamespace(unknownNamespacePrefix(positionOf(node)));
        }
      }
      for (let child = node.firstChild; child !== null; child = child.nextSibling) {
        if (child.nodeType === ELEMENT_NODE) next.push(child as Element);
      }
    }
    level = next;
    depth += 1;
  }
}
