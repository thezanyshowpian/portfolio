// Runs before every Function: refuses on old copies of the site, and adds the security headers to every answer.
import { refuseOldCopy } from '../src/server/host.ts';
import { secure } from '../src/server/secure.ts';

type Ctx = { request: Request; env: Parameters<typeof refuseOldCopy>[1]; next(): Promise<Response> };

export const onRequest = async ({ request, env, next }: Ctx): Promise<Response> => secure((await refuseOldCopy(request, env)) ?? (await next()));
