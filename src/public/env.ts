// Public-route env/context types (bindings come from src/server/index.ts).
import type { Env as ServerEnv } from '../server/index.ts';
export type Env = ServerEnv;
export type Ctx = { request: Request; env: Env; params: Record<string, string | string[] | undefined>; waitUntil(p: Promise<unknown>): void };
