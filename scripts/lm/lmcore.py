"""Python port of src/lm/{text,bm25,guard}.ts (spec hero-lm 2-4). Stdlib only. Must match the TS byte for byte in behaviour."""
import json
import math
import os
import re
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(os.path.dirname(HERE))
with open(os.path.join(SITE, 'src', 'lm', 'config.json'), encoding='utf-8') as _f:
    CONFIG = json.load(_f)

def plain_dir():
    """Local-only folder holding the plain banlist + leaky test cases (outer repo, never published), or None.
    Override with env LM_PLAIN_DIR; otherwise the first <ancestor>/project/lm-eval above this checkout."""
    d = os.environ.get('LM_PLAIN_DIR')
    if d:
        return d if os.path.isdir(d) else None
    cur = SITE
    for _ in range(6):
        cand = os.path.join(cur, 'project', 'lm-eval')
        if os.path.isdir(cand):
            return cand
        cur = os.path.dirname(cur)
    return None


REJECT = object()  # advance() reject sentinel; None is the boundary state

# JS \s / String.trim() whitespace set (Python's \s differs, e.g. \x85, \x1c-\x1f).
_WS = ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
_WSC = '[' + _WS.replace('\n', '\\n').replace('\t', '\\t').replace('\v', '\\v').replace('\f', '\\f').replace('\r', '\\r') + ']'
_RUN = re.compile(_WSC + '+')
_BLANK = re.compile('\n' + _WSC + '*\n')
_WORD = re.compile('[a-z0-9]+')
_STOP = frozenset(CONFIG['bm25']['stopwords'])


def js_trim(s):
    return s.strip(_WS)


def _quotes(s):
    s = unicodedata.normalize('NFKC', s)
    for a in '\u2019\u2018\u02bc':
        s = s.replace(a, "'")
    for a in '\u201c\u201d':
        s = s.replace(a, '"')
    for a in '\u2013\u2014':
        s = s.replace(a, '-')
    return s


def normalise(s):
    return _quotes(s).lower()


def words(s):
    return _WORD.findall(normalise(s))


def terms(s, stop=_STOP):
    return [w for w in words(s) if w not in stop]


# ---- chunking / bm25 ----
def chunk_doc(file, text):
    stem = re.sub(r'\.[^.]*$', '', re.sub(r'^.*[\\/]', '', file))
    blocks = [js_trim(b) for b in _BLANK.split(text)]
    return [{'id': '%s#%d' % (stem, n), 'text': b} for n, b in enumerate([b for b in blocks if b])]


def overlong(chunks, max_words=CONFIG['chunk']['maxWords']):
    return [c['id'] for c in chunks if len(words(c['text'])) > max_words]


def build_index(chunks):
    out, df, total = [], {}, 0
    for c in chunks:
        ts = terms(c['text'])
        out.append({'id': c['id'], 'text': c['text'], 'len': len(ts)})
        total += len(ts)
        for t in set(ts):
            df[t] = df.get(t, 0) + 1
    vocab = sorted({w for c in chunks for w in words(c['text'])})
    return {
        'version': 1, 'k1': CONFIG['bm25']['k1'], 'b': CONFIG['bm25']['b'],
        'chunks': out, 'df': {k: df[k] for k in sorted(df)},
        'avgdl': (total / len(out)) if out else 0, 'N': len(out), 'vocab': vocab,
    }


_tf_cache = {}


def _tfs(index):
    key = id(index)
    hit = _tf_cache.get(key)
    if hit is not None and hit[0] is index:
        return hit[1]
    res = []
    for c in index['chunks']:
        m = {}
        for t in terms(c['text']):
            m[t] = m.get(t, 0) + 1
        res.append(m)
    _tf_cache[key] = (index, res)
    return res


def search(index, query, k):
    q = sorted(set(terms(query)))
    tf = _tfs(index)
    k1, b, avgdl, N, df = index['k1'], index['b'], index['avgdl'], index['N'], index['df']
    hits = []
    for i, c in enumerate(index['chunks']):
        norm = k1 * (1 - b + ((b * c['len']) / avgdl if avgdl > 0 else 0))
        score = 0.0
        for t in q:
            n = df.get(t, 0)
            if n == 0:
                continue
            f = tf[i].get(t, 0)
            if f == 0:
                continue
            idf = math.log(1 + (N - n + 0.5) / (n + 0.5))
            score += (idf * (f * (k1 + 1))) / (f + norm)
        if score > 0:
            hits.append((score, i, c['id']))
    hits.sort(key=lambda h: (-h[0], h[1]))
    return [{'id': h[2], 'score': h[0]} for h in hits[:k]]


def retrieve(index, query):
    k = CONFIG['retrieval']['k']
    hits = search(index, query, k) or search(index, CONFIG['retrieval']['fallbackQuery'], k)
    if not hits:
        return index['chunks'][:k]
    by_id = {c['id']: c for c in index['chunks']}
    return [by_id[h['id']] for h in hits]


