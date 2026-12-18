// Thin Pages adapter. Nothing else may live in functions/ (every file becomes a route).
import { handlePredict } from '../../src/lm/predict.ts';

type Ctx = {
  request: Request;
  env: Parameters<typeof handlePredict>[1];
  waitUntil(p: Promise<unknown>): void;
};

export const onRequest = (ctx: Ctx): Promise<Response> =>
  handlePredict(ctx.request, ctx.env, { waitUntil: ctx.waitUntil.bind(ctx) });
