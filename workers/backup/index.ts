// Nightly backup Worker: cron only. No fetch handler and no route, so nothing can call it over HTTP.
import { cronTick } from '../../src/server/backup.ts';
import { purgeUsage } from '../../src/server/usage.ts';
import type { D1Like, R2Like } from '../../src/server/types.ts';

type Env = { DB: D1Like; ASSETS_BUCKET: R2Like };

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const now = Date.now();
    const r = await cronTick(env.DB, env.ASSETS_BUCKET, now);
    if (!r) return;
    // The 2-day purge of visitor data must not depend on the site having visitors.
    if (r.run.parts <= 1) await purgeUsage(env.DB, now).catch((e) => console.error('usage purge failed', e));
    console.log(`backup ${r.run.name} ${r.run.status} parts=${r.run.parts} rows=${r.run.rows} bytes=${r.run.bytes}${r.run.error ? ` error=${r.run.error}` : ''}`);
  },
};
