// Thin Pages adapter: logic in src/public. Serves /resume.pdf.
import { handleResume } from '../src/public/resume.ts';
export const onRequest = (ctx: Parameters<typeof handleResume>[0]): Promise<Response> => handleResume(ctx);
