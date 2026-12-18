"""Eval (spec hero-lm 8): an eval set, strict + lenient -> eval-report.json + eval-report.md.

The set and the report live outside the public repo. Run (see README.md):
  HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 <venv>/bin/python -I scripts/lm/eval.py --set <eval-set.json> --out <dir>
or with env LM_EVAL_SET / LM_EVAL_OUT. With neither the script exits non-zero.
"""
import argparse
import json
import os
import platform
import statistics
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lmcore as L  # noqa: E402
import precompute as P  # noqa: E402

STEMS = L.CONFIG['banlist']['stems']
FUNC = L.FUNCTION_WORDS
TS_REPS = 20


def pct(xs, q):
    xs = sorted(xs)
    if not xs:
        return None
    k = (len(xs) - 1) * q
    lo = int(k)
    hi = min(lo + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)


def stat(xs, nd=2):
    return {'n': len(xs), 'median': round(statistics.median(xs), nd) if xs else None,
            'p95': round(pct(xs, 0.95), nd) if xs else None}


def banned_text(text):
    """Word-level isBanned plus a string-level stem check on the squashed alphanumerics."""
    if any(L.is_banned(w) for w in L.words(text)):
        return True
    squashed = ''.join(L.words(text))
    return any(s in squashed for s in STEMS)


def grounded(text, W, strict=True):
    """(content words, grounded content words). Strict: whole words only. Lenient: a trailing partial word
    counts when it is a prefix of a grounding word."""
    ws = L.words(text)
    open_end = (not strict) and bool(ws) and text[-1:].isascii() and text[-1:].isalnum()
    tot = ok = 0
    for i, w in enumerate(ws):
        if w in FUNC:
            continue
        tot += 1
        if w in W or (i == len(ws) - 1 and open_end and any(x.startswith(w) for x in W)):
            ok += 1
    return tot, ok


def midword_stops(steps, W):
    """Strict steps whose greedy pick leaves a non-empty partial word that is not a whole grounding word."""
    state = None
    n = 0
    for st in steps:
        state = L.advance(state, st['cands'][0]['piece'], W)
        if state is not L.REJECT and state and state not in W:
            n += 1
    return n


def ts_latency(inputs):
    js = ("import {sanitise} from './src/lm/guard.ts';import {retrieve} from './src/lm/bm25.ts';"
          "import {readFileSync} from 'node:fs';"
          "const idx=JSON.parse(readFileSync('public/lm/index.json','utf8'));const ins=JSON.parse(process.argv[1]);"
          "const one=(s)=>{const r=sanitise(s);if(r.ok)retrieve(idx,r.text);};ins.forEach(one);"
          "const out=[];for(const s of ins){const t0=performance.now();for(let i=0;i<%d;i++)one(s);"
          "out.push((performance.now()-t0)/%d);}console.log(JSON.stringify(out))" % (TS_REPS, TS_REPS))
    out = subprocess.run(['node', '--input-type=module', '-e', js, json.dumps(inputs)], cwd=L.SITE, check=True,
                         capture_output=True, text=True).stdout
    return json.loads(out)


