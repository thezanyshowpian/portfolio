"""Offline real-model default tagline (spec hero-lm 4-6): Qwen2.5-0.5B base, fp32 CPU, strict RAG + guardrails.

Run (see README.md):  HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 <venv>/bin/python -I scripts/lm/precompute.py
Also the shared decoder used by eval.py (import precompute as P).
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lmcore as L  # noqa: E402

os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('TRANSFORMERS_OFFLINE', '1')

MODEL_ID = 'Qwen/Qwen2.5-0.5B'
REVISION = '060db6499f32faf8b98477b0a26969ef7d8b9987'
OUT = os.path.join(L.SITE, 'public', 'lm', 'default-tagline.json')
INDEX = os.path.join(L.SITE, 'public', 'lm', 'index.json')
PROFILE = os.path.join(L.SITE, 'src', 'content', 'profile', 'profile.json')
TOP_K = L.CONFIG['decode']['topK']
MIN_MASS = L.CONFIG['decode']['minAllowedMass']
FFFD = '\ufffd'
BIAS_MARGIN = 0.05


def load_index():
    with open(INDEX, encoding='utf-8') as f:
        return json.load(f)


def load_profile():
    with open(PROFILE, encoding='utf-8') as f:
        return json.load(f)


def hero_tokenize(text):
    """Calls src/components/hero/model.ts tokenize/maxN via node (single source of truth)."""
    js = ("import {tokenize,maxN} from './src/components/hero/model.ts';"
          "const t=tokenize(process.argv[1]);console.log(JSON.stringify({t,n:maxN(t)}))")
    out = subprocess.run(['node', '--input-type=module', '-e', js, text], cwd=L.SITE, check=True,
                         capture_output=True, text=True).stdout
    d = json.loads(out)
    return d['t'], d['n']


def build_prompt(name, chunks, tagline):
    body = '\n'.join('- ' + c['text'] for c in chunks)
    return (L.CONFIG['prompt']['template'].replace('{name}', name)
            .replace('{chunks}', body).replace('{tagline}', tagline))


class Lm:
    def __init__(self):
        import torch
        import transformers
        from huggingface_hub import snapshot_download
        torch.set_num_threads(4)
        torch.use_deterministic_algorithms(True)
        torch.manual_seed(0)
        self.torch = torch
        self.versions = {'torch': torch.__version__, 'transformers': transformers.__version__}
        path = snapshot_download(MODEL_ID, local_files_only=True)
        self.revision = os.path.basename(path)
        if self.revision != REVISION:
            raise SystemExit('unexpected revision ' + self.revision)
        self.tok = transformers.AutoTokenizer.from_pretrained(path, local_files_only=True)
        self.model = transformers.AutoModelForCausalLM.from_pretrained(
            path, dtype=torch.float32, local_files_only=True).eval()
        V = self.model.get_output_embeddings().weight.shape[0]
        n = len(self.tok)
        special = set(self.tok.all_special_ids) | set(self.tok.added_tokens_decoder.keys()) | set(range(n, V))
        self.special = special
        self.pieces = [self.tok.decode([i]) if i < n else '' for i in range(V)]
        # ids never allowed, whatever the state: special, blank/newline pieces, partial-byte pieces (U+FFFD)
        self.static_ok = [
            i not in special and L.js_trim(p) != '' and '\n' not in p and '\r' not in p and FFFD not in p
            for i, p in enumerate(self.pieces)]
        self.cand_ids = [i for i, ok in enumerate(self.static_ok) if ok]

    def probs(self, text):
        t0 = time.perf_counter()
        ids = self.tok(text, add_special_tokens=False, return_tensors='pt').input_ids
        with self.torch.no_grad():
            logits = self.model(ids).logits[0, -1].float()
        p = self.torch.softmax(logits, -1)
        return p.tolist(), ids.shape[1], (time.perf_counter() - t0) * 1000

    def step(self, text, state, W, safe, strict, force=None):
        """One decode step. Returns dict(refused|cands, allowedMass, prompt_tokens, forward_ms, mask_ms)."""
        pr, ntok, fwd = self.probs(text)
        t0 = time.perf_counter()
        pieces = self.pieces
        allowed = [i for i in self.cand_ids if L.allowed_token(state, pieces[i], W, safe, strict)]
        mass = sum(pr[i] for i in allowed)
        mask_ms = (time.perf_counter() - t0) * 1000
        # evidence that the mask works: banned pieces among the 50 most likely unmasked ids
        top = sorted(self.cand_ids, key=lambda i: -pr[i])[:50]
        unmasked_banned = sum(
            1 for i in top if any(L.is_banned(w) for w in L.words((state or '') + pieces[i])))
        res = {'prompt_tokens': ntok, 'forward_ms': fwd, 'mask_ms': mask_ms, 'allowedMass': mass,
               'unmasked_banned_top50': unmasked_banned}
        if not allowed or mass < MIN_MASS:
            res['refused'] = 'no_allowed_mass'
            return res
        allowed.sort(key=lambda i: (-pr[i], i))
        merged = {}  # display token -> cand (insertion order = rank order of first occurrence)
        for i in allowed:
            tokn = pieces[i].strip()
            if tokn in merged:
                c = merged[tokn]
                c['pRaw'] += pr[i]
            else:
                if force is None and len(merged) >= TOP_K:
                    continue  # only the top-K distinct display tokens; the rest cannot enter
                merged[tokn] = {'token': tokn, 'piece': pieces[i], 'id': i, 'pRaw': pr[i]}
        cands = list(merged.values())
        # a merge can only add to an already-listed token, so ordering by (summed) pRaw keeps greedy = first
        cands.sort(key=lambda c: -c['pRaw'])
        for c in cands:
            c['p'] = c['pRaw'] / mass
        if force is None:
            res['cands'] = cands[:TOP_K]
            return res
        # ruling 22: forced step. cands covers ALL allowed display tokens; pModel = real masked p.
        for c in cands:
            c['pModel'] = c['p']
        f = merged.get(force)
        if f is None:
            raise SystemExit('forced word %r is not an allowed candidate at this step' % force)
        rank_masked = cands.index(f) + 1
        rank_raw = 1 + sum(1 for i in range(len(pr)) if i not in self.special and pr[i] > pr[f['id']])
        others = [c for c in cands if c is not f]
        dropped = 0
        if rank_masked == 1:
            chosen = cands[:TOP_K]
        else:
            f['p'] = r6(max(f['pModel'], others[0]['pModel'] + BIAS_MARGIN))
            f['biased'] = True
            rest = others[:TOP_K - 1]
            while rest and f['p'] and sum(r6(c['p']) for c in [f] + rest) > 1:
                rest.pop()
                dropped += 1
            chosen = [f] + rest
        res['cands'] = chosen
        res['bias'] = {'token': force, 'pModel': r6(f['pModel']), 'rankRaw': rank_raw,
                       'rankMasked': rank_masked, 'dropped': dropped}
        res['diag'] = {'rankRaw': rank_raw, 'pRaw': f['pRaw'], 'pModel': f['pModel'], 'rankMasked': rank_masked,
                       'p': f['p'], 'dropped': dropped}
        return res

    def run(self, tagline, name, index, strict, steps, allow=None, force=None):
        """Sanitise -> retrieve -> prompt -> `steps` greedy decode steps. Returns dict (refused or steps)."""
        s = L.sanitise(tagline)
        if not s['ok']:
            return {'refused': s['reason'], 'stage': 'sanitise'}
        text = s['text']
        chunks = L.retrieve(index, text)
        W = L.grounding_vocab([c['text'] for c in chunks])
        safe = L.safe_vocab(index['vocab'])
        if allow:  # ruling 22 grounding allowlist: in W and safe vocab for every step
            W = set(W) | set(allow)
            safe = set(safe) | set(allow)
        prompt = build_prompt(name, chunks, text)
        state = None
        gen = ''
        out = {'tagline': text, 'prompt': prompt, 'retrieved': [c['id'] for c in chunks], 'raw': []}
        for si in range(steps):
            fw = force[si] if force and si < len(force) else None
            r = self.step(prompt + gen, state, W, safe, strict, fw)
            if force is not None:
                r.setdefault('bias', None)
            if 'refused' in r:
                out['refused'] = r['refused']
                out['stage'] = 'decode'
                out['raw'].append(r)
                return out
            c = r['cands'][0]
            r['joined'] = bool(c['piece'][:1].isalnum() and (gen[-1:].isalnum() if gen else text[-1:].isalnum()))
            for k in r['cands']:
                k['joined'] = bool(k['piece'][:1].isalnum() and (gen[-1:].isalnum() if gen else text[-1:].isalnum()))
            if strict:
                state = L.advance(state, c['piece'], W)
            else:
                tail = ''
                for ch in reversed(gen + c['piece']):
                    if ch.isascii() and ch.isalnum():
                        tail = ch + tail
                    else:
                        break
                state = tail.lower()
            gen += c['piece']
            out['raw'].append(r)
        out['gen'] = gen
        out['W'] = W
        return out


def r6(x):
    return float('%.6g' % x)


def main():
    lm = Lm()
    prof = load_profile()
    index = load_index()
    tagline = prof['tagline']
    base, n = hero_tokenize(tagline)
    steps = n - len(base)
    dflt = L.CONFIG.get('precompute', {}).get('default')
    on = bool(dflt) and tagline == dflt['tagline']
    if on:
        run = lm.run(tagline, prof['name'], index, True, steps, allow=dflt['allow'], force=dflt['force'])
    else:
        run = lm.run(tagline, prof['name'], index, True, steps)
    if 'refused' in run:
        raise SystemExit('default tagline refused: ' + run['refused'])
    context = list(base)
    out_steps = []
    picks = []
    for r in run['raw']:
        cl = []
        for c in r['cands']:
            d = {'token': c['token'], 'piece': c['piece'], 'id': c['id'], 'p': r6(c['p']),
                 'pRaw': r6(c['pRaw']), 'joined': c['joined']}
            if 'pModel' in c:
                d['pModel'] = r6(c['pModel'])
            if c.get('biased'):
                d['biased'] = True
            cl.append(d)
        st = {'context': list(context), 'allowedMass': r6(r['allowedMass']), 'cands': cl}
        if on:
            st['bias'] = r.get('bias')
            dg = r.get('diag')
            print('step %d: %s' % (len(out_steps), ('forced ' + st['bias']['token'] + ' rankRaw=%d pRaw=%.6g pModel=%.6g rankMasked=%d p=%.6g dropped=%d' % (
                dg['rankRaw'], dg['pRaw'], dg['pModel'], dg['rankMasked'], dg['p'], dg['dropped'])) if dg else
                'unforced pick %s p=%.6g' % (cl[0]['token'], cl[0]['p'])), 'allowedMass=%.6g' % r['allowedMass'])
        out_steps.append(st)
        context = context + [r['cands'][0]['token']]
        picks.append(r['cands'][0]['token'])
    doc = {
        'version': 1, 'model': MODEL_ID, 'revision': lm.revision, 'dtype': 'float32', 'mode': 'strict',
        'tagline': run['tagline'], 'prompt': run['prompt'], 'retrieved': run['retrieved'],
        'steps': out_steps, 'text': ' '.join([run['tagline']] + picks)}
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(json.dumps(doc, sort_keys=True, ensure_ascii=False, separators=(',', ':')) + '\n')
    print('wrote', OUT, '|', doc['text'])


if __name__ == '__main__':
    main()
