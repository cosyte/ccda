---
"@cosyte/ccda": patch
---

The package description, the README and the docs no longer call the serializer spec-clean: `serializeCcda` and `doc.toString()` write a parsed document back as it was read, quirks included, and `buildCcda` is what writes conformant documents. The description now reads "C-CDA parser, serializer, builder, and editor for Node.js and TypeScript: lenient on parse, with every tolerated quirk reported as a coded warning."

- The doc comments on `FatalCode` and `WarningCode` now say the code sets are open, so a `switch` over one keeps a `default` branch, and the `FatalCode` example has one. They used to recommend an exhaustive `switch`.
- The tolerance page now says warnings reach `onWarning` in emission order, where `UNKNOWN_NAMESPACE_PREFIX` comes last, and that `SUBJECT_CONTEXT_OVERRIDE` also carries `sectionCode`.
- Three `@throws` tags name the error class in the form editors read, `@throws {CcdaParseError}`.
- Doc comments use US spelling.

No behavior changed.
