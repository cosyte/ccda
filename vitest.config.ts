import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { cosyteVitest } from "@cosyte/vitest-config";
import { configDefaults } from "vitest/config";

/**
 * Vitest config for @cosyte/ccda from the shared @cosyte/vitest-config standard.
 *
 * The coverage floor is read from `quality-floor.json`, the one place the number is written, and
 * held for `src/` as a whole and for each directory in `COVERAGE_DIRS` (`coverageThresholds`
 * below). Add a directory there when one is added under `src/`.
 *
 * **THERE IS DELIBERATELY NO GLOBAL `testTimeout` HERE, AND PUTTING ONE BACK IS A REGRESSION.**
 * This file set `testTimeout: 10_000` and `hookTimeout: 10_000` until 2026-08-03. A global timeout
 * asserts something about the **machine**, not about the code: it is sized for the slowest test in
 * the repo and every other test then inherits that ceiling, so a genuinely hung fast test reads as
 * merely slow. Raising it to clear a false red buys the red back as a false green. The rule is
 * **per-test, never global** -- a test whose work is genuinely slow declares its own budget beside
 * the work, where the number can be argued from what that test does.
 *
 * `hookTimeout: 10_000` restated Vitest's own default verbatim, and the shared
 * `@cosyte/vitest-config` sets neither, so removing both leaves this repo on Vitest's defaults
 * instead of carrying a literal of its own. Both defaults were measured here by over-running a real
 * test and a real hook, not read from the documentation.
 *
 * **THIS IS A MEASURED DECISION ABOUT THIS REPO, NOT A FLEET RULE, AND IT DOES NOT PORT.** Sibling
 * parsers worked the same item on the same day, measured, and KEPT their global, because tests the
 * global still governs there crossed 5,000 ms under load and had no repeated fixed cost to trim
 * first. The reason it goes here is that this suite's load-sensitive cases were subprocess starts
 * with a cheaper runner available. Re-measure before deleting a sibling's line.
 *
 * **TRIM BEFORE BOUNDING.** The ceiling was never this repo's problem; a repeated fixed cost was.
 * If a test starts failing on time, look for that first -- `test/scripts/phi-scan.test.ts` was
 * paying a `tsx` start-up at every one of its spawns and now spawns `node` -- and only then give
 * that one test its own budget.
 *
 * Which tests carry a budget, and why each one's cost is not fixed, is stated at each of them.
 * The measurement that sized them is in the `CHANGELOG.md` entry "The test suite no longer asserts
 * an idle box", dated, where it cannot drift out from under this file.
 * Re-measure rather than inherit it, and do not put a number back here.
 *
 * **THE WORKING-TREE SNAPSHOT RUNS ALONE, AFTER EVERY OTHER FILE, AND THAT IS WHAT MAKES IT A
 * MEASUREMENT.** `test/conformance/working-tree-is-clean.test.ts` takes `git status` of the real
 * working tree before and after a conformance run and requires the two sets to be equal. Vitest runs
 * test files in parallel, and other files write into that same tree for a moment: the README usage
 * case in `test/docs-content.test.ts` writes `.cosyte-usage-stdout/` and removes it in `afterAll`, the
 * `pnpm build` it spawns has `tsup` write and delete `tsup.config.bundled_<hash>.mjs` at the root, and
 * the override-gate case in `test/scripts/phi-scan.test.ts` appends to the tracked
 * `phi-scan-overrides.md` and restores it. A snapshot taken inside one of those windows compares
 * another file's leftovers, not the run's. The release Verify step on `d906bda` went red that way,
 * with `.cosyte-usage-stdout/` in the "before" set and gone from the "after" one. So the file has a
 * project of its own, with a later `sequence.groupOrder`: Vitest starts that group only after the
 * group before it has finished, so nothing else is writing while the snapshot is taken. The
 * assertion itself is unchanged. Do not answer a red from it by loosening the comparison or by
 * moving the run into a temporary directory. A new test that has to see the tree while nothing
 * else writes to it joins the second project; every other file stays in the first, which still
 * runs in parallel.
 */
