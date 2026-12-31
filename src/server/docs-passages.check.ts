// node src/server/docs-passages.check.ts
import assert from 'node:assert/strict';
import { MAX_PASSAGE_CHARS, MAX_PASSAGE_WORDS, splitPassages } from './docs-passages.ts';
import { seedDocs } from './docs.ts';
import { chunkDoc } from '../lm/bm25.ts';
import { words } from '../lm/text.ts';

const texts = (s: string) => splitPassages(s).map((p) => p.text);
assert.deepEqual(texts('a b\r\n\r\n  c d \n\n\n\n'), ['a b', 'c d']);
assert.deepEqual(texts('   '), []);

// over-long block: cut at sentence ends, nothing lost, every passage inside both limits
const sentence = (i: number) => `Sentence ${i} talks about training small models and testing them well.`;
const long = Array.from({ length: 40 }, (_, i) => sentence(i)).join(' ');
const cut = splitPassages(long);
assert.ok(cut.length > 1);
assert.ok(cut.every((p) => p.words <= MAX_PASSAGE_WORDS && p.text.length <= MAX_PASSAGE_CHARS && p.text.endsWith('.')));
assert.equal(cut.map((p) => p.text).join(' '), long);

// no sentence ends: line breaks, then spaces, then raw length (scripts that words() cannot count)
for (const s of [Array(400).fill('bullet').join('\n'), Array(400).fill('word').join(' '), 'x'.repeat(5000), '漢字の文章'.repeat(1000)]) {
  const p = splitPassages(s);
  assert.ok(p.length > 1 && p.every((x) => x.words <= MAX_PASSAGE_WORDS && x.text.length <= MAX_PASSAGE_CHARS), s.slice(0, 12));
  assert.equal(words(p.map((x) => x.text).join(' ')).join(''), words(s).join(''));
}

// the seeded documents split into exactly the passages the bundled index has
const seeded = seedDocs();
assert.deepEqual(seeded.map((d) => d.title), ['about', 'resume']);
for (const d of seeded) assert.deepEqual(texts(d.text), chunkDoc(d.title, d.text).map((c) => c.text), d.title);
console.log('docs-passages.check OK');
