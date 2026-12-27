# CLI

See the [command contract](command-contract.md) for exact flags, output
formats and exit codes. Start with a project v2 contract. For older projects
run `mensor migrate . --json` and review the [migration guide](../releasing/1.0.0.md).

- `mensor check . --json` emits Check Output v3. Only revision 3 can be
  explicitly selected. Require both exit 0 and status passed in CI.
  An unverified report exits 2 and can contain confirmed violations too.
- Use `check --sarif` for SARIF 2.1.0 diagnostics. Keep JSON for coverage.
- `compile` writes RuntimeManifest v2 for a passing manifest project.
  With `--feature`, choose a new output directory for the partial bundle.
- The explicit Hono and Node route commands produce RouteIndex v2. The
  TypeScript and Hono JSX form commands produce FormIndex v1.
- Use snapshot and compare for evidence changes, impact-index and impact
  for reverse dependencies, compatibility for mixed deployments and rollout
  for a proposed order. None of these commands deploys an application.

The CLI handles arguments, rendering, exit codes and atomic artifact writes.
Compiler analysis never runs application source or configuration.