const WORKING_TREE_SNAPSHOT = "test/conformance/working-tree-is-clean.test.ts";

/**
 * Left out on Windows only: `test/scripts/phi-scan.test.ts` tests our own PHI scanner through POSIX
 * means (a `git` found by walking a `:`-separated PATH, shell shims for `git`, a directory made
 * unreadable with `chmod`, the `tsx` launcher started without a shell). The scanner runs on Linux in
 * CI and in the pre-commit hook, and the file runs on Linux and macOS. It is left out here rather
 * than skipped inside it, because the file holds the scanner's adversarial inputs and an edit to it
 * is refused by the scan at push time.
 */
const WINDOWS_ONLY_EXCLUDE: readonly string[] =
  process.platform === "win32" ? ["test/scripts/phi-scan.test.ts"] : [];

/** The directories under `src/` that each carry the coverage floor on their own. */
const COVERAGE_DIRS = [
  "parser",
  "model",
  "model/types",
  "helpers",
  "serialize",
  "profiles",
  "builder",
  "edit",
  "arbitraries",
];

interface CoverageFloor {
  readonly lines: number;
  readonly branches: number;
  readonly functions: number;
  readonly statements: number;
}

/**
 * The coverage floor in `quality-floor.json`. `pnpm quality:raise` raises it there and
 * `ci / coverage-ratchet` refuses a lower one, so this file never writes a number of its own. A
 * line no input can reach carries an inline `v8 ignore` comment naming why, rather than a lower
 * number.
 */
function coverageFloor(): CoverageFloor {
  const parsed = JSON.parse(
    readFileSync(new URL("quality-floor.json", import.meta.url), "utf8"),
  ) as { packages?: Record<string, { coverage?: CoverageFloor }> };
  const floor = parsed.packages?.["."]?.coverage;
  if (floor === undefined) throw new Error('quality-floor.json holds no coverage floor for "."');
  const { lines, branches, functions, statements } = floor;
  return { lines, branches, functions, statements };
}

const floor = coverageFloor();

const config = cosyteVitest({
  coverageDirs: COVERAGE_DIRS,
  // The floor for `src/` as a whole and, replacing the shared 90 gate, for each directory.
  coverageThresholds: {
    ...floor,
    ...Object.fromEntries(COVERAGE_DIRS.map((dir) => [`src/${dir}/**`, { ...floor }])),
  },
  test: {
    globals: false,
    environment: "node",
    // `extends: true` CONCATENATES `include` rather than replacing it, so the globs live on the
    // first project only: set at the root, they would pull the whole suite into the second one.
    projects: [
      {
        extends: true,
        test: {
          name: "suite",
          include: ["test/**/*.test.ts", "src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, WORKING_TREE_SNAPSHOT, ...WINDOWS_ONLY_EXCLUDE],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "working-tree",
          include: [WORKING_TREE_SNAPSHOT],
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});

const srcEntry = fileURLToPath(new URL("src/index.ts", import.meta.url));
const distDir = fileURLToPath(new URL("dist/", import.meta.url));

/**
 * `src/arbitraries/` imports the library by its package name, as the published subpath must (see
 * `tsup.config.ts`). Under test that name resolves to the source entry point, the mapping `paths`
 * gives the type checker, so the tests and coverage run against `src/`. Imported from the built
 * subpath (`dist/arbitraries.mjs`, which the docs samples load), it resolves to the built entry
 * point beside it, as it does for a consumer, so a sample never mixes built and source classes.
 */
const ownPackageName = {
  name: "cosyte-ccda-own-package-name",
  enforce: "pre" as const,
  resolveId(source: string, importer: string | undefined): string | null {
    if (source !== "@cosyte/ccda") return null;
    return importer?.startsWith(distDir) === true ? `${distDir}index.mjs` : srcEntry;
  },
};

export default { ...config, plugins: [ownPackageName] };
