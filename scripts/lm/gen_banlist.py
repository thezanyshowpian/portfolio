"""Regenerate the hashed banlist in src/lm/config.json from the PLAIN list, which lives outside the published repo.

    python3 -I scripts/lm/gen_banlist.py [path/to/banlist-plain.json]   (or env LM_BANLIST_PLAIN)
    default: <first ancestor>/project/lm-eval/banlist-plain.json (or env LM_PLAIN_DIR)   ({"words":[...],"stems":[...]}, lowercase [a-z0-9])
then:  node --experimental-strip-types scripts/lm/gen-data.ts   (refresh src/lm/data/config.ts)
       python3 -I scripts/lm/gen_fixtures.py                    (refresh fixtures; leaky cases go to project/lm-eval/guard-plain.json)

Scheme (spec hero-lm 4.1): hash = ban_hash(word) = two salted FNV-1a 32-bit lanes, 16 hex chars. config.banlist holds
  wordHashes   hash(word) for each banned word
  stemHashes   hash(stem) for each stem; stemLens = sorted distinct stem lengths (matcher hashes every substring of those lengths)
  prefixHashes hash(prefix) for every prefix of a banned word with len >= prefixMin (partial-word guard)
The script then re-checks, in a fresh interpreter, that the hashed matcher equals a plain-set reference matcher on the
whole grounding vocabulary, every 1-4 letter string and a pool of affixed forms (no false bans, no misses), and aborts otherwise.
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(os.path.dirname(HERE))
CFG = os.path.join(SITE, 'src', 'lm', 'config.json')
DEFAULT_SALT = 'lmg1:'


def plain_path(argv):
    args = [a for a in argv[1:] if not a.startswith('--')]
    if args:
        return args[0]
    if os.environ.get('LM_BANLIST_PLAIN'):
        return os.environ['LM_BANLIST_PLAIN']
    sys.path.insert(0, HERE)
    import lmcore as L
    d = L.plain_dir()
    if d is None:
        sys.exit('no plain banlist: pass a path, or set LM_BANLIST_PLAIN / LM_PLAIN_DIR')
    return os.path.join(d, 'banlist-plain.json')


def load_plain(path):
    with open(path, encoding='utf-8') as f:
        p = json.load(f)
    return sorted(set(p['words'])), sorted(set(p['stems']))


def regen(path):
    sys.path.insert(0, HERE)
    import lmcore as L
    words, stems = load_plain(path)
    with open(CFG, encoding='utf-8') as f:
        cfg = json.load(f)
    old = cfg['banlist']
    salt = old.get('salt', DEFAULT_SALT)
    pm = old['prefixMin']
    prefixes = {w[:i] for w in words for i in range(pm, len(w) + 1)}
    cfg['banlist'] = {
        'scheme': 'fnv1a32x2',
        'salt': salt,
        'wordHashes': sorted(L.ban_hash(w, salt) for w in words),
        'stemHashes': sorted(L.ban_hash(s, salt) for s in stems),
        'stemLens': sorted({len(s) for s in stems}),
        'prefixHashes': sorted(L.ban_hash(p, salt) for p in prefixes),
        'suffixes': old['suffixes'],
        'prefixMin': pm,
    }
    with open(CFG, 'w', encoding='utf-8') as f:
        f.write(json.dumps(cfg, indent=1, ensure_ascii=True))
    print('wrote banlist: %d words, %d stems (lens %s), %d prefixes' % (
        len(words), len(stems), cfg['banlist']['stemLens'], len(prefixes)))


def ref_banned(word, W, S, suffixes, pm, safe=None):
    """Plain-set reference of spec 4 isBanned (independent of the hashed matcher)."""
    if word in W:
        return True
    for suf in suffixes:
        if len(word) > len(suf) and word.endswith(suf) and word[:len(word) - len(suf)] in W:
            return True
    if any(s in word for s in S):
        return True
    if safe is not None and len(word) >= pm and any(w.startswith(word) for w in W) and not any(x.startswith(word) for x in safe):
        return True
    return False


def verify(path):
    import itertools
    import lmcore as L
    words, stems = load_plain(path)
    W, S = frozenset(words), tuple(stems)
    suf, pm = L.CONFIG['banlist']['suffixes'], L.CONFIG['banlist']['prefixMin']
    with open(os.path.join(SITE, 'public', 'lm', 'index.json'), encoding='utf-8') as f:
        vocab = json.load(f)['vocab']
    with open(os.path.join(SITE, 'public', 'lm', 'default-tagline.json'), encoding='utf-8') as f:
        tag = L.words(json.dumps(json.load(f)))
    pool = set(vocab) | set(L.FUNCTION_WORDS) | set(tag)
    base = set(words) | set(stems)
    for w in list(base):
        for a in ('', 's', 'ed', 'ing', 'y', 'ers', 'x', 'er', 'es', 'ly'):
            pool.add(w + a)
            pool.add('x' + w + a)
            pool.add(w[:-1] + a)
            for i in range(1, len(w)):
                pool.add(w[:i])
                pool.add(w[:i] + 'a' + w[i:])
    letters = 'abcdefghijklmnopqrstuvwxyz'
    for n in range(1, 5):
        for t in itertools.product(letters, repeat=n):
            pool.add(''.join(t))
    safe = L.safe_vocab(vocab)
    bad = []
    for w in pool:
        if not w:
            continue
        for sv, sref in ((None, None), (safe, safe)):
            if L.is_banned(w, sv) != ref_banned(w, W, S, suf, pm, sref):
                bad.append((w, sv is not None))
    # false-ban report on real vocabulary: any vocab/default-tagline word the hashed list bans (must be a true ban)
    collide = sorted(w for w in (set(vocab) | set(tag)) if L.is_banned(w) != ref_banned(w, W, S, suf, pm))
    if bad or collide:
        print('VERIFY FAIL: %d mismatches, %d vocab collisions' % (len(bad), len(collide)), file=sys.stderr)
        print('first mismatches:', bad[:5], file=sys.stderr)
        sys.exit(1)
    banned_vocab = sum(1 for w in vocab if ref_banned(w, W, S, suf, pm))
    print('verify ok: %d strings compared, hashed == reference (0 false bans, 0 misses); %d vocab words banned by the true list'
          % (len(pool), banned_vocab))


if __name__ == '__main__':
    p = plain_path(sys.argv)
    if '--verify' in sys.argv:
        sys.path.insert(0, HERE)
        verify(p)
    else:
        regen(p)
        sys.exit(subprocess.call([sys.executable, '-I', os.path.abspath(__file__), p, '--verify']))
