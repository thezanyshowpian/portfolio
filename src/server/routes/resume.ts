// /api/admin/resume: the uploaded résumé versions. GET state; POST upload (multipart, field `file`); POST /reset;
// POST /:id/restore; GET /:id/file. Every write answers with the new state.
import { HttpError, err, json, num, type RouteCtx } from '../http.ts';
import { MAX_RESUME, MULTIPART_SLACK, resetResume, restoreResume, resumeState, uploadResume, versionFile } from '../resume.ts';

export async function handleResumeAdmin({ req, env, db, seg, method, actor, now }: RouteCtx): Promise<Response> {
  const bucket = env.ASSETS_BUCKET;
  if (seg.length === 1 && method === 'GET') return json(200, await resumeState(db, bucket));
  if (seg.length === 1 && method === 'POST') {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_RESUME + MULTIPART_SLACK) throw new HttpError(413, 'too_large', 'the file is over 5 MB');
    const form = await req.formData().catch(() => {
      throw new HttpError(422, 'invalid', 'could not read multipart body');
    });
    const file = form.get('file');
    if (!file || typeof file === 'string') throw new HttpError(422, 'invalid', 'file is required');
    await uploadResume(db, bucket, file, actor, now);
    return json(201, await resumeState(db, bucket));
  }
  if (seg.length === 2 && seg[1] === 'reset' && method === 'POST') {
    await resetResume(db, actor, now);
    return json(200, await resumeState(db, bucket));
  }
  const id = num(seg[1]);
  if (id !== null && seg.length === 3 && seg[2] === 'restore' && method === 'POST') {
    await restoreResume(db, bucket, id, actor, now);
    return json(200, await resumeState(db, bucket));
  }
  if (id !== null && seg.length === 3 && seg[2] === 'file' && method === 'GET') return versionFile(db, bucket, id);
  return err(404, 'not_found');
}
