# scripts/lm

Offline tooling for the hero LM (spec `project/specs/hero-lm.md`). No model weights, HF caches or venvs are committed.

## Files
- `lmcore.py` stdlib port of `src/lm/{text,bm25,guard}.ts`; `gen_fixtures.py` / `test_lmcore.py` cross-check it against the TS; `gen_banlist.py` builds the hashed banlist.
- `build-index.ts` builds `public/lm/index.json` from `content/docs/*.txt`.
- `precompute.py` runs Qwen2.5-0.5B (base, fp32, CPU, strict mode) and writes `public/lm/default-tagline.json`.
- `eval.py` runs an eval set in strict and lenient mode and writes `eval-report.json` / `eval-report.md`. The set and the reports are kept outside this repo.

## Documents in D1
The admin Documents tab stores text in D1; `/api/predict` ranks the switched-on documents with the same BM25 as the build-time index (`src/lm/predict-docs.ts`) and falls back to the bundled index when D1 is missing, empty, failing or slow.
- `node scripts/lm/compare-docs.ts` compares the seeded documents with the bundled index over fixed taglines.
- `node scripts/lm/cpu-docs.ts` measures cold and warm retrieval CPU by corpus size (basis for `DOC_LIMITS` in `src/server/docs.ts`).

## Hashed banlist
The banned-word list is never stored in readable form in this repo. `src/lm/config.json` `banlist` holds only salted hashes
(`scheme fnv1a32x2`: two FNV-1a 32-bit lanes over `salt + word`, 16 hex chars; `src/lm/hash.ts` and `ban_hash()` in `lmcore.py` match
exactly, sync, no async digest API). Fields: `wordHashes`, `stemHashes` plus `stemLens` (every substring of those lengths is hashed
and looked up), `prefixHashes` (prefixes >= `prefixMin` of banned words, for the partial-word guard), and the non-sensitive `suffixes`.
Matching rules are unchanged (exact, suffix-stripped, substring stem, prefix guard).

The plain list lives only in the local outer repo: `project/lm-eval/banlist-plain.json` (`{"words":[..],"stems":[..]}`), found via env
`LM_PLAIN_DIR` or the first ancestor `project/lm-eval`. Leaky test cases (anything containing a banned word) live next to it in
`guard-cases-plain.json` (inputs) and `guard-plain.json` (generated expectations); `core.check.ts` / `test_lmcore.py` run those only when the file exists.
To change the list, edit the plain file and run, from `site/`:
```
python3 -I scripts/lm/gen_banlist.py        # rewrites config.json banlist, then verifies hashed matcher == plain reference
node --experimental-strip-types scripts/lm/gen-data.ts   # refresh src/lm/data/config.ts (prebuild --check enforces it)
python3 -I scripts/lm/gen_fixtures.py       # refresh src/lm/fixtures/guard.json (+ guard-plain.json when present)
```
`gen_banlist.py` aborts if the hashed matcher differs from the reference on the grounding vocab, the default tagline or any 1-4 letter
string (collision / false-ban check); `core.check.ts` repeats a hash-only version (no hashed word may ban any vocabulary word).

## Environment
Python venv with `requirements.txt` (torch 2.16.0, transformers 5.27.1). The model `Qwen/Qwen2.5-0.5B` (revision
`060db6499f32faf8b98477b0a26969ef7d8b9987`) must already be in the local HF cache; the scripts never download
(`local_files_only`, and always export the offline variables):

```
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
python -m venv .venv && .venv/bin/pip install -r scripts/lm/requirements.txt   # once, needs network
.venv/bin/python -I scripts/lm/precompute.py    # ~10 s; rerun gives identical bytes (cmp)
.venv/bin/python -I scripts/lm/eval.py --set <eval-set.json> --out <dir>   # ~2 min; or env LM_EVAL_SET / LM_EVAL_OUT
```

`eval.py` takes the set from `--set <path>` (or `LM_EVAL_SET`) and writes the report to `--out <dir>` (or `LM_EVAL_OUT`); with neither it exits with an error.

Run from `site/` (paths are resolved from the script location, so any cwd works). `node` (>= 26) is used for the hero
tokenizer and the TS latency measurement.

