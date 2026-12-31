// node scripts/lm/compare-docs.ts : retrieval over the seeded D1 documents against today's bundled index, over fixed
// taglines. Compares the passages (by text) and the words the answer may be grounded on. Prints every difference.
import { BUNDLED, loadDocs } from '../../src/lm/predict-docs.ts';
import { retrieve } from '../../src/lm/bm25.ts';
import { groundingVocab, sanitise } from '../../src/lm/guard.ts';
import { seed } from '../../src/server/docs.ts';
import { openTestDb } from '../../src/server/testdb.ts';

const TAGLINES = [
  'I train models that', 'I build things that', 'Mechanical engineer who', 'Mechanical engineer turned', 'I am a',
  'From gears to', 'I love math and', 'I trade markets with', 'I write compilers in', 'Voice AI for',
  'Building world models that', 'I like course', 'A coder who', 'I enjoy maths', 'Weekends spent',
  'Quant by night', 'Student at IIT', 'I solve problems', 'Data tells me', 'Learning every day',
  'I ship code that', 'Probability is my', 'Competitive programming', 'I play with LLMs',
];

const db = openTestDb();
await seed(db, 'compare', 0);
const { corpus, source } = await loadDocs(db);
if (!corpus) throw new Error('seeded documents did not load: ' + source);
let differences = 0;
for (const tagline of TAGLINES) {
  const s = sanitise(tagline);
  if (!s.ok) throw new Error(`${tagline}: refused (${s.reason})`);
  const view = (index: typeof BUNDLED) => {
    const texts = retrieve(index, s.text).map((c) => c.text);
    return JSON.stringify({ passages: texts.map((t) => t.slice(0, 40)), full: texts, vocab: [...groundingVocab(texts)].sort() });
  };
  const before = view(BUNDLED), after = view(corpus.index);
  if (before !== after) {
    differences++;
    console.log(`DIFF ${JSON.stringify(tagline)}\n  today:     ${JSON.stringify(JSON.parse(before).passages)}\n  documents: ${JSON.stringify(JSON.parse(after).passages)}`);
  }
}
console.log(`compare-docs: ${TAGLINES.length} taglines, ${corpus.index.N} passages (bundled ${BUNDLED.N}), ${differences} differences`);
