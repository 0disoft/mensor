# Contributing

Mensor accepts focused bug fixes, tests, documentation improvements, and
changes that preserve the product and architecture boundaries in this
repository.

## Working on main

`main` is the only long-lived branch. Start with a clean tree and
`git pull --ff-only` on main. If local work has diverged, preserve it and
reconcile the changes before continuing. Never force-push main.

Maintainers may commit a small, independently reversible change directly
when repository rules permit it. Use a short-lived pull request for required
reviews, public contract changes, data migrations, security-sensitive changes
and publishing permissions. Check the final head, merge only after the
required reviews and checks pass, and remove the branch after confirming
the merge. Preserve any additional commits before removing a branch.

After a push, verify the [four workflows](docs/releasing/runbook.md#later-releases)
on the exact main SHA. If a regression reaches main, pause releases and revert
the offending commit or apply a focused fix. Recheck the resulting SHA.

## Before submitting a change

1. Read `AGENTS.md` and the source-of-truth document for the area you are
   changing.
2. Keep the change scoped and include tests for changed behavior.
3. Do not weaken project contracts, diagnostics, security limits, or semantic
   application tests to make a check pass.
4. Run `pnpm install --frozen-lockfile` and `pnpm run check` from the repository
   root.
5. Report security vulnerabilities through the private process in
   `SECURITY.md`, not through a public issue or pull request.

AI-assisted contributions are allowed, but the contributor remains responsible
for correctness, provenance, licensing, and every submitted line.

## Developer Certificate of Origin

Contributions use the Developer Certificate of Origin 1.1 in `DCO.txt`. Add a
sign-off to every commit:

```text
git commit --signoff
```

The sign-off certifies that you have the right to submit the contribution under
the repository's Apache License 2.0 terms. It is not a claim that the project
maintainer wrote or independently verified the contribution.

## License

Unless explicitly stated otherwise, contributions accepted into this
repository are licensed under the Apache License, Version 2.0. See `LICENSE`.
