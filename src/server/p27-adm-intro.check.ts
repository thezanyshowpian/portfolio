// The intro line of the subtitle section (p27): plain single line, trimmed, at most 120, absent when empty.
import assert from 'node:assert/strict';
import { checkContent } from './content-validate.ts';

const check = async (data: unknown) => (await checkContent('subtitle', { data })).data;

assert.deepEqual(await check({ subtitle: 's' }), { subtitle: 's' });
for (const blank of ['', '   ']) assert.deepEqual(await check({ subtitle: 's', intro: blank }), { subtitle: 's' }, 'blank intro leaves no key');
assert.deepEqual(await check({ subtitle: 's', intro: '  Hello <b> & "you"  ' }), { subtitle: 's', intro: 'Hello <b> & "you"' });
assert.equal(((await check({ subtitle: 's', intro: ` ${'x'.repeat(120)} ` })) as { intro: string }).intro.length, 120);
await assert.rejects(check({ subtitle: 's', intro: 'x'.repeat(121) }), { detail: 'intro line is longer than 120 characters' });
await assert.rejects(check({ subtitle: 's', intro: 'a\nb' }), { detail: 'intro line contains a line break or control character' });
await assert.rejects(check({ subtitle: 's', intro: 5 }), { status: 422 });
console.log('p27-adm-intro.check: ok');
