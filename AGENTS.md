# AGENTS.md

`@cosyte/ccda` parses, serializes, builds and edits C-CDA R2.1 clinical documents in Node.js and
TypeScript: lenient on parse, spec-clean on emit. We publish it to npm under MIT from this
repository.

## Build and test

Use Node.js 22.22.2 or later (the floor of the tools `@cosyte/process` runs) and the pnpm that
`packageManager` in `package.json` pins (10.34.5). If `pnpm --version` prints another version, run
`corepack enable --install-directory <dir> pnpm` and put `<dir>` first on PATH.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

## The gate

Run these from the repo root, in this order, before you push. The `verify` job of CI runs steps 1
to 9 on Node 22, 24 and 26, on Linux, Windows and macOS; the other steps are CI jobs of their own.

1. `pnpm install --frozen-lockfile`
2. `pnpm typecheck`
3. `pnpm lint`
4. `pnpm format:check`
5. `pnpm phi-scan`
6. `pnpm test`
7. `pnpm test:coverage`
8. `pnpm build`
9. `pnpm attw`
10. `pnpm conformance` (the `conformance` job; it fetches its pinned artifacts, so it needs the
    network)
11. `pnpm typecheck:examples`, `pnpm lint:examples`, `pnpm examples` (the `examples` job)
12. `pnpm check:readme`, `pnpm check:claude-card`, `pnpm check:catalog`, `pnpm check:process` (the
    `standards` job)
13. `pnpm check:no-emdash`, `pnpm check:no-internal-refs` (the `no-emdash` and `no-internal-refs`
    workflows)
14. `pnpm exec cosyte-docs-content`, the docs-content structure check (the sidebar, front matter and
    links into the generated reference). Local only: CI does not run it yet.

## Rules

- Synthetic data only: real patient data never enters this repository, in a fixture, a test, an
  example, an issue, or a log. Declare every synthetic identifier a fixture uses in
  `scripts/phi-allow-list.txt`.
- No value from a document reaches a warning, an error message, or a log line: say where, never
  what.
- Every changeset is a `patch`. A change a caller must act on says so in a paragraph that opens
  `What a caller must change:`.
- An explanation of how something works belongs in `docs-content/`, not in this file or the card.

## Contributing

Read the [contributing guide](https://github.com/cosyte/.github/blob/main/CONTRIBUTING.md) before
you open a pull request.
