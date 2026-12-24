// X (Twitter) oEmbed proxy for the editor: GET /api/admin/oembed?url=<x status url>. Spec blog.md section 10.4.
// STUB (Lead): Worker A implements. The router in admin.ts already dispatches here after authentication.
export type XOembed = { html: string; author_name?: string; author_url?: string; url?: string };

export async function handleOembed(_url: URL, _fetchImpl: typeof fetch = fetch): Promise<Response> {
  return new Response(JSON.stringify({ error: 'not_implemented' }), { status: 501, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
