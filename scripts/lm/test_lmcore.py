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
    W = L.grounding_vocab(g['W_texts'])
    safe = L.safe_vocab(g['safe_vocab'])
    check(len(g['sanitise']) >= 40 and len(g['isBanned']) >= 60 and len(g['advance']) >= 80, 'guard fixture too small')
    for c in g['sanitise']:
        check(L.sanitise(c['input']) == c['out'], 'sanitise %r' % c['input'])
    for c in g['isBanned']:
        check(L.is_banned(c['word'], safe if c['safe'] else None) == c['out'], 'isBanned %r' % c['word'])
    for c in g['advance']:
        a = L.advance(c['state'], c['piece'], W)
        check((False if a is L.REJECT else a) == c['advance'], 'advance %r' % ((c['state'], c['piece']),))
        check(L.allowed_token(c['state'], c['piece'], W, safe, True) == c['strict'], 'strict %r' % ((c['state'], c['piece']),))
        check(L.allowed_token(c['state'], c['piece'], W, safe, False) == c['lenient'], 'lenient %r' % ((c['state'], c['piece']),))
    for c in g['special']:
        check(L.allowed_token(c['state'], c['piece'], W, safe, False, c['special']) == c['out'], 'special')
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
    print('lmcore ok: %d bm25 queries, %d sanitise, %d isBanned, %d advance/allowed' % (
        len(b['queries']), len(g['sanitise']), len(g['isBanned']), len(g['advance'])))


main()
