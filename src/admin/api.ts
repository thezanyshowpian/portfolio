// Thin fetch wrapper for /api/admin/* with plain-wording error messages.
export class ApiError extends Error {
  status: number;
  code: string;
  detail?: string;
  currentVersion?: number;
  constructor(status: number, code: string, detail?: string, currentVersion?: number) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.currentVersion = currentVersion;
  }
}

async function parse(r: Response): Promise<unknown> {
  const text = await r.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!r.ok) {
    const b = (body ?? {}) as { error?: string; detail?: string; current_version?: number };
    throw new ApiError(r.status, b.error ?? `http_${r.status}`, b.detail, b.current_version);
  }
  return body;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  } else if (method !== 'GET' && method !== 'DELETE') {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    init.body = '{}';
  }
  let r: Response;
  try {
    r = await fetch(`/api/admin${path}`, init);
  } catch {
    throw new ApiError(0, 'network');
  }
  return (await parse(r)) as T;
}

export async function upload(form: FormData): Promise<{ id: number; r2_key: string; url: string; width: number; height: number }> {
  let r: Response;
  try {
    r = await fetch('/api/admin/assets', { method: 'POST', body: form, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network');
  }
  return (await parse(r)) as never;
}

/** POST of a multipart form to /api/admin<path> (upload() is the images route). */
export async function postForm<T>(path: string, form: FormData): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/admin${path}`, { method: 'POST', body: form, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network');
  }
  return (await parse(r)) as T;
}

/** Upload with progress (XHR: fetch cannot report upload progress). Same endpoint, auth and errors as upload(). */
export function uploadWithProgress(form: FormData, onProgress: (loaded: number, total: number) => void): Promise<{ id: number; r2_key: string; url: string; width: number; height: number; mime?: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/admin/assets');
    x.withCredentials = true;
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total);
    x.onerror = x.ontimeout = () => reject(new ApiError(0, 'network'));
    x.onload = () => {
      let body: { error?: string; detail?: string } | null = null;
      try {
        body = x.responseText ? JSON.parse(x.responseText) : null;
      } catch {
        body = null;
      }
      if (x.status >= 200 && x.status < 300) resolve(body as never);
      else reject(new ApiError(x.status, body?.error ?? `http_${x.status}`, body?.detail));
    };
    x.send(form);
  });
}

/** Plain-wording message for an error thrown by api() or upload(). */
export function describe(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong in the page. Reload and try again.';
  const d = e.detail ? ` (${e.detail})` : '';
  switch (e.code) {
    case 'network':
      return 'Could not reach the server. Check your connection and try again.';
    case 'unauthorized':
      return 'You are not signed in, or your session expired. Reload this page to sign in again.';
    case 'admin_disabled':
      return 'Admin is switched off because ACCESS_TEAM_DOMAIN and ACCESS_AUD are not set in wrangler.toml.';
    case 'bad_origin':
      return 'The server refused the request because it came from a different origin. Reload the page and try again.';
    case 'version_conflict':
      return `This post was changed somewhere else (it is now version ${e.currentVersion ?? '?'}). Your text is still in the editor. Copy it if you need it, then use "Load latest version".`;
    case 'slug_taken':
      return 'That slug is already used by another post. Pick a different slug.';
    case 'unsafe_html':
      return `The server refused the HTML${d}. Remove that part of the text and save again.`;
    case 'too_large':
      return `That is too large${d}.`;
    case 'invalid':
      return e.detail ? `Not accepted: ${e.detail}.` : 'The server did not accept the data.';
    case 'r2_unavailable':
      return 'Image storage (R2) is not set up yet, so uploads are off. See the Admin section of the README.';
    case 'db_unavailable':
      return 'The database (D1 binding DB) is not connected, so nothing can be saved or listed.';
    case 'preview_unavailable':
      return 'Preview links are off because the PREVIEW_SECRET secret is not set.';
    case 'author_in_use':
      return 'That author is still on some posts. Remove them from those posts first.';
    case 'already_trashed':
      return 'That post is already in the trash.';
    case 'not_trashed':
      return 'That post is not in the trash.';
    case 'trashed':
      return 'That post is in the trash. Restore it from the trash before publishing.';
    case 'not_found':
      return 'That item no longer exists.';
    case 'unsupported_media_type':
      return `The server refused the request format${d}.`;
    default:
      return `The server returned an error (${e.status} ${e.code}). Try again.`;
  }
}