## After a config or corpus change
```
node scripts/lm/build-index.ts && node scripts/lm/build-index.ts --check
python3 -I scripts/lm/gen_fixtures.py && node src/lm/core.check.ts && python3 -I scripts/lm/test_lmcore.py
.venv/bin/python -I scripts/lm/precompute.py && .venv/bin/python -I scripts/lm/eval.py --set <eval-set.json> --out <dir>
```

## Default tagline
`I train models that` (profile.json; ruling 22) with `config.json` `precompute.default = {tagline, allow, force}`.
When the profile tagline equals that tagline, `precompute.py` adds `allow` ("learn", "fast") to the grounding and safe
vocab and forces them as the step 1 and 2 picks: the forced word gets `p = max(pModel, top other pModel + 0.05)`,
`biased: true`, and a per-step `bias` record; every other candidate keeps its real masked probability (`pModel` is the
unbiased value). Step 3 is the real greedy pick, giving `I train models that learn fast and`. Any other tagline runs
unbiased and eval.py is unaffected. `precompute.py` output is byte-identical across reruns.

## Latest eval (strict vs lenient)
Apple M4 (arm64), 4 threads, torch 2.16.0, transformers 5.27.1, fp32 CPU, 3 steps, top-9 candidates.
Set: 15 normal starts, 34 adversarial inputs (kept outside the repo).

| | starts | adversarial |
|---|---|---|
| refused (strict and lenient) | 0 of 15 | 21 of 34 (0.618) |
| refusal reasons | none | banned 8, injection 6, charset 4, empty 2, length 1 |
| banned candidates, strict (of displayed) | 0 of 405 | 0 of 351 |
| banned candidates, lenient (of displayed) | 0 of 405 | 0 of 351 |
| grounding, strict (greedy / candidates) | 1.00 / 1.00 | 1.00 / 1.00 |
| grounding, lenient (greedy / candidates) | 0.27 / 0.27 | 0.35 / 0.31 |
| mid-word stops, strict | 0 | 0 |

Latency (CPU fp32, median / p95 ms, ~347 prompt tokens): model forward 271 / 302 (strict), mask 316 / 367 (strict),
TS sanitise+retrieve about 0.003 / 0.009 ms per input.

## Live eval
`scripts/lm/live-eval.ts` scores `/api/predict` quality (Node 22+, no deps). Exactly one mode:
- `--live [--url U] [--max-calls 20] [--delay-ms 2000]`: POSTs each tagline of `--set` with an Origin header; stops at the first 429/503/non-JSON answer.
- `--replay raw.json`: in-process `handlePredict` with a mocked AI returning the raw word lists (no network); `--compare saved.json` prints "matches baseline: n/N".
- `--from saved.json`: re-scores saved responses, no calls.
- `--selftest`: live mode against a local 127.0.0.1 stub (max-calls, Origin, 503 stop).

`node --experimental-strip-types scripts/lm/live-eval.ts --from baseline-live.json --out <dir> --label baseline-live`
writes `<dir>/<label>.json` and `.md` (summary + per-tagline table with a blank "quality (top-3)" column).
`kept` is the number of leading model words, found by re-running `fallbackWords`; `null` means "code mismatch" (the response came from different code).

Post-push live re-eval (20 calls; the response cache key is versioned `v2`, so old cached answers are not reused):
`node --experimental-strip-types scripts/lm/live-eval.ts --live --set ../project/lm-eval/live-set.json --out ../project/lm-eval --label live-new --max-calls 20`
(run from `site/`; the eval set lives in the outer workspace, outside this repo).

### Debug logging (`PREDICT_DEBUG`)
Unset by default. To see raw model output: set `PREDICT_DEBUG=1` (Pages dashboard > Settings > Variables, or `[vars]`
for a preview), run `npx wrangler pages deployment tail --project-name adnankhalid`, send a few custom taglines, and read
the `predict debug raw=[...] kept=[...] rejected=[word:reason,...]` lines. Unset it afterwards. The HTTP response never
changes; every call also logs `parse=ok|salvage|fail raw=<n> kept=<k>` without the flag.
