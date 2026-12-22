/**
 * Nearly valid documents: a synthetic document from this package's own generator
 * (`documentText`), then one to four small faults of the kinds real senders make. The parser accepts
 * most of them, where it refuses nearly everything `hostileInput` makes, so a property over them
 * exercises what the parser and the writer do with a document rather than how it is refused.
 *
 * A fault is data (its kind, where it lands and which variant it takes), so a failure prints the
 * faults that made it and shrinks to fewer of them. Every string a fault writes is invented: names
 * start with `Z`, and the codes and identifiers name nothing.
 *
 * **Left out on purpose: text after the root element.** The parser drops stray text there (a lone
 * `<` included) without a warning, and a stray `<` is written back as `&lt;`, which the next parse
 * drops, so such a document is not a fixed point. That is known and waits for a decision of its own.
 * So no fault here writes anything after the root's end tag but comments, processing instructions
 * and white space, and none touches that end tag. `hostileInput` still reaches the case.
 */

import fc from "fast-check";

import { documentText } from "../../src/arbitraries/index.js";

/** An element's place in the text. */
interface Span {
  readonly name: string;
  readonly start: number;
  /** Where its start tag ends. */
  readonly openEnd: number;
  /** Where its end tag starts; `openEnd` for an empty-element tag. */
  readonly closeStart: number;
  readonly end: number;
}

/** An attribute's place in the text: from its name to its closing quote. */
interface AttributeSpan {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

/** One change: the text, a number that picks the site and a number that picks the variant. */
type Change = (xml: string, at: number, pick: number) => string;

/** The item `n` picks, or `undefined` from an empty list. */
function choose<T>(items: readonly T[], n: number): T | undefined {
  return items[n % items.length];
}

/** The text with what stands between two offsets replaced. */
function splice(xml: string, start: number, end: number, text: string): string {
  return xml.slice(0, start) + text + xml.slice(end);
}

/** Every element, in the order they end. An unmatched end tag, left by an earlier fault, is skipped. */
function elements(xml: string): Span[] {
  const token =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([^\s<>/"'=]+)(?:"[^"]*"|'[^']*'|[^"'<>])*>/gu;
  const open: { name: string; start: number; openEnd: number }[] = [];
  const found: Span[] = [];
  for (const match of xml.matchAll(token)) {
    const name = match[2];
    if (name === undefined) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (match[1] === "/") {
      if (open.at(-1)?.name !== name) continue;
      const element = open.pop();
      if (element !== undefined) found.push({ ...element, closeStart: start, end });
    } else if (match[0].endsWith("/>")) {
      found.push({ name, start, openEnd: end, closeStart: end, end });
    } else {
      open.push({ name, start, openEnd: end });
    }
  }
  return found;
}

/** Every element but the root. */
function inner(xml: string): Span[] {
  return elements(xml).filter((el) => !/(?:^|:)ClinicalDocument$/u.test(el.name));
}

/** The attributes of one start tag. */
function attributes(xml: string, el: Span): AttributeSpan[] {
  const tag = xml.slice(el.start, el.openEnd);
  return [...tag.matchAll(/([^\s<>/"'=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((match) => ({
    name: match[1] as string,
    start: el.start + match.index,
    end: el.start + match.index + match[0].length,
    value: match[2] ?? match[3] ?? "",
  }));
}

/** Change one attribute that `wanted` accepts. */
function onAttribute(
  wanted: (attribute: AttributeSpan, el: Span) => boolean,
  replace: (attribute: AttributeSpan, pick: number) => string,
): Change {
  return (xml, at, pick) => {
    const sites = inner(xml).flatMap((el) => attributes(xml, el).filter((a) => wanted(a, el)));
    const site = choose(sites, at);
    return site === undefined ? xml : splice(xml, site.start, site.end, replace(site, pick));
  };
}

/** Change one element that `wanted` accepts. */
function onElement(
  wanted: (el: Span, xml: string) => boolean,
  replace: (source: string, el: Span, pick: number, xml: string) => string,
): Change {
  return (xml, at, pick) => {
    const el = choose(
      inner(xml).filter((candidate) => wanted(candidate, xml)),
      at,
    );
    if (el === undefined) return xml;
    return splice(xml, el.start, el.end, replace(xml.slice(el.start, el.end), el, pick, xml));
  };
}

/** Insert one of these pieces inside the root, before or after a tag. */
function insertBetween(pieces: readonly string[]): Change {
  return (xml, at, pick) => {
    const places = elements(xml).flatMap((el) =>
      el.closeStart === el.openEnd ? [] : [el.openEnd, el.closeStart],
    );
    const place = choose(places, at);
    return place === undefined ? xml : splice(xml, place, place, choose(pieces, pick) as string);
  };
}

/** Insert one of these pieces into a run of text, between two characters or references. */
function insertInText(pieces: readonly string[]): Change {
  return (xml, at, pick) => {
    const runs = inner(xml).filter(
      (el) => el.closeStart > el.openEnd && !/[<\]]/u.test(xml.slice(el.openEnd, el.closeStart)),
    );
    const run = choose(runs, at);
    if (run === undefined) return xml;
    const units = xml.slice(run.openEnd, run.closeStart).match(/&[^;]*;|[^&]/gu) ?? [];
    const before = units.slice(0, pick % (units.length + 1)).join("").length;
    const place = run.openEnd + before;
    return splice(xml, place, place, choose(pieces, pick) as string);
  };
}

/** The part of a name after its prefix. */
function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1);
}

