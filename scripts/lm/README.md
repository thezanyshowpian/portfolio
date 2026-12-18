# scripts/lm

Offline tooling for the hero LM (spec `project/specs/hero-lm.md`). No model weights, HF caches or venvs are committed.

## Files
- `lmcore.py` stdlib port of `src/lm/{text,bm25,guard}.ts`; `gen_fixtures.py` / `test_lmcore.py` cross-check it against the TS.
- `build-index.ts` builds `public/lm/index.json` from `content/docs/*.txt`.
- `precompute.py` runs Qwen2.5-0.5B (base, fp32, CPU, strict mode) and writes `public/lm/default-tagline.json`.
- `eval.py` + `eval-set.json` write `eval-report.json` / `eval-report.md` (strict and lenient).

## Environment
Python venv with `requirements.txt` (torch 2.16.0, transformers 5.27.1). The model `Qwen/Qwen2.5-0.5B` (revision
`060db6499f32faf8b98477b0a26969ef7d8b9987`) must already be in the local HF cache; the scripts never download
(`local_files_only`, and always export the offline variables):

```
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
python -m venv .venv && .venv/bin/pip install -r scripts/lm/requirements.txt   # once, needs network
.venv/bin/python -I scripts/lm/precompute.py    # ~10 s; rerun gives identical bytes (cmp)
.venv/bin/python -I scripts/lm/eval.py          # ~1.5 min
```

Run from `site/` (paths are resolved from the script location, so any cwd works). `node` (>= 26) is used for the hero
tokenizer and the TS latency measurement.

## After a config or corpus change
```
node scripts/lm/build-index.ts && node scripts/lm/build-index.ts --check
python3 -I scripts/lm/gen_fixtures.py && node src/lm/core.check.ts && python3 -I scripts/lm/test_lmcore.py
.venv/bin/python -I scripts/lm/precompute.py && .venv/bin/python -I scripts/lm/eval.py
```
Delete `scripts/lm/__pycache__` before committing.
