// TEST-ONLY Worker for predict-wrangler.spec.ts: the real handlePredict with a stub model and a local D1.
import { handlePredict } from '../../src/lm/predict.ts';
import { createDoc } from '../../src/server/docs.ts';
import type { D1Like } from '../../src/server/types.ts';

type Env = { DB: D1Like; PREDICT_ENABLED: string; DOCS_TIMEOUT_MS: string };

/** User turn of every model call (the last message), in order. */
const prompts: string[] = [];
const WORDS = ['and', 'with', 'for', 'to', 'in', 'of', 'the', 'on', 'by', 'at'];
const AI = {
  async run(_model: string, input: Record<string, unknown>) {
    prompts.push((input.messages as { content: string }[]).at(-1)!.content);
    return { response: { words: WORDS, endings: [] } };
  },
};

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    const path = new URL(request.url).pathname;
    if (path === '/__test/prompts') return Response.json(prompts);
    if (path === '/__test/docs') return Response.json(await createDoc(env.DB, await request.json(), 'test', Date.now()));
    if (path === '/__test/usage') {
      return Response.json({
        daily: (await env.DB.prepare('SELECT * FROM usage_daily').all()).results,
        visitors: (await env.DB.prepare('SELECT n FROM usage_visitors ORDER BY n').all()).results,
      });
    }
    // wrangler dev decides CF-Connecting-IP itself, so the test names its visitors in a header of its own.
    const req = new Request(request);
    req.headers.set('CF-Connecting-IP', request.headers.get('X-Test-IP') ?? '203.0.113.200');
    const { DB, ...rest } = env;
    // Without D1 the response cache is off too, so the model is asked and the two prompts can be compared.
    const noDb = request.headers.has('X-Test-No-DB');
    return handlePredict(req, { ...rest, AI, ...(noDb ? {} : { DB }) }, { waitUntil: (p) => ctx.waitUntil(p), ...(noDb ? { cache: null } : {}) });
  },
};
