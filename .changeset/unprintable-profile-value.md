---
"@cosyte/ccda": patch
---

`defineCcdaProfile` now throws its own `CcdaProfileDefinitionError` when a profile's `name` is a value that cannot be printed, such as a BigInt or an object that contains itself.

Before this, writing the refusal's message threw a plain `TypeError`, or whatever the value's own conversion threw, so a caller checking for `CcdaProfileDefinitionError` missed it. The message now shows such a value as its type, for example `[unprintable bigint]`. The same holds for the other options a refusal shows: a tolerated `code`. What is accepted and every other message are unchanged.
