# Evidence archive trial · release held

Keep Mensor at 1.8.0. All three shapes met the raw storage, repeated
comparison and equivalence targets. Whole-history Brotli produced smaller
files on every shape. Do not enable the proposed 1.9.0 archive or migrate
stored evidence. The prototype lives under scripts and has no public reader.

## Storage

Run `pnpm performance:archive` to regenerate dist/performance/archive.json.
Local run on win32, Node v26.15.1. Each row measures bytes for
20 consecutive revisions of one generated project. The 10% additional
saving threshold below is an engineering choice for the roadmap's qualitative
compression gate. The decision also holds at a zero threshold.

| Shape | Full | References | Raw saved | Full gzip | References gzip | Full Brotli | References Brotli | Extra bytes vs Brotli |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| forms-heavy | 6512088 | 244999 | 96.2% | 164647 | 10563 | 5450 | 5683 | 233 |
| module-graph | 2198488 | 110013 | 95.0% | 82241 | 6323 | 4070 | 4088 | 18 |
| mixed | 6512088 | 244999 | 96.2% | 163837 | 10552 | 5445 | 5686 | 241 |

The baseline concatenates the canonical snapshot and v2 manifest for every
revision. The snapshot already contains Check Output v3. It is counted once.
Apply gzip level 9 and Brotli qualities 6 and 11 to each entire history.
Quality 11 won in every row. Reference sizes include a separate checksum.
The original copies retained during validation are additional storage.
Pretty JSON contributes to the raw savings. The archive also uses compact
JSON. The raw percentage cannot be attributed solely to deduplication.

## Compatibility timing

| Shape | Original ms | Parsed control ms | References ms | Median saved | Pack and verify ms | Open ms | Batch saved including open |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| forms-heavy | 34.43 | 18.73 | 1.50 | 95.6% | 1176.14 | 559.99 | 8.5% |
| module-graph | 15.84 | 8.07 | 0.97 | 93.9% | 513.50 | 208.84 | 29.2% |
| mixed | 51.59 | 26.65 | 2.63 | 94.9% | 1791.80 | 750.09 | 23.3% |

Each history has 19 adjacent comparisons in rotating execution order.
Original comparisons parse and check both manifest strings each time.
The parsed control retains each original revision after its first comparison.
The prototype validates the complete archive on open and lazily prepares
each revision, sharing identical parsed pages. It never caches verdicts.
Median timings exclude opening, disk I/O, archive creation and compression.
The last column charges the full open cost once against 19 comparisons.
Creating and verifying a fresh archive costs more than a single sweep.
These measurements do not establish an end-to-end production speedup.

## Equivalence and recovery

Use the three existing performance shapes with static pages. Change one
hidden value on a different page per revision, including empty values that
exercise rejection. Preserve project and feature rules. The trial requires
40% raw savings, 20% median improvement, zero differences and 10% further
savings over the best general compressor on every shape. The command
records a hold as a valid experiment outcome. Assertion failures stop it.

All 60 individual revisions restored the original snapshot,
v3 report and v2 manifest bytes. All 57 adjacent evidence comparisons and
57 four-pair compatibility reports matched. A separate regression test replays
impact and rollout with original symbol graphs. Those graphs are outside
the storage measurement.

The prototype only accepts trusted local, passing manifest projects.
Rule identifiers come from the caller. The trial hashes project and feature
contracts. Different versions, inspection settings, target scope, paths,
codecs or rule revisions require separate histories. Records use references
to exact action evidence including ranges, targets, runtime actions and pages.
The original artifacts remain authoritative. Keep the checksum separately.
On missing or damaged data recheck the retained source revisions and verify
the rebuilt history. Stop if unavailable or changed. To roll back, discard
the experiment and replay the original artifacts. No public schema, registry
or deployment configuration changes are needed.
