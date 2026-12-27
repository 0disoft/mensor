# Incremental checks in 1.3.0

Run `pnpm performance:incremental` from the repository root. The script
writes raw samples to dist/performance/incremental-30.json. Local run on
win32, Node v26.15.1, 11th Gen Intel(R) Core(TM) i5-11400F @ 2.60GHz. Medians in milliseconds.

| Shape | Full | Memory cold | Memory warm | Disk cold | Disk warm | Warm savings (memory / disk) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| forms-heavy | 263.6 | 240.0 | 93.4 | 251.7 | 110.9 | 64.6% / 57.9% |
| module-graph | 394.7 | 348.4 | 128.1 | 359.8 | 148.2 | 67.6% / 62.5% |
| mixed | 360.7 | 336.4 | 128.3 | 344.4 | 147.5 | 64.4% / 59.1% |

The three representative generators use 24 × 4, 16 × 2 and 32 × 3
feature/action counts, with 8, 64 and 16 modules per feature respectively.
After initial seeding, change one HTML comment per round. Alternate the
five columns in forward and reverse order, 30 rounds per shape. Cold means
a new checker with no prior evidence. Disk warm creates a new checker each
round against the same private directory. No CLI startup or second verification
pass is timed. All modes share one process and OS file caches.

All 360 comparisons to the corresponding full result matched, including the
analysis identity. Every warm run reused all but one action. Both warm modes
beat 30% savings on each shape and no cold median exceeded the full median
by 10%. Cold checks also use batched file metadata reads. These results
describe synthetic form edits on one machine. They do not establish speedups
for registration, configuration, multi-file edits or production workloads.