/** Give every tag in a piece of text whose name has no prefix this one. */
function prefixed(source: string, prefix: string): string {
  return source.replace(/<(\/?)([A-Za-z][\w.-]*)(?=[\s/>])/gu, `<$1${prefix}:$2`);
}

/** Where the root's start tag starts. */
function rootStart(xml: string): number {
  return xml.search(/<(?:[\w.-]+:)?ClinicalDocument\b/u);
}

/** An attribute of an element that carries a date. */
const DATED = /^(?:effectiveTime|time|low|high|center|birthTime)$/u;

/** Attributes that carry a code, a code system or an identifier. */
const CODED = /^(?:code|codeSystem|root|extension|unit|displayName)$/u;

/** Every fault, by name, with how often it is drawn. */
const FAULTS = {
  // What is there, how often and in what order.
  dropSection: [
    2,
    onElement(
      (el) => localName(el.name) === "section",
      () => "",
    ),
  ],
  repeatSection: [
    2,
    onElement(
      (el, xml) =>
        localName(el.name) === "component" && xml.slice(el.openEnd).startsWith("<section"),
      (source) => source + source,
    ),
  ],
  dropElement: [
    3,
    onElement(
      () => true,
      () => "",
    ),
  ],
  repeatElement: [
    3,
    onElement(
      () => true,
      (source) => source + source,
    ),
  ],
  emptyElement: [
    2,
    onElement(
      (el) => el.closeStart > el.openEnd,
      (source, el) =>
        source.slice(0, el.openEnd - el.start) + source.slice(el.closeStart - el.start),
    ),
  ],
  swapSiblings: [
    3,
    (xml, at) => {
      const all = inner(xml);
      const ending = new Map(all.map((el) => [el.end, el]));
      const second = choose(
        all.filter((el) => ending.has(el.start)),
        at,
      );
      const first = second === undefined ? undefined : ending.get(second.start);
      if (first === undefined || second === undefined) return xml;
      return splice(
        xml,
        first.start,
        second.end,
        xml.slice(second.start, second.end) + xml.slice(first.start, first.end),
      );
    },
  ],
  dropAttribute: [
    3,
    onAttribute(
      () => true,
      () => "",
    ),
  ],
  // Refused, always: XML allows an attribute once. Kept, rarely, so the refusal stays covered.
  repeatAttribute: [
    1,
    onAttribute(
      () => true,
      (a, pick) => `${a.name}="${pick % 2 === 0 ? "Z1" : ""}" ${a.name}="Z2"`,
    ),
  ],
  reverseAttributes: [
    2,
    (xml, at) => {
      const tags = inner(xml).map((el) => attributes(xml, el));
      const tag = choose(
        tags.filter((list) => list.length > 1),
        at,
      );
      const first = tag?.[0];
      const last = tag?.at(-1);
      if (tag === undefined || first === undefined || last === undefined) return xml;
      const written = tag.map((a) => xml.slice(a.start, a.end)).reverse();
      return splice(xml, first.start, last.end, written.join(" "));
    },
  ],

  // White space.
  spaceInTag: [
    3,
    onAttribute(
      () => true,
      (a, pick) => {
        const space = choose([" ", "\n", "\t", "\r\n", "  \n  "], pick) as string;
        const quote = a.value.includes('"') ? "'" : '"';
        const value = `${quote}${a.value}${quote}`;
        return choose(
          [
            `${space}${a.name}=${value}`,
            `${a.name}${space}=${space}${value}`,
            `${a.name}=${value}${space}`,
          ],
          Math.floor(pick / 5),
        ) as string;
      },
    ),
  ],
  spaceInEndTag: [
    1,
    onElement(
      (el) => el.closeStart > el.openEnd,
      (source, _el, pick) => `${source.slice(0, -1)}${choose([" ", "\n", "\t"], pick) as string}>`,
    ),
  ],
  spaceBetween: [
    2,
    insertBetween([" ", "\n", "\t\t", "\r\n    ", "\r", "&#32;", "&#13;", "&#xD;&#xA;"]),
  ],
  spaceInText: [
    2,
    insertInText([
      "  ",
      "\n",
      "\r",
      "&#13;",
      "&#9;",
      "\u00a0",
      "\u0085",
      "\u2028",
      "\u200b",
      "\ufeff",
    ]),
  ],
  spaceInValue: [
    3,
    onAttribute(
      (a) => !a.name.startsWith("xmlns"),
      (a, pick) => {
        const space = choose([" ", "\n", "\t", "\r\n", "&#9;", "&#10;", "&#13;", "\u00a0"], pick);
        const quote = a.value.includes('"') ? "'" : '"';
        const value = pick % 3 === 0 ? `${String(space)}${a.value}` : `${a.value}${String(space)}`;
        return `${a.name}=${quote}${value}${quote}`;
      },
    ),
  ],

  // References, comments, CDATA sections and processing instructions.
  referenceInText: [
    3,
    insertInText([
      "&amp;",
      "&amp;amp;",
      "&lt;z&gt;",
      "&quot;",
      "&apos;",
      "&#65;",
      "&#x5A;",
      "&#0000090;",
      "&#x1F9EA;",
      "&#xA0;",
      "&#x85;",
      "]]&gt;",
      ">",
      "\"'",
    ]),
  ],
  referenceInValue: [
    3,
    onAttribute(
      (a) => !a.name.startsWith("xmlns"),
      (a, pick) => {
        const reference = choose(
          [
            "&amp;",
            "&lt;",
            "&gt;",
            ">",
            "&quot;",
            "&apos;",
            "&#x5A;",
            "&#90;",
            "&#x1F9EA;",
            "&amp;#13;",
          ],
          pick,
        );
        const quote = a.value.includes('"') ? "'" : '"';
        return `${a.name}=${quote}${a.value}${String(reference)}${quote}`;
      },
    ),
  ],
  // An ampersand nobody escaped, and entities HTML has and XML does not.
  looseAmpersand: [2, insertInText(["&", " & ", "&nbsp;", "&eacute;", "&amp", "&#X41;"])],
  comment: [
    3,
    insertBetween([
      "<!---->",
      "<!-- synthetic -->",
      '<!--<section code="Z1">-->',
      "<!-- &#1; &amp; ]]> -->",
      "<!--\r\n\t-->",
      "<!--a--><!--b-->",
    ]),
  ],
  commentInText: [2, insertInText(["<!---->", "<!-- z -->", "<!--a--><!--b-->"])],
  cdata: [
    3,
    insertInText([
      "<![CDATA[]]>",
      "<![CDATA[z]]>",
      "<![CDATA[<br/>&amp;]]>",
      "<![CDATA[a]]><![CDATA[b]]>",
      "<![CDATA[]]]]><![CDATA[>]]>",
      "<![CDATA[\r\n]]>",
      "<![CDATA[ ]]>",
    ]),
  ],
  cdataBetween: [1, insertBetween(["<![CDATA[]]>", "<![CDATA[z]]>", "<![CDATA[\n]]>"])],
  instruction: [
    2,
    insertBetween(["<?synthetic?>", "<?synthetic x?>", "<?synthetic  a='<z>' ?>", "<?z\ny?>"]),
  ],

  // Namespaces and prefixes.
  prefixElement: [
    3,
    onElement(
      (el) => !el.name.includes(":"),
      (source, _el, pick) =>
        prefixed(source, "v3").replace(
          /^<v3:[\w.-]+/u,
          `$& xmlns:v3="${pick % 3 === 2 ? "urn:example:synthetic" : "urn:hl7-org:v3"}"`,
        ),
    ),
  ],
  prefixDocument: [
    2,
    (xml) => {
      const at = rootStart(xml);
      if (!xml.startsWith("<ClinicalDocument", at)) return xml;
      const end = xml.lastIndexOf("</ClinicalDocument>") + "</ClinicalDocument>".length;
      const root = prefixed(xml.slice(at, end), "cda").replace(
        /^<cda:ClinicalDocument/u,
        '$& xmlns:cda="urn:hl7-org:v3"',
      );
      return splice(xml, at, end, root);
    },
  ],
  redeclareNamespace: [
    3,
    onElement(
      (el) => !el.name.includes(":"),
      (source, el, pick) => {
        const uri = choose(
          [
            "urn:hl7-org:v3",
            "",
            "urn:example:synthetic",
            "http://www.w3.org/1999/xhtml",
            "urn:hl7-org:sdtc",
          ],
          pick,
        ) as string;
        return `<${el.name} xmlns="${uri}"${source.slice(el.name.length + 1)}`;
      },
    ),
  ],
  // A prefix the document never declares. The parser may refuse it.
  unboundPrefix: [
    1,
    onAttribute(
      (a) => !a.name.includes(":") && a.name !== "xmlns",
      (a) => `zz:${a.name}="Z1"`,
    ),
  ],
  addAttribute: [
    2,
    onElement(
      () => true,
      (source, el, pick) =>
        `<${el.name} ${
          choose(
            [
              'xml:lang="es-US"',
              'xml:space="preserve"',
              'zv:note="Z1" xmlns:zv="urn:example:synthetic-vendor"',
              'xmlns:zunused="urn:example:synthetic-vendor"',
              'ID="Z1"',
              '\u00e9tat="Z1"',
            ],
            pick,
          ) as string
        }${source.slice(el.name.length + 1)}`,
    ),
  ],
  vendorElement: [
    2,
    insertBetween([
      '<sdtc:raceCode xmlns:sdtc="urn:hl7-org:sdtc" code="Z1"/>',
      '<zv:a xmlns:zv="urn:example:synthetic-vendor"><zv:b>z</zv:b></zv:a>',
      '<br xmlns="http://www.w3.org/1999/xhtml"/>',
      '<p xmlns="http://www.w3.org/1999/xhtml"></p>',
      '<h:td xmlns:h="http://www.w3.org/1999/xhtml"/>',
      "<\u00e9tat/>",
      '<z xmlns=""><y/></z>',
    ]),
  ],

  // Names, dates and codes written in unusual but legal ways, or slightly wrong.
  name: [
    3,
    onElement(
      (el) => /^(?:given|family|name|prefix|suffix)$/u.test(localName(el.name)),
      (_source, el, pick) =>
        choose(
          [
            `<${el.name}/>`,
            `<${el.name}></${el.name}>`,
            `<${el.name} nullFlavor="UNK"/>`,
            `<${el.name}>Ze\u0301a</${el.name}>`,
            `<${el.name}>Z\u00e9a</${el.name}>`,
            `<${el.name}>Z&#39;a-b</${el.name}>`,
            `<${el.name}>\n  Zab\n</${el.name}>`,
            `<${el.name}>Z\u4e2d\u{20000}</${el.name}>`,
            `<${el.name}>\u200fZab\u200e</${el.name}>`,
            `<${el.name}>Za<!-- z -->b</${el.name}>`,
            `<${el.name}>Za<![CDATA[&]]>b</${el.name}>`,
            `<${el.name} qualifier="CL SP" use="L">Zab</${el.name}>`,
          ],
          pick,
        ) as string,
    ),
  ],
  date: [
    4,
    onAttribute(
      (a, el) => a.name === "value" && DATED.test(localName(el.name)),
      (_a, pick) => {
        const value = choose(
          [
            "",
            "2024",
            "202402",
            "20230229",
            "20241301",
            "2024-02-29",
            "2024022924",
            "20240229235960",
            "20240229120000.123456789",
            "20240229120000+1400",
            "20240229120000Z",
            "20240229120000 -0500",
            " 20240229 ",
            "&#50;0240229",
            "0000",
            "\uff12\uff10\uff12\uff14",
          ],
          pick,
        );
        return `value="${String(value)}"`;
      },
    ),
  ],
  code: [
    4,
    onAttribute(
      (a) => CODED.test(a.name),
      (a, pick) => {
        const quote = a.value.includes('"') ? "'" : '"';
        const value = choose(
          [
            "",
            ` ${a.value} `,
            a.value.toLowerCase(),
            `urn:oid:${a.value}`,
            a.value.replace(/-/gu, "&#x2D;"),
            a.value.replace(/\./gu, "&#46;"),
            `${a.value}.`,
            `0${a.value}`,
            "Z\u00e9\u{1f9ea}",
            "UNK",
          ],
          pick,
        );
        return `${a.name}=${quote}${String(value)}${quote}`;
      },
    ),
  ],
  nullFlavor: [
    2,
    onAttribute(
      (a) => a.name === "code" || a.name === "value" || a.name === "root",
      (_a, pick) => `nullFlavor="${choose(["UNK", "NI", "nav", "OTH", "Z1", ""], pick) as string}"`,
    ),
  ],
  type: [
    1,
    onAttribute(
      (a) => a.name === "xsi:type",
      (_a, pick) =>
        `xsi:type="${choose(["CD", "PQ", "ST", "IVL_TS", "Z1", "", " CD "], pick) as string}"`,
    ),
  ],

  // Tags written by hand: the parser recovers from some of these and refuses the rest.
  sloppyAttribute: [
    2,
    onAttribute(
      (a) => a.value !== "",
      (a, pick) =>
        choose(
          [`${a.name}=Z1`, `${a.name}=Z1"`, a.name, `${a.name}="Z1"zz="Z2"`, `${a.name}="a<b"`],
          pick,
        ) as string,
    ),
  ],

  sloppyTag: [
    1,
    onElement(
      (el) => el.closeStart > el.openEnd,
      (source, el, pick) =>
        choose(
          [
            source.slice(0, el.closeStart - el.start),
            source.replace(/>$/u, ""),
            `${source.slice(0, el.closeStart - el.start)}</${el.name.toUpperCase()}>`,
            `< ${source.slice(1)}`,
            `<${source}`,
          ],
          pick,
        ) as string,
    ),
  ],

  // Just inside the root, and around it. Never text after it: see the note at the top of this file.
  insideRoot: [
    2,
    (xml, at, pick) => {
      const start = xml.indexOf(">", rootStart(xml)) + 1;
      const place = at % 2 === 0 ? start : xml.lastIndexOf("</");
      const piece = choose(
        ["z", "\n z &amp; z\n", "<![CDATA[z]]>", "<!-- z -->", "<?synthetic?>", "<z/>", "<", "&"],
        pick,
      );
      return splice(xml, place, place, piece as string);
    },
  ],
  declaration: [
    2,
    (xml, _at, pick) =>
      xml.replace(
        /^(\ufeff?)(?:<\?xml [^<>]*\?>)?/u,
        (_whole, mark: string) =>
          mark +
          (choose(
            [
              '<?xml version="1.0"?>',
              "<?xml version='1.0' encoding='utf-8'?>",
              '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
              '<?xml  version = "1.0"\n encoding="ISO-8859-1" ?>',
              '<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n',
            ],
            pick,
          ) as string),
      ),
  ],
  beforeRoot: [
    2,
    (xml, _at, pick) => {
      const at = rootStart(xml);
      const piece = choose(
        [
          "<!-- z -->",
          "<!---->\n",
          "<?synthetic?>",
          "\n\n",
          "\t<!--a-->\r\n<!--b-->",
          "<?z <a> ?> ",
        ],
        pick,
      );
      return splice(xml, at, at, piece as string);
    },
  ],
  afterRoot: [
    2,
    (xml, _at, pick) =>
      xml +
      (choose(
        [
          "\n",
          "\r\n\r\n",
          " \t",
          "<!---->",
          "\n<!-- z -->\n",
          "<?synthetic?>",
          " <?z y?> <!--a--> ",
        ],
        pick,
      ) as string),
  ],
} satisfies Readonly<Record<string, readonly [weight: number, change: Change]>>;

