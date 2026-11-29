/**
 * The deprecated spellings of the code registries: the same codes, keyed by the names they had
 * before every code carried the `CCDA_` prefix, so `WARNING_CODES.MISSING_DOSE_QUANTITY` still
 * names the code a parse emits today. Only the key keeps its old spelling; the value is the
 * current code. These go in the next minor release.
 */

/** A prefixed registry's entries, keyed by each code's name without the `CCDA_` prefix. @internal */
export type UnprefixedKeys<T extends Readonly<Record<string, string>>> = {
  readonly [K in keyof T as K extends `CCDA_${infer Rest}` ? Rest : never]: T[K];
};

/** The prefix every code carries. @internal */
const PREFIX = "CCDA_";

/**
 * A frozen copy of `registry` keyed by each code's old name, for the deprecated registry names.
 *
 * @internal
 */
export function unprefixedKeys<T extends Readonly<Record<string, string>>>(
  registry: T,
): UnprefixedKeys<T> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(registry)) out[key.slice(PREFIX.length)] = value;
  return Object.freeze(out) as unknown as UnprefixedKeys<T>;
}
