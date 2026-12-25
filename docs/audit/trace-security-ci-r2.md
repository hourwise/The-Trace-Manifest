# TRACE SECURITY-CI-R2 — scanner remediation and review handoff

Disposition: **GO FOR INDEPENDENT R2 REVIEW**. Local implementation only. No remote Git
operation, deployment, Cloudflare request, Production change or Cron activation was
performed, and no INGEST-BUDGET, KC-PILOT, STOP-BURN or Release-F artefact was touched.

## Starting point

| Item | Value |
|---|---|
| Worktree | `D:\Users\fleur\trace-security-ci-r2` |
| Branch | `deepseek/trace-security-ci-r2` |
| Reviewed R1 candidate (parent) | `9ff5870ff1b420a48a8353784588f67b2edded27` |
| R1 parent | `0d03f75d6101fd0de8d5c12e072bfef25f7fc9b7` |
| R1 worktree | `D:\Users\fleur\trace-security-ci-r1`, preserved unchanged |

## Defects corrected

### 1. Interrupted-stream false success

R1 settled the scan on the child's `close` event and treated a missing `end` as normal.
A stdout destroyed without an `error` therefore produced `ok: true` on a partial stream.

R2 resolves success only when Git exited 0 without a signal, stdout emitted `end`, both
streams were error-free, every byte was examined, the scanner reported no incompleteness,
and the output could be attributed to a commit record. Any other outcome is a failure
string. The scanner also terminates the producer when the byte ceiling is exceeded instead
of draining an unbounded line.

Added tests: destroyed stdout without an error, premature close, stdout error, stderr
error, non-zero exit, signal, truncated multi-byte tail, unattributable output.

### 2. Memory and line-size ceiling

R1 compared `carry.length` — JavaScript UTF-16 code units — against a byte ceiling, and
only checked the *retained remainder*, so a line that ended inside a chunk was never
measured at all. An over-ceiling chunk was concatenated into the string before any check,
so a 48 MiB chunk was fully retained against a 64 KiB ceiling (measured).

R2 assembles each line as UTF-8 bytes, checks `chunkBytes + segment.length` before
retention, drops the line and aborts when the ceiling is crossed, and stops retaining
input in the meantime. The ceiling is `DEFAULT_MAX_LINE_BYTES` (8 MiB) by default.

Added tests: overflow inside one chunk, overflow across chunks, multi-byte characters,
exactly-at-ceiling acceptance, overflow of a line containing a matching pattern,
unterminated overflow before and after `end()`, retention measurement, and the
requirement that an over-ceiling line does not swallow the lines after it.

### 3. Arbitrary repository-size assumption

R1's coverage test asserted `scan.bytes > 64 MiB` on the repository under test, so a clean
32 MiB checkout could not pass it.

R2 makes the normal repository test independent of checkout size (it compares counted
commits with `git rev-list --count` and requires only that content was examined). The
greater-than-64-MiB demonstration moved to the standalone synthetic fixture
`scripts/security-history-scan-stress.mjs`. A 32 MiB clean repository is asserted in the
regression suite. The ref selection (`--all`), path filter and `package-lock.json`
exclusion are unchanged, so reference coverage did not shrink.

### 4. Coverage accounting

R1 counted commits by matching `^commit [0-9a-f]{40}$` against default output. With
`color.ui=always`, `log.decorate` or `format.pretty` set, the count silently became 0
while the scan still reported success (measured: 0 of 2 commits). User configuration
`log.showRoot=false` also hid the root commit's diff.

R2 emits its own commit record (`0x02<object-id> <parents>`, then the default author,
date and message body), disables colour, decoration, signature output and textconv, and
forces `log.showRoot=true`. The scan now distinguishes:

- **commits traversed** (`commitsTraversed`, plus `mergeCommitsTraversed`);
- **patch content examined** (`patchBytesExamined`, `patchLinesExamined`, with
  `binaryFilePlaceholders` for content Git refuses to print);
- **complete reachable Git blobs** (`reachableBlobsExamined: 0`).

