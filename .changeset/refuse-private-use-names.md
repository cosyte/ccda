---
"@cosyte/ccda": patch
---

`parseCcda`, `parseSecureXml` and `editCcda` now always throw `CCDA_NOT_WELL_FORMED_XML` for a tag, attribute or processing instruction name that holds a character from U+F0000 to U+10FFFF, which XML 1.0 allows in no name.

They already did, except after a malformed tag with an odd number of quotes, such as `<value nullFlavor=UNK" xsi:type="CD"/>`. There such a name was read, and `serializeCcda` wrote XML that `parseCcda` then refused. Text and attribute values keep these characters as before.
