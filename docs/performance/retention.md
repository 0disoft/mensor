# Retained form performance trial · 1.21.0 held

Keep the runtime and packages at 1.20.0. A per-server binding cache reduced
work in the field comparison, but did not meet the end-to-end target.
The experiment was removed. No public command, report or migration changed.

## Decision

Baseline a8eebf4, Windows x64, Node 24.24.0. The candidate prepared the
binding map, ignored field names and mandatory non-checkbox names on first
use of each action in prepareServer. It remembered invalid shapes within
that server only. Field presence, counts and values remained per form.

| Gate | Observed | Result |
| --- | --- | --- |
| Five retained manifests with 1,000 forms each sharing one POST, median at least 15% faster | 142.95 to 143.94 ms (+0.69%) | Hold |
| Worst one-form p95 increase at most 5% | +4.54% | Pass |
| Worst peak RSS increase at most 10% | +2.60% | Pass |
| Same complete report including ordered notes | 10 of 10 digests matched | Pass |

The primary comparison loop fell from 19.94 to 9.30 ms, with preparations
down from 10,000 to two. Its isolated median was about 14% of the original
end-to-end median. The two measurements are separate runs and cannot be
subtracted to attribute costs precisely. The small end-to-end difference
is insufficient evidence of a speedup or a slowdown. Profile file reads,
manifest validation and page extraction separately before proposing more work.

## Method

Each scenario runs in a fresh child process. After four warmups, record
20 sequential calls to checkRetentionFiles including bounded file reads,
parsing, static page extraction and both server comparisons. Verify the
SHA-256 of the complete serialized report outside the timed interval.
Peak RSS covers the process through that phase, including setup and checks.
Then measure a separate comparison loop over prepared pages, building both
server registries on each iteration and collecting notes. Count reads of
schema.required on the target actions in a final untimed pass. Each version
under test reads it once per binding preparation. Revisit this probe if
the preparation code changes.

Use the title, count and done bindings from scripts/lib/performance-projects.mjs.
The two servers accept counts up to two and one respectively. Forms rotate
through a count of two, a count of one and an unbounded title. Retained
manifests use distinct analysis IDs. Shared uses a single POST. Spread uses
one POST per form, so the one-form case covers both layouts. The spread
fixtures also include more action declarations and have larger inputs.

## Measurements

Each cell shows baseline / candidate. Durations are milliseconds.
Peak memory is in MiB. No OS file cache flush was performed.

| Retained | Forms each | POST layout | Total median | Total p95 | Compare median | Compare p95 | Preparations | Peak RSS |
| ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 1000 | shared | 142.95 / 143.94 | 171.16 / 170.46 | 19.94 / 9.30 | 43.39 / 13.43 | 10000 / 2 | 376.69 / 343.53 |
| 5 | 1000 | spread | 1342.98 / 1362.97 | 1588.04 / 1483.24 | 22.06 / 16.31 | 25.81 / 20.76 | 10000 / 2000 | 431.96 / 443.20 |
| 5 | 100 | shared | 24.04 / 22.28 | 30.53 / 27.40 | 3.42 / 1.97 | 5.37 / 4.46 | 1000 / 2 | 115.33 / 113.03 |
| 5 | 100 | spread | 131.56 / 129.18 | 163.97 / 151.04 | 3.66 / 1.72 | 5.42 / 3.71 | 1000 / 200 | 343.22 / 345.14 |
| 5 | 1 | shared | 11.27 / 9.28 | 12.89 / 10.71 | 0.11 / 0.05 | 0.13 / 0.06 | 10 / 2 | 102.86 / 101.88 |
| 1 | 1000 | shared | 34.57 / 34.16 | 42.97 / 51.83 | 4.25 / 2.85 | 8.05 / 5.29 | 2000 / 2 | 254.57 / 241.90 |
| 1 | 1000 | spread | 552.07 / 550.76 | 609.48 / 629.67 | 4.36 / 4.75 | 8.37 / 11.28 | 2000 / 2000 | 396.61 / 400.03 |
| 1 | 100 | shared | 7.11 / 6.71 | 10.02 / 9.89 | 1.03 / 0.37 | 1.41 / 0.72 | 200 / 2 | 108.16 / 108.89 |
| 1 | 100 | spread | 55.49 / 53.80 | 78.11 / 83.14 | 0.88 / 1.03 | 1.15 / 1.50 | 200 / 200 | 315.08 / 315.20 |
| 1 | 1 | shared | 4.18 / 4.23 | 4.87 / 5.09 | 0.02 / 0.02 | 0.04 / 0.03 | 2 / 2 | 102.00 / 102.03 |

## Repeat the gate

Build the baseline, record its matrix, then rebuild with the proposed
change in the same environment and record the second matrix. Use fresh
output paths outside the checkout. The following commands assume an
existing scratch directory. A single zero-based case can be inspected
with `node scripts/run-retention-performance.mjs case 0`.

```sh
pnpm run build
node scripts/run-retention-performance.mjs matrix ../scratch/before.json
# Apply the proposed change before the second build.
pnpm run build
node scripts/run-retention-performance.mjs matrix ../scratch/after.json
node scripts/run-retention-performance.mjs compare ../scratch/before.json ../scratch/after.json
```

Compare exits with code 1 for a missed threshold. Mismatched environments,
scenario lists or digests invalidate the comparison. This local performance
trial is separate from the deterministic test suite.