# ---- guard ----
_BAN = CONFIG['banlist']
_BAN_SALT = _BAN.get('salt', '')
_BANNED_WORDS = frozenset(_BAN.get('wordHashes', ()))
_BANNED_STEMS = frozenset(_BAN.get('stemHashes', ()))
_STEM_LENS = tuple(_BAN.get('stemLens', ()))
_BANNED_PREFIXES = frozenset(_BAN.get('prefixHashes', ()))


def ban_hash(word, salt=_BAN_SALT):
    """Sync 64-bit-ish word hash: two salted FNV-1a 32-bit lanes, 16 lowercase hex chars. Mirrors src/lm/hash.ts."""
    t = salt + word
    h1, h2 = 0x811C9DC5, 0x2F0B4A73
    for ch in t:
        c = ord(ch)
        h1 = ((h1 ^ c) * 0x01000193) & 0xFFFFFFFF
        h2 = ((h2 ^ c) * 0x01000193) & 0xFFFFFFFF
    return '%08x%08x' % (h1, h2)


def has_stem(s):
    """True if any banned stem occurs as a substring of s (hash-based)."""
    for n in _STEM_LENS:
        for i in range(0, len(s) - n + 1):
            if ban_hash(s[i:i + n]) in _BANNED_STEMS:
                return True
    return False
_INJ = [re.compile(s, re.I) for s in CONFIG['sanitiser']['injection']]
_CHARSET = re.compile(CONFIG['sanitiser']['charset'])
_PREFIX_CACHE = {}


def prefixes_of(s):
    hit = _PREFIX_CACHE.get(id(s))
    if hit is not None and hit[0] is s:
        return hit[1]
    p = {w[:i] for w in s for i in range(1, len(w) + 1)}
    _PREFIX_CACHE[id(s)] = (s, p)
    return p


def is_banned(word, safe=None):
    if ban_hash(word) in _BANNED_WORDS:
        return True
    for suf in _BAN['suffixes']:
        if len(word) > len(suf) and word.endswith(suf) and ban_hash(word[:len(word) - len(suf)]) in _BANNED_WORDS:
            return True
    if has_stem(word):
        return True
    if safe is not None and len(word) >= _BAN['prefixMin'] and ban_hash(word) in _BANNED_PREFIXES and word not in prefixes_of(safe):
        return True
    return False


def sanitise(text_in):
    text = js_trim(_RUN.sub(' ', _quotes(text_in)))
    if text == '':
        return {'ok': False, 'reason': 'empty'}
    if len(text) > CONFIG['sanitiser']['maxLen']:
        return {'ok': False, 'reason': 'length'}
    if not _CHARSET.search(text):
        return {'ok': False, 'reason': 'charset'}
    if any(r.search(text) for r in _INJ):
        return {'ok': False, 'reason': 'injection'}
    if any(is_banned(w) for w in words(text)):
        return {'ok': False, 'reason': 'banned'}
    return {'ok': True, 'text': text}


FUNCTION_WORDS = frozenset(CONFIG['grounding']['functionWords'])
_PUNCT = CONFIG['grounding']['punct']


def grounding_vocab(chunk_texts):
    s = set(FUNCTION_WORDS)
    for t in chunk_texts:
        s.update(words(t))
    return s


def safe_vocab(vocab):
    s = set(FUNCTION_WORDS)
    s.update(vocab)
    return s


def advance(state, piece, W):
    pre = prefixes_of(W)
    partial = state
    for ch in piece:
        if ch in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789':
            if partial is None:
                return REJECT
            partial += ch.lower()
            if partial not in pre:
                return REJECT
        elif ch == ' ' or ch in _PUNCT:
            if partial is not None and partial != '' and partial not in W:
                return REJECT
            partial = ''
        else:
            return REJECT
    return partial


_ENDS_ALNUM = re.compile(r'[A-Za-z0-9]\Z')


def allowed_token(state, piece, W, safe, strict, special=False):
    if special or js_trim(piece) == '' or '\n' in piece or '\r' in piece or '<|' in piece or '|>' in piece:
        return False
    joined = (state or '') + piece
    ws = words(joined)
    partial_end = bool(_ENDS_ALNUM.search(normalise(joined)))
    for i, w in enumerate(ws):
        last = i == len(ws) - 1 and partial_end
        if is_banned(w, safe if last else None):
            return False
    if strict:
        # whole-word rule (spec 4, ruling 19.4)
        if state is not None and state != '' and re.match(r'[A-Za-z0-9]', piece):
            return False
        end = advance(state, piece, W)
        if end is REJECT:
            return False
        if end is not None and end != '' and end not in W:
            return False
    return True
