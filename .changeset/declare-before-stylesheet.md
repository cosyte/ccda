---
"@cosyte/ccda": patch
---

`serializeCcda` and `doc.toString()` now write an XML declaration for a document that has none and starts with `<?xml-stylesheet ...?>`, or with any other processing instruction whose name starts with `xml`.

Such a document was written back without a declaration, though we document that one is always there. The output was still well-formed XML, which does not require a declaration, and its content was complete, so only code that expects the declaration was affected. `editCcda` writes it too. A document that has a declaration, or that starts with anything else, is written as before.
