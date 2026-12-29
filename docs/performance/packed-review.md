# Packed release review trial

## Method

Baseline 404f2fd, Mensor 2.2.0 installed from four local tarballs on Windows x64, Node 24.24.0. The candidate reads a local pack instead of review.json and the original release directories. Both runs include bounded file reads, validation, planning, retention, explanations and verification of the proposed order. Pack creation is an offline producer cost excluded from receiver timings. The pack is exported alongside the originals.

The fixture generator builds twelve linked releases with the 2.2 compiler. The baseline server accepts counts up to two. The candidate server accepts up to one. Each historical page contains a mix of count values and open or fixed inputs. Shared uses a single POST. Spread has one POST per form. With one form the layouts coincide and are measured independently. Source salt gives each retained revision a distinct identity even when the HTML is identical.

Reuse is the fraction of retained pages byte-identical to the baseline page at the same document path. The two server revisions use the same HTML. Other retained pages have distinct HTML bytes. Each context includes one or five earlier releases. We alternate adjacent integer counts so that the requested fraction is exact across 20 timed calls. For example, 90% with five earlier releases alternates four and five matching pages. Rates describe the retained pages, not the fraction of all transport bytes saved.

Each layout and form count runs six child processes together, one per history size and reuse rate. Each process makes four warmups and 20 timed calls. The two implementations run separately. This measures a local concurrent workload, not isolated single-user latency. Medians average samples 10 and 11. p95 is sample 19 after sorting. Peak RSS is the process high-water mark. Byte counts include the review context and every referenced release file, or the corresponding pack. All sizes are uncompressed on disk. No external network or production traces are involved.

The checks compare SHA-256 of the complete ordered plan, retention summary and verified report on every call. They include the order and context bindings, retained release rows, notes and findings. Hashing is outside the timed region. Negative changes in the table indicate improvement.

## Gates

Both five-release, 1,000-form, 90%-reuse layouts must reduce median time by at least 20% and transfer bytes by at least 30%. Across all 0%-reuse cases p95 may increase by at most 5%. In every case maximum RSS may increase by at most 10%. No output mismatch is allowed. The one-time producer cost and the memory consumed by unrelated processes are not covered.

## Results

All 36 paired scenarios passed. A separate replay using the final 2.3.0 installation matched the pinned 2.2.0 report hashes for all 42 distinct contexts used by those scenarios. The largest RSS increase was 5.57%. At zero reuse the smallest p95 reduction was 52.54%. Both 90% primary scenarios met the time and byte targets.

