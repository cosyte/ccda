---
id: installation
title: Installation
sidebar_label: Installation
description: "Install @cosyte/ccda, check that it loads from ESM or CommonJS, and see its one runtime dependency."
---

# Installation

`@cosyte/ccda` is a TypeScript C-CDA toolkit for Node.js. It ships dual **ESM + CJS** builds with
per-condition type declarations, so it works from either module system without configuration, and it
has a **single** exact-pinned runtime dependency: the W3C-DOM substrate `@xmldom/xmldom`
(C-CDA is XML, so a DOM is unavoidable).

> **Status:** `0.1`, **published on npm**, and **public**. Every release is a patch, so a breaking
> change can ship in a patch: pin an exact version, and read the changelog before you move it. Run
> `npm view @cosyte/ccda version` for the current version. The install command below is live.

## Prerequisites

- **Node.js 22 or later, tested on 22, 24, and 26.** The whole `@cosyte/*` suite targets ES2023
  and Node.js 22 or later.
- A package manager: `pnpm`, `npm`, or `yarn`.
- **One runtime dependency.** `@xmldom/xmldom` (exact-pinned) is the only runtime dep; the parser
  caps itself at **≤ 3** justified deps. There is no native build and no
  post-install script.
- **Loaded on first use.** `@xmldom/xmldom` is loaded with `require` the first time it is needed:
  `buildCcda`, `parseSecureXml`, a document the built-in reader hands to it, to parse or to write,
  and `editCcda` of a document whose XML is not in the form our writer gives it. Importing the
  package does not load it. A bundler that inlines dependencies
  does not see that `require`, so a bundle keeps `@xmldom/xmldom` installed beside it or marks it
  external.

## Install

```bash
npm install --save-exact @cosyte/ccda
```

## Smoke test

Confirm the package resolves and a real entry point is callable. Parse the smallest valid US Realm
`ClinicalDocument` and read its recognized document type back:

```ts runnable
import { parseCcda } from "@cosyte/ccda";

// Synthetic header-only CCD: invented patient, fake OIDs. No real PHI.
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <id root="2.16.840.1.113883.19.5.99999.1" extension="DOC-0003"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/>
  <title>Synthetic CCD</title>
  <effectiveTime value="20240101"/>
  <recordTarget><patientRole>
    <id root="2.16.840.1.113883.19.5" extension="MRN-0001" assigningAuthorityName="Sample Hospital"/>
    <patient>
      <name><given>Jane</given><family>Doe</family></name>
      <administrativeGenderCode code="F" codeSystem="2.16.840.1.113883.5.1"/>
    </patient>
  </patientRole></recordTarget>
</ClinicalDocument>`;

const doc = parseCcda(xml);

doc.documentType; // => "ccd"
doc.header.title; // => "Synthetic CCD"
doc.getPatient()?.name?.family; // => "Doe"
Array.isArray(doc.warnings); // => true
```

If that resolves and returns, the install is good. Head to the [Quickstart](./quickstart.md).

## Module systems

`@cosyte/ccda` is `"type": "module"` and exposes both conditions, so both of these resolve to the
right build without extra configuration:

```ts runnable
// ESM / TypeScript
import { parseCcda, serializeCcda } from "@cosyte/ccda";

typeof parseCcda; // => "function"
typeof serializeCcda; // => "function"
```

```js no-run CommonJS, and the test suite loads every sample as an ES module
// CommonJS
const { parseCcda, serializeCcda } = require("@cosyte/ccda");
```

The single top-level entry point (`@cosyte/ccda`) publishes per-condition types (`.d.ts` for `import`,
`.d.cts` for `require`), gated by `attw` on every release. Editor IntelliSense matches the build you
actually load.

## PHI discipline

Every example in this documentation uses **synthetic** fixtures: an invented patient, obviously-fake
OIDs and MRNs. Do the same in your own tests: a C-CDA document is a clinical record, and a real one
committed to a repository is a PHI leak the moment it publishes. The parser helps: every warning and
error message comes **whole from a frozen registry** and interpolates nothing at all, so no attribute
value, coded token, or element name from your document can reach one. See
[Troubleshooting](./troubleshooting.md#keeping-phi-out-of-logs) for the full posture, including what changed and when.
