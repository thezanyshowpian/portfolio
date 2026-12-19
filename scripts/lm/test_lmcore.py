"""Python side checks. Run: python3 -I scripts/lm/test_lmcore.py"""
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lmcore as L  # noqa: E402

FIX = os.path.join(L.SITE, 'src', 'lm', 'fixtures')
fails = []


def check(cond, msg):
    if not cond:
        fails.append(msg)


def load(n):
    with open(os.path.join(FIX, n), encoding='utf-8') as f:
        return json.load(f)


def guard_cases(g, label, enforce_min):
    W = L.grounding_vocab(g['W_texts'])
    safe = L.safe_vocab(g['safe_vocab'])
    if enforce_min:
        check(len(g['sanitise']) >= 40 and len(g['isBanned']) >= 60 and len(g['advance']) >= 80, 'guard fixture too small')
    for c in g['sanitise']:
        check(L.sanitise(c['input']) == c['out'], '%s sanitise %r' % (label, c['input']))
    for c in g['isBanned']:
        check(L.is_banned(c['word'], safe if c['safe'] else None) == c['out'], '%s isBanned %r' % (label, c['word']))
    for c in g['advance']:
        a = L.advance(c['state'], c['piece'], W)
        k = (c['state'], c['piece'])
        check((False if a is L.REJECT else a) == c['advance'], '%s advance %r' % (label, k))
        check(L.allowed_token(c['state'], c['piece'], W, safe, True) == c['strict'], '%s strict %r' % (label, k))
        check(L.allowed_token(c['state'], c['piece'], W, safe, False) == c['lenient'], '%s lenient %r' % (label, k))
    for c in g['special']:
        check(L.allowed_token(c['state'], c['piece'], W, safe, False, c['special']) == c['out'], label + ' special')


def main():
    b, g = load('bm25.json'), load('guard.json')
    cs = []
    for d in b['docs']:
        cs += L.chunk_doc(d['file'], d['text'])
    idx = L.build_index(cs)
    check(idx == b['index'], 'index differs from fixture')
    check(len(b['queries']) >= 20, 'too few bm25 queries')
    for q in b['queries']:
        h = L.search(idx, q['q'], q['k'])
        check([x['id'] for x in h] == [x['id'] for x in q['hits']], 'ids %r' % q['q'])
        check(all(abs(x['score'] - y['score']) <= 1e-9 for x, y in zip(h, q['hits'])), 'scores %r' % q['q'])
    for r in b['retrieve']:
        check([c['id'] for c in L.retrieve(idx, r['q'])] == r['ids'], 'retrieve %r' % r['q'])
    guard_cases(g, 'fixture', True)
    plain_n = 0
    pd = L.plain_dir()
    pp = os.path.join(pd, 'guard-plain.json') if pd else None
    if pp and os.path.exists(pp):  # leaky cases live outside the published repo
        with open(pp, encoding='utf-8') as f:
            gp = json.load(f)
        guard_cases(gp, 'plain', False)
        plain_n = len(gp['isBanned'])
    W = L.grounding_vocab(g['W_texts'])
    safe = L.safe_vocab(g['safe_vocab'])
    # hash scheme: cross-language vectors + shape (same vectors as src/lm/core.check.ts)
    check([L.ban_hash('python', 'lmg1:'), L.ban_hash('a', 'lmg1:'), L.ban_hash('', 'lmg1:')] ==
          ['8d4ededa76ca5734', '9bc24333e574c289', '6a8c3b80d9da2c92'], 'ban_hash vectors')
    bl = L.CONFIG['banlist']
    check(len(bl['wordHashes']) >= 20 and len(bl['stemHashes']) >= 5 and len(bl['prefixHashes']) >= len(bl['wordHashes']), 'banlist hashes missing')
    check(all(len(h) == 16 and all(c in '0123456789abcdef' for c in h) for k in ('wordHashes', 'stemHashes', 'prefixHashes') for h in bl[k]), 'hash shape')
    check(bl['stemLens'] == sorted(set(bl['stemLens'])), 'stemLens sorted unique')
    # collision check: no false bans on any non-banned vocabulary
    with open(os.path.join(L.SITE, 'public', 'lm', 'index.json'), encoding='utf-8') as f:
        vocab = json.load(f)['vocab']
    with open(os.path.join(L.SITE, 'public', 'lm', 'default-tagline.json'), encoding='utf-8') as f:
        tag = L.words(f.read())
    pool = set(vocab) | set(L.FUNCTION_WORDS) | set(g['safe_vocab']) | set(tag) | {c['word'] for c in g['isBanned'] if not c['out']}
    hit = sorted(w for w in pool if L.is_banned(w))
    check(not hit, 'hashed banlist collides with vocabulary words: %r' % hit[:5])
    check([L.is_banned('sal' + 'ary'), L.is_banned('sal' + 'arys'), L.is_banned('sal' + 'ar'), L.is_banned('sala'),
           L.is_banned('sala', {'x'}), L.is_banned('sala', {'salad'})] == [True, True, False, False, True, False], 'banned vs near-miss')
    # sanity: spec behaviours
    check(L.advance(None, 'x', W) is L.REJECT, 'null state must reject a letter')
    check(L.advance(None, ' python', W) == 'python', 'null state + space boundary')
    check(L.advance('', '\n', W) is L.REJECT, 'newline rejects')
    check(L.sanitise('') == {'ok': False, 'reason': 'empty'}, 'empty')
    # spec behaviours: whole-word rule (ruling 19.4)
    check(L.allowed_token('', ' math', W, safe, True) is False, 'prefix-only stop rejected')
    check(L.allowed_token('', ' mathematics', W, safe, True) is True, 'whole word accepted')
    check(L.allowed_token('python', 's', W, safe, True) is False, 'extending finished word rejected')
    check(L.allowed_token('', 'learn', W, safe, True) is True, 'letter after punctuation boundary ok')
    check(L.allowed_token('c', '++', W, safe, True) is True, 'complete word then punct ok')
    check(L.allowed_token('', ' math', W, safe, False) is True, 'lenient unchanged')
    # optional: real index
    ip = os.path.join(L.SITE, 'public', 'lm', 'index.json')
    docs = sorted(glob.glob(os.path.join(L.SITE, 'content', 'docs', '*.txt')))
    if os.path.exists(ip) and docs:
        cs = []
        for p in docs:
            with open(p, encoding='utf-8') as f:
                cs += L.chunk_doc(os.path.basename(p), f.read().replace('\r\n', '\n'))
        with open(ip, encoding='utf-8') as f:
            check(L.build_index(cs) == json.load(f), 'public/lm/index.json differs from Python build')
    if fails:
        print('FAIL (%d)' % len(fails))
        for m in fails[:30]:
            print(' -', m)
        sys.exit(1)
    print('lmcore ok: %d bm25 queries, %d sanitise, %d isBanned, %d advance/allowed, plain cases %s' % (
        len(b['queries']), len(g['sanitise']), len(g['isBanned']), len(g['advance']), plain_n or 'skipped (file absent)'))


main()
