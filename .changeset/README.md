# Changesets

This folder is managed by [Changesets](https://github.com/changesets/changesets). Changesets drives
the **version bump**, the **publish**, and the **release section in `CHANGELOG.md`** for
`@cosyte/ccda`: a release writes its own version heading there from the changesets it consumed. So
**the changeset summary is the changelog entry**. Write it there and do not hand-edit
`CHANGELOG.md`, whose sections above `## Released before this file was generated` are generated
output.

Add a changeset for every change to something the npm tarball carries (`src/`, `README.md`, or a
`package.json` field npm shows). A change to tests, CI, scripts or `docs-content/` gets none.

```bash
pnpm changeset
```

Every changeset is a **patch**, whatever it carries: a fix, an addition, or a break. A minor or a
major is the maintainers' decision alone. A change a caller must act on has a paragraph that opens
`What a caller must change:` and says what to edit; a change that needs nothing from callers carries
no such paragraph. Every version gets a generated changelog section, a `vX.Y.Z` tag and a GitHub
release.