/** The name of a fault. */
export type FaultKind = keyof typeof FAULTS;

/** Every fault's name. */
export const FAULT_KINDS = Object.keys(FAULTS) as readonly FaultKind[];

/** One fault: its kind, a number that picks where it lands and one that picks its variant. */
export interface Fault {
  readonly kind: FaultKind;
  readonly at: number;
  readonly pick: number;
}

/** A nearly valid document, and the faults that made it from a valid one. */
export interface NearValid {
  readonly faults: readonly Fault[];
  readonly xml: string;
}

/** Make one fault in a document. One that finds nowhere to land leaves the text as it is. */
export function applyFault(xml: string, fault: Fault): string {
  const change: Change = FAULTS[fault.kind][1];
  return change(xml, fault.at, fault.pick);
}

/** Generate a nearly valid document; see the note at the top of this file. */
export function nearValid(): fc.Arbitrary<NearValid> {
  const fault: fc.Arbitrary<Fault> = fc.record({
    kind: fc.oneof(
      ...FAULT_KINDS.map((kind) => ({ arbitrary: fc.constant(kind), weight: FAULTS[kind][0] })),
    ),
    at: fc.nat(),
    pick: fc.nat({ max: 999 }),
  });
  return fc
    .tuple(documentText({ maxEntries: 1 }), fc.array(fault, { minLength: 1, maxLength: 4 }))
    .map(([text, faults]) => ({ faults, xml: faults.reduce(applyFault, text) }));
}