`historyScanCoverage()` also returns an explicit `notCovered` list, and
`scripts/security-check.mjs` prints the coverage sentence before the exit code so every
CI log records what was and was not examined. The four detection expressions are
unchanged, byte for byte.

### 5. N4 identity

`package.json` is restored to its parent identity (`git diff 0d03f75 -- package.json` is
empty). The R1 additions `"test:security-history"` and the `npm run test:security-history`
step in the `test` script are gone. The suite is invoked directly:

```text
npx tsx tests/security-history-scan.test.ts
node --expose-gc scripts/security-history-scan-stress.mjs
```

### 6. Historical finding

Commit `174d625` contains `.tmp/cloudflare-public-openapi-s2.json`, an unmodified copy of
Cloudflare's public OpenAPI document whose `example` fields embed PEM `BEGIN PRIVATE KEY`
blocks. The scan still reports it (rule 4), the security gate still fails, and no
allowlist, exclusion, suppression file or history rewrite was introduced. A runtime-built
sample of that shape is asserted in the regression suite.

`docs/security/git-history-scan.md` records the merge/binary omission, the measured
coverage, and a costed recommendation for future raw-blob scanning (~98.6 MiB of unique
reachable blob content, 3,572 blobs, largest 26.4 MiB, 0.48 s enumeration; medium
complexity, 1–2 engineer-days plus review).

## Before/after evidence

