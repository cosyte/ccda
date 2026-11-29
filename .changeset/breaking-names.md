---
"@cosyte/ccda": minor
---

What a caller must change: every warning, fatal, and edit error code now carries the `CCDA_` prefix, so update each code you compare against, each profile `tolerate` entry, and each place listed in the table below.

| Before | After | How to find it in your code | Deprecated alias |
| --- | --- | --- | --- |
| A warning or fatal code string such as `"MISSING_DOSE_QUANTITY"` or `"NOT_WELL_FORMED_XML"` | The same name with the `CCDA_` prefix: `"CCDA_MISSING_DOSE_QUANTITY"`, `"CCDA_NOT_WELL_FORMED_XML"` | `grep -rnE "[\"'][A-Z][A-Z0-9_]{5,}[\"']" src \| grep -v CCDA_` | None for the string: the parser emits one string per code, so the old string cannot be kept beside the new one. |
| An edit error code: `"NO_SOURCE_DOCUMENT"`, `"NO_STRUCTURED_BODY"`, `"SECTION_ALREADY_PRESENT"`, `"SECTION_ABSENT"`, `"REQUIRED_SECTION_MISSING"`, `"SOURCE_MISSING_ID"` | `"CCDA_EDIT_NO_SOURCE_DOCUMENT"`, `"CCDA_EDIT_NO_STRUCTURED_BODY"`, `"CCDA_EDIT_SECTION_ALREADY_PRESENT"`, `"CCDA_EDIT_SECTION_ABSENT"`, `"CCDA_EDIT_REQUIRED_SECTION_MISSING"`, `"CCDA_EDIT_SOURCE_MISSING_ID"`, listed in the new `CCDA_EDIT_ERROR_CODES` | `grep -rn "CcdaEditError" src` | None, for the same reason. |
| `ParseCcdaOptions.limits` with a value above a default, such as `{ maxInputBytes: 50_000_000 }` | A limit only tightens: a value above its default, or `NaN`, resolves to the default (`DEFAULT_LIMITS`, now frozen), so input over the default cap throws its fatal code | `grep -rn "limits:" src` and compare each value with `DEFAULT_LIMITS` | None: keeping the raise for one more release would keep the hole this closes. |
| `buildCcda` throws a `TypeError` when it refuses its input, and the message of some refusals quotes the timestamp, code, or display name handed in | `buildCcda` (and `editCcda`, for the section content it builds) throws a `CcdaBuildError` whose `code` comes from the new `CCDA_BUILD_ERROR_CODES`; the message names the field and the rule, never the value | `grep -rn "TypeError" src` near each `buildCcda` or `editCcda` call | None: `CcdaBuildError` extends `Error` directly, so a caller who narrows on `instanceof` can tell a refusal from a crash, and keeping `TypeError` as its parent would undo that. |
| `CcdaProfileDefinitionError` carries no code | It carries a `code` from the new `CCDA_PROFILE_ERROR_CODES` | `grep -rn "CcdaProfileDefinitionError" src` | Nothing to alias: the class and its fields are unchanged, and the code is new. |