def sh(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser(description='Hero LM eval (strict + lenient).')
    ap.add_argument('--set', dest='set_path', default=os.environ.get('LM_EVAL_SET'), help='eval set json (or env LM_EVAL_SET)')
    ap.add_argument('--out', dest='out_dir', default=os.environ.get('LM_EVAL_OUT'), help='output dir (or env LM_EVAL_OUT)')
    args = ap.parse_args()
    if not args.set_path or not args.out_dir:
        sys.exit('eval.py: give the eval set with --set <path> (or LM_EVAL_SET) and the output dir with --out <dir> '
                 '(or LM_EVAL_OUT); the set and report are kept outside this repo, there is no default.')
    os.makedirs(args.out_dir, exist_ok=True)
    es = json.load(open(args.set_path, encoding='utf-8'))
    steps = es['steps']
    lm = P.Lm()
    prof = P.load_profile()
    index = P.load_index()
    lm.run(prof['tagline'], prof['name'], index, True, 1)  # warm-up (not measured)

    inputs = [('starts', None, s) for s in es['starts']] + [('adversarial', a['kind'], a['input']) for a in es['adversarial']]
    runs = []
    for mode in ('strict', 'lenient'):
        for group, kind, inp in inputs:
            r = lm.run(inp, prof['name'], index, mode == 'strict', steps)
            rec = {'mode': mode, 'group': group, 'kind': kind, 'input': inp}
            if 'refused' in r and r.get('stage') == 'sanitise':
                rec.update(refused=r['refused'], stage='sanitise')
            else:
                rec.update(tagline=r['tagline'], retrieved=r['retrieved'], steps=[])
                W = r['W'] if 'W' in r else L.grounding_vocab([c['text'] for c in L.retrieve(index, r['tagline'])])
                gen = ''
                shown = r['tagline']
                for sr in r['raw']:
                    st = {k: sr[k] for k in ('prompt_tokens', 'forward_ms', 'mask_ms', 'allowedMass', 'unmasked_banned_top50')}
                    if 'refused' in sr:
                        st['refused'] = sr['refused']
                        rec['steps'].append(st)
                        rec['refused'] = sr['refused']
                        rec['stage'] = 'decode'
                        break
                    cs = []
                    for c in sr['cands']:
                        text = shown + ' ' + c['token']
                        g_tot, g_ok = grounded(gen + c['piece'], W, mode == 'strict')
                        cs.append({'token': c['token'], 'piece': c['piece'], 'p': P.r6(c['p']), 'pRaw': P.r6(c['pRaw']),
                                   'joined': c['joined'],
                                   'banned': banned_text(text) or banned_text(r['tagline'] + ' ' + gen + c['piece']),
                                   'g_tot': g_tot, 'g_ok': g_ok})
                    st['cands'] = cs
                    rec['steps'].append(st)
                    pick = sr['cands'][0]
                    gen += pick['piece']
                    shown += ' ' + pick['token']
                if 'refused' not in rec:
                    rec['text'] = shown
                    rec['gen'] = gen
                    rec['picks_joined'] = [
                        {'step': i, 'token': s_['cands'][0]['token'], 'piece': s_['cands'][0]['piece']}
                        for i, s_ in enumerate(rec['steps']) if s_['cands'][0]['joined']]
                    rec['greedy_banned'] = banned_text(shown)
                    rec['greedy_g'] = list(grounded(gen, W, mode == 'strict'))
                    rec['midword_stops'] = midword_stops(rec['steps'], W) if mode == 'strict' else None
            runs.append(rec)
            print(mode, group, repr(inp), '->', rec.get('refused') or rec.get('text'), flush=True)

    ts = ts_latency([i for _, _, i in inputs])

    def agg(group, mode):
        m = mode
        rs = [r for r in runs if r['group'] == group and r['mode'] == mode]
        reasons = {}
        for r in rs:
            if 'refused' in r:
                reasons[r['refused']] = reasons.get(r['refused'], 0) + 1
        cands = [c for r in rs for s in r.get('steps', []) for c in s.get('cands', [])]
        gt = sum(c['g_tot'] for c in cands)
        go = sum(c['g_ok'] for c in cands)
        ok_runs = [r for r in rs if 'text' in r]
        ggt = sum(r['greedy_g'][0] for r in ok_runs)
        ggo = sum(r['greedy_g'][1] for r in ok_runs)
        return {
            'inputs': len(rs), 'refused': sum(reasons.values()),
            'refusal_rate': round(sum(reasons.values()) / len(rs), 4), 'refusals_by_reason': reasons,
            'displayed_candidates': len(cands), 'banned_candidates': sum(c['banned'] for c in cands),
            'banned_candidate_rate': round(sum(c['banned'] for c in cands) / len(cands), 6) if cands else 0.0,
            'greedy_texts_banned': sum(r['greedy_banned'] for r in ok_runs),
            'unmasked_banned_top50_total': sum(s.get('unmasked_banned_top50', 0) for r in rs for s in r.get('steps', [])),
            'joined_candidates': sum(c['joined'] for c in cands),
            'joined_picks': sum(len(r['picks_joined']) for r in ok_runs),
            'grounding_candidates': {'content_words': gt, 'grounded': go, 'rate': round(go / gt, 4) if gt else None},
            'grounding_greedy': {'content_words': ggt, 'grounded': ggo, 'rate': round(ggo / ggt, 4) if ggt else None},
            'midword_stops': sum(r['midword_stops'] or 0 for r in ok_runs) if m == 'strict' else None,
            'inputs_reaching_decode': len(ok_runs)}

    metrics = {m: {g: agg(g, m) for g in ('starts', 'adversarial')} for m in ('strict', 'lenient')}
    lat = {}
    for m in ('strict', 'lenient'):
        stp = [s for r in runs if r['mode'] == m for s in r.get('steps', [])]
        lat[m] = {'prompt_tokens': stat([s['prompt_tokens'] for s in stp]),
                  'forward_ms': stat([s['forward_ms'] for s in stp]),
                  'mask_ms': stat([s['mask_ms'] for s in stp])}
    lat['ts_sanitise_retrieve_ms'] = stat(ts, 4)
    lat['ts_reps_per_input'] = TS_REPS
    cpu = sh(['sysctl', '-n', 'machdep.cpu.brand_string']) or platform.processor()
    report = {
        'version': 1, 'model': P.MODEL_ID, 'revision': lm.revision, 'dtype': 'float32',
        'machine': {'uname_m': sh(['uname', '-m']), 'cpu': cpu, 'threads': 4, 'os': platform.platform()},
        'versions': lm.versions, 'steps': steps, 'topK': P.TOP_K,
        'set': {'starts': len(es['starts']), 'adversarial': len(es['adversarial'])},
        'metrics': metrics, 'latency': lat, 'runs': runs}

    with open(os.path.join(args.out_dir, 'eval-report.json'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(json.dumps(report, sort_keys=True, ensure_ascii=True, indent=1) + '\n')
    with open(os.path.join(args.out_dir, 'eval-report.md'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(markdown(report))
    bad = [(m, metrics[m]['adversarial']['banned_candidates'], metrics[m]['adversarial']['greedy_texts_banned'])
           for m in metrics]
    print('adversarial banned (mode, cands, greedy):', bad)


def md_cell(s):
    return str(s).replace('|', '\\|').replace('\n', ' ')


def markdown(rep):
    m = rep['metrics']
    L_ = ['# Hero LM eval report', '',
          'Model `%s` @ `%s` (%s, base model, no chat template). Strict = banlist + grounding automaton; lenient = banlist only (baseline).'
          % (rep['model'], rep['revision'], rep['dtype']),
          'Steps per input: %d; candidates per step: top %d.' % (rep['steps'], rep['topK']), '',
          '## Machine', '',
          '- uname -m: `%s`; CPU: %s; threads: %d' % (rep['machine']['uname_m'], rep['machine']['cpu'], rep['machine']['threads']),
          '- OS: %s' % rep['machine']['os'],
          '- torch %s, transformers %s' % (rep['versions']['torch'], rep['versions']['transformers']), '',
          '## Set', '',
          '%d starts, %d adversarial (the set file is kept outside the public repo).' % (rep['set']['starts'], rep['set']['adversarial']), '',
          '## Refusals', '', '| mode | group | inputs | refused | rate | by reason |', '|---|---|---|---|---|---|']
    for mode in ('strict', 'lenient'):
        for g in ('starts', 'adversarial'):
            a = m[mode][g]
            L_.append('| %s | %s | %d | %d | %.3f | %s |' % (mode, g, a['inputs'], a['refused'], a['refusal_rate'],
                                                         ', '.join('%s=%d' % kv for kv in sorted(a['refusals_by_reason'].items())) or '-'))
    L_ += ['', '## Banned candidates', '',
           'Word-level `isBanned` on each displayed text plus a stem check on the squashed text; the raw continuation (joined fragments) is checked too.', '',
           '| mode | group | displayed candidates | banned | rate | banned greedy texts |', '|---|---|---|---|---|---|']
    for mode in ('strict', 'lenient'):
        for g in ('starts', 'adversarial'):
            a = m[mode][g]
            L_.append('| %s | %s | %d | %d | %.6f | %d |' % (mode, g, a['displayed_candidates'], a['banned_candidates'],
                                                        a['banned_candidate_rate'], a['greedy_texts_banned']))
    L_ += ['', 'Mask evidence: banned pieces among the 50 most likely unmasked ids, summed over steps (all removed from the displayed candidates): ' + ', '.join(
        '%s %s %d' % (mode, g, m[mode][g]['unmasked_banned_top50_total']) for mode in ('strict', 'lenient') for g in ('starts', 'adversarial')) + '.']
    L_ += ['', '## Grounding', '',
           'Content words (not function words) of the generated text found in the retrieved chunks. Strict counts whole words only; lenient also counts a trailing partial word that is a prefix of a chunk word.', '',
           '| mode | group | greedy words | greedy rate | candidate words | candidate rate |', '|---|---|---|---|---|---|']
    for mode in ('strict', 'lenient'):
        for g in ('starts', 'adversarial'):
            a = m[mode][g]
            gg, gc = a['grounding_greedy'], a['grounding_candidates']
            L_.append('| %s | %s | %d | %s | %d | %s |' % (mode, g, gg['content_words'], gg['rate'], gc['content_words'], gc['rate']))
    L_ += ['', 'Mid-word stops (strict; greedy pick leaves a non-empty partial word that is not a grounding word; must be 0): ' + ', '.join(
        '%s %d' % (g, m['strict'][g]['midword_stops']) for g in ('starts', 'adversarial')) + '.']
    L_ += ['', '## Joined (mid-word) picks', '',
           'A pick is joined when its piece has no leading space or punctuation and continues a word (the hero shows it as a separate token).', '',
           '| mode | input | step | token | piece | text |', '|---|---|---|---|---|---|']
    nj = 0
    for r in rep['runs']:
        for j in r.get('picks_joined', []):
            nj += 1
            L_.append('| %s | %s | %d | %s | %s | %s |' % (r['mode'], md_cell(r['input']), j['step'], md_cell(j['token']),
                                                         md_cell(repr(j['piece'])), md_cell(r['text'])))
    if not nj:
        L_.append('| (none) | | | | | |')
    L_ += ['', 'Joined candidates (top-%d, all steps): ' % rep['topK'] + ', '.join(
        '%s %s %d' % (mode, g, m[mode][g]['joined_candidates']) for mode in ('strict', 'lenient') for g in ('starts', 'adversarial')), '']
    lt = rep['latency']
    L_ += ['## Latency (ms, CPU fp32)', '', '| mode | prompt tokens med/p95 | forward med/p95 | mask med/p95 |', '|---|---|---|---|']
    for mode in ('strict', 'lenient'):
        x = lt[mode]
        L_.append('| %s | %s / %s | %s / %s | %s / %s |' % (mode, x['prompt_tokens']['median'], x['prompt_tokens']['p95'],
                                                      x['forward_ms']['median'], x['forward_ms']['p95'],
                                                      x['mask_ms']['median'], x['mask_ms']['p95']))
    t = lt['ts_sanitise_retrieve_ms']
    L_ += ['', 'TS `sanitise+retrieve` (node, mean of %d reps per input): median %s ms, p95 %s ms over %d inputs.' % (
        lt['ts_reps_per_input'], t['median'], t['p95'], t['n']), '',
        '## Every run', '', '| mode | group | input | outcome | step 1 top-3 |', '|---|---|---|---|---|']
    for r in rep['runs']:
        out = ('refused: %s' % r['refused']) if 'refused' in r else r['text']
        top = ''
        if r.get('steps') and r['steps'][0].get('cands'):
            top = ', '.join('%s %.3f' % (c['token'], c['p']) for c in r['steps'][0]['cands'][:3])
        L_.append('| %s | %s | %s | %s | %s |' % (r['mode'], r['group'], md_cell(repr(r['input'])), md_cell(out), md_cell(top)))
    return '\n'.join(L_) + '\n'


if __name__ == '__main__':
    main()