| Layout and forms | History | Reuse % | Median ms | p95 ms | Transfer KiB | Peak MiB | Gate |
|---|---:|---:|---:|---:|---:|---:|---|
| shared-1 | 1 | 0 | 56.15 → 9.47 (-83.14%) | 64.05 → 10.61 (-83.44%) | 41.25 → 20.31 (-50.77%) | 110.00 → 107.63 (-2.16%) | pass |
| shared-1 | 1 | 50 | 54.41 → 9.20 (-83.10%) | 62.34 → 11.98 (-80.78%) | 41.91 → 20.43 (-51.26%) | 113.74 → 108.91 (-4.25%) | pass |
| shared-1 | 1 | 90 | 54.33 → 9.05 (-83.34%) | 62.65 → 10.89 (-82.62%) | 42.43 → 20.52 (-51.64%) | 113.99 → 107.29 (-5.87%) | pass |
| shared-1 | 5 | 0 | 99.52 → 12.67 (-87.27%) | 125.04 → 17.16 (-86.28%) | 91.63 → 45.11 (-50.77%) | 111.56 → 112.95 (1.25%) | pass |
| shared-1 | 5 | 50 | 100.14 → 12.81 (-87.21%) | 123.01 → 19.18 (-84.40%) | 93.26 → 44.59 (-52.19%) | 110.93 → 112.29 (1.22%) | pass |
| shared-1 | 5 | 90 | 101.41 → 11.41 (-88.75%) | 118.92 → 17.91 (-84.94%) | 96.79 → 45.59 (-52.89%) | 114.00 → 112.82 (-1.03%) | pass |
| shared-100 | 1 | 0 | 83.59 → 25.83 (-69.10%) | 92.55 → 29.64 (-67.97%) | 396.37 → 111.15 (-71.96%) | 144.59 → 116.45 (-19.46%) | pass |
| shared-100 | 1 | 50 | 82.33 → 23.26 (-71.75%) | 90.77 → 29.63 (-67.36%) | 397.03 → 88.56 (-77.69%) | 144.15 → 116.13 (-19.44%) | pass |
| shared-100 | 1 | 90 | 81.59 → 22.28 (-72.70%) | 92.58 → 26.35 (-71.54%) | 397.55 → 70.49 (-82.27%) | 144.53 → 113.82 (-21.25%) | pass |
| shared-100 | 5 | 0 | 160.28 → 47.36 (-70.45%) | 190.47 → 66.32 (-65.18%) | 920.25 → 317.64 (-65.48%) | 197.81 → 168.71 (-14.71%) | pass |
| shared-100 | 5 | 50 | 158.18 → 39.38 (-75.10%) | 194.26 → 52.87 (-72.78%) | 921.88 → 203.56 (-77.92%) | 209.15 → 156.79 (-25.03%) | pass |
| shared-100 | 5 | 90 | 160.21 → 34.14 (-78.69%) | 186.80 → 41.84 (-77.60%) | 925.41 → 113.73 (-87.71%) | 215.02 → 144.96 (-32.58%) | pass |
| shared-1000 | 1 | 0 | 375.79 → 164.99 (-56.09%) | 405.18 → 188.02 (-53.60%) | 3633.38 → 940.84 (-74.11%) | 380.70 → 366.94 (-3.61%) | pass |
| shared-1000 | 1 | 50 | 381.72 → 143.60 (-62.38%) | 420.48 → 173.15 (-58.82%) | 3634.04 → 710.82 (-80.44%) | 401.94 → 361.56 (-10.05%) | pass |
| shared-1000 | 1 | 90 | 369.97 → 125.35 (-66.12%) | 416.74 → 153.62 (-63.14%) | 3634.57 → 526.81 (-85.51%) | 379.33 → 320.51 (-15.51%) | pass |
| shared-1000 | 5 | 0 | 779.51 → 349.36 (-55.18%) | 882.52 → 418.83 (-52.54%) | 8473.28 → 2806.71 (-66.88%) | 425.09 → 416.87 (-1.93%) | pass |
| shared-1000 | 5 | 50 | 797.63 → 288.59 (-63.82%) | 888.18 → 336.11 (-62.16%) | 8474.90 → 1655.52 (-80.47%) | 374.37 → 395.20 (5.57%) | pass |
| shared-1000 | 5 | 90 | 791.04 → 198.24 (-74.94%) | 894.05 → 242.61 (-72.86%) | 8478.44 → 735.99 (-91.32%) | 424.27 → 371.14 (-12.52%) | pass |
| spread-1 | 1 | 0 | 51.38 → 10.06 (-80.42%) | 57.94 → 12.08 (-79.15%) | 41.25 → 20.31 (-50.77%) | 112.41 → 107.26 (-4.58%) | pass |
| spread-1 | 1 | 50 | 50.44 → 9.54 (-81.10%) | 56.27 → 12.93 (-77.03%) | 41.91 → 20.43 (-51.26%) | 111.36 → 108.05 (-2.97%) | pass |
| spread-1 | 1 | 90 | 51.11 → 9.42 (-81.56%) | 57.16 → 10.71 (-81.26%) | 42.43 → 20.52 (-51.64%) | 113.89 → 107.51 (-5.60%) | pass |
| spread-1 | 5 | 0 | 95.07 → 13.53 (-85.77%) | 118.72 → 18.02 (-84.82%) | 91.63 → 45.11 (-50.77%) | 111.52 → 114.81 (2.96%) | pass |
| spread-1 | 5 | 50 | 93.89 → 13.71 (-85.40%) | 118.35 → 17.86 (-84.91%) | 93.26 → 44.59 (-52.19%) | 111.71 → 113.09 (1.23%) | pass |
| spread-1 | 5 | 90 | 95.62 → 12.40 (-87.03%) | 118.30 → 17.95 (-84.83%) | 96.79 → 45.59 (-52.89%) | 111.09 → 113.79 (2.43%) | pass |
| spread-100 | 1 | 0 | 836.25 → 120.40 (-85.60%) | 906.90 → 147.14 (-83.78%) | 2044.98 → 647.08 (-68.36%) | 400.42 → 322.20 (-19.54%) | pass |
| spread-100 | 1 | 50 | 834.60 → 120.68 (-85.54%) | 927.44 → 155.52 (-83.23%) | 2074.38 → 637.43 (-69.27%) | 395.59 → 318.91 (-19.38%) | pass |
| spread-100 | 1 | 90 | 846.27 → 121.44 (-85.65%) | 897.67 → 153.54 (-82.90%) | 2097.90 → 629.71 (-69.98%) | 383.26 → 310.89 (-18.88%) | pass |
| spread-100 | 5 | 0 | 1663.31 → 220.65 (-86.73%) | 1835.79 → 252.50 (-86.25%) | 4560.09 → 1474.56 (-67.66%) | 416.11 → 348.13 (-16.34%) | pass |
| spread-100 | 5 | 50 | 1598.59 → 213.30 (-86.66%) | 1833.27 → 236.46 (-87.10%) | 4636.44 → 1393.92 (-69.94%) | 414.52 → 340.96 (-17.74%) | pass |
| spread-100 | 5 | 90 | 1666.81 → 208.30 (-87.50%) | 1866.35 → 245.84 (-86.83%) | 4800.92 → 1376.70 (-71.32%) | 402.98 → 341.41 (-15.28%) | pass |
| spread-1000 | 1 | 0 | 8006.15 → 1147.89 (-85.66%) | 8512.98 → 1236.02 (-85.48%) | 20329.88 → 6398.78 (-68.53%) | 619.39 → 608.02 (-1.84%) | pass |
| spread-1000 | 1 | 50 | 8041.78 → 1112.21 (-86.17%) | 8562.99 → 1204.03 (-85.94%) | 20622.95 → 6300.80 (-69.45%) | 647.08 → 599.44 (-7.36%) | pass |
| spread-1000 | 1 | 90 | 8164.70 → 1109.79 (-86.41%) | 8517.33 → 1264.22 (-85.16%) | 20857.41 → 6222.41 (-70.17%) | 627.75 → 635.97 (1.31%) | pass |
| spread-1000 | 5 | 0 | 15590.69 → 1979.76 (-87.30%) | 17399.38 → 2252.97 (-87.05%) | 45326.42 → 14582.88 (-67.83%) | 830.30 → 796.30 (-4.09%) | pass |
| spread-1000 | 5 | 50 | 15370.86 → 1959.46 (-87.25%) | 17146.40 → 2203.88 (-87.15%) | 46088.32 → 13770.55 (-70.12%) | 852.81 → 766.25 (-10.15%) | pass |
| spread-1000 | 5 | 90 | 15742.11 → 1925.10 (-87.77%) | 17775.86 → 2189.31 (-87.68%) | 47729.36 → 13593.37 (-71.52%) | 804.64 → 733.65 (-8.82%) | pass |

## Reproduce

Build this workspace and install the 2.2.0 packages from commit 404f2fd in a separate trusted consumer directory. Run node scripts/run-packed-review-performance.mjs <2.2-directory>. It creates temporary linked revisions, launches independent processes, checks report digests and prints the table. The receiver trial used the pre-version-bump 2.3 candidate on 2.2 inputs. Baseline and candidate used the same fixtures. Generation and pack preparation ran outside the timing intervals. Concurrent machine load and garbage collection can affect the results.
