# scripts/lm

Offline tooling for the hero LM (spec `project/specs/hero-lm.md`). No model weights, HF caches or venvs are committed.

## Files
- `lmcore.py` stdlib port of `src/lm/{text,bm25,guard}.ts`; `gen_fixtures.py` / `test_lmcore.py` cross-check it against the TS.
- `build-index.ts` builds `public/lm/index.json` from `content/docs/*.txt`.
- `precompute.py` runs Qwen2.5-0.5B (base, fp32, CPU, strict mode) and writes `public/lm/default-tagline.json`.
- `eval.py` runs an eval set in strict and lenient mode and writes `eval-report.json` / `eval-report.md`. The set and the reports are kept outside this repo.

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
`I built a VM and` (profile.json; every word is in the corpus) retrieves the CVM++ chunk and decodes greedily to
`I built a VM and compiler from scratch` (first step: compiler 0.445, bytecode 0.299, a 0.166). `precompute.py` output
is byte-identical across reruns.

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