A single adversarial harness asserts the *required* behaviour, so the same command
separates the candidates. It was run identically against both worktrees (R1's byte
scanner and R2's scanner are adapted through one two-line wrapper).

| # | Check | R1 | R2 |
|---|---|---|---|
| 1 | Destroyed stdout without an error is not a success | FAIL — `ok:true` | PASS |
| 2 | Premature close without an `end` event is not a success | FAIL — `ok:true` | PASS |
| 3 | Stdout end without a clean process exit is not a success | PASS | PASS |
| 4 | Stderr error fails closed | FAIL — `ok:true` | PASS |
| 5 | Truncated multi-byte tail fails closed | FAIL — `ok:true` | PASS |
| 6 | Ceiling counts UTF-8 bytes, not JS characters | FAIL — 20 bytes passed 16 | PASS |
| 7 | Ceiling enforced inside a single chunk | FAIL — 1 MiB line passed 1 KiB | PASS |
| 8 | Ceiling enforced across chunks | PASS | PASS |
| 9 | Overflowing line is not retained in memory | FAIL — 48.0 MiB retained | PASS |
| 10 | Normal lines with matching patterns still match | PASS | PASS |
| 11 | Commit accounting survives colour and decoration | FAIL — 0 of 2 counted | PASS |
| 12 | `log.showRoot=false` does not hide root diffs | FAIL — finding suppressed | PASS |
| 13 | A 32 MB clean repository passes the coverage test | PASS | PASS |
| 14 | R1's `>64 MiB` assumption rejects a 33 MiB clean history | evidence | evidence |
| 15 | A `>64 MiB` synthetic history scans with bounded memory | PASS | PASS |

R1: **6/15** checks pass. R2: **15/15** checks pass.

Checks 3, 8, 10 and 13 pass on R1 as well: they are regression guards that confirm the
correction did not break behaviour R1 already handled.

## Adversarial test results

`npx tsx tests/security-history-scan.test.ts` — PASS. It covers:

- the four expressions and the ref/path selection;
- random and exhaustive chunk boundaries for every rule, including single-byte chunks and
  every split point of a one-line document;
- every byte offset of a document mixing emoji, astral-plane and CJK characters with a
  matching token, with byte accounting asserted at each split;
- the lookbehind boundary cases;
- the historical OpenAPI `example` shape;
- commit, merge and binary-placeholder accounting, and rejection of text input and of
  writes after `end()`;
- the byte ceiling in every direction listed above;
- real repositories: clean, one per rule, message-only, deep history, hostile Git
  configuration, a merge commit and a binary file;
- every failure path (git error, spawn error, signal, destroyed stream, premature close,
  stdout error, stderr error, truncated tail, unattributable output, ceiling abort with
  producer termination);
- the repository under test at any checkout size, and a 32 MiB clean repository.

`node --expose-gc scripts/security-history-scan-stress.mjs` — PASS.

## Measurements

Repository under test (5 November 2026, 489 commits, this checkout):

| Metric | Value |
|---|---|
| Patch bytes examined | 114,717,725 |
| Lines examined | 1,842,757 |
| Commits traversed | 489 (16 merges) |
| Binary placeholders | 408 |
| Wall clock | 3.4 s |
| Findings | 1 (the historical PEM example) |

Large synthetic fixture (disposable temporary repository):

| Metric | Value |
|---|---|
| Patch bytes examined | 110,177,608 (105.1 MiB) |
| Commits | 4 |
| Buffered scanner on the same fixture | `spawnSync git ENOBUFS` |
| Wall clock | 1.3 s |
| Resident growth during the scan | 8.0 MiB |
| Longest retained line | 97 bytes |

Peak resident growth is measured by a 10 ms sampler around the scan only. It is not
monotonic (V8 reuses heap), so the meaningful assertion is the retention test: a 48 MiB
chunk against a 64 KiB ceiling retains < 8 MiB on R2 and 48.0 MiB on R1.

## Verification

| Command | Result |
|---|---|
| `npx tsx tests/security-history-scan.test.ts` | PASS |
| `node --expose-gc scripts/security-history-scan-stress.mjs` | PASS |
| `npx astro check` | PASS (311 files, 0 errors) |
| `npx tsc --noEmit -p workers/tsconfig.json` | PASS |
| `npx astro build` | PASS |
| `npm run test:diff` | PASS |
| `npm run test:security` | FAIL — the known historical PEM example, reported not suppressed |

`npm run typecheck` and `npm run build` are `astro check …` prefixed; `astro check`,
the Worker `tsc` pass and `astro build` were run individually and all pass. The full
`npm run ci` chain was not run: `npm test` executes the entire repository suite, which is
outside this scanner correction and was not affected by it (nothing else imports
`scripts/history-scan.mjs` or `scripts/security-check.mjs`).

Note on dependencies: the R2 worktree uses the dependency tree that matches
`package-lock.json` (miniflare `5.20261019.1-beta`). A stale `node_modules` from another
worktree (miniflare `4.20260708.1`) reports a spurious `convertV4MiniflareOptions` error in
`tests/identity-maintenance-runtime.test.ts`; it is an install artefact, not a code
defect.

## Changed files

| File | Change |
|---|---|
| `scripts/history-scan.mjs` | corrected streaming scanner: fail-closed contract, byte ceiling, deterministic commit records, coverage reporting |
| `scripts/security-check.mjs` | prints coverage before the exit code; no longer assumes a complete-content scan |
| `scripts/security-history-scan-stress.mjs` | new independent `>64 MiB` synthetic-history fixture |
| `tests/security-history-scan.test.ts` | rewritten adversarial regression suite (not registered in `package.json`) |
| `docs/security/git-history-scan.md` | new coverage, limitation and raw-blob-recommendation record |
| `SECURITY.md` | patch-coverage boundary and fail-closed rule |
| `TESTING.md` | standalone commands for the new suites |
| `package.json` | restored to the parent (N4) identity |

## Review focus

1. `scripts/history-scan.mjs`: the completeness contract, the `close` vs `end` ordering,
   the `discarding` state after an overflow, and the attribution failure.
2. `HISTORY_SCAN_ARGS`: confirm the `-c` overrides can only remove decoration and cannot
   remove content, and that `--all`, `-- .`, and `:!package-lock.json` are intact.
3. `historyScanCoverage`: confirm the wording never claims reachable-content coverage.
4. The `--format` header deliberately re-emits author, date and message body, so commit
   message text is still scanned; a runtime-built sample asserts it.
5. The historical finding is expected to fail the gate; confirm that no suppression was
   added anywhere.
