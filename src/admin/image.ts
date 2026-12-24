// Browser-side image resize: decode, scale so the long edge is at most 1600 px, encode as WebP.
export const MAX_EDGE = 1600;
export const MAX_BYTES = 1_500_000;

export type Resized = { blob: Blob; width: number; height: number };

export function fitSize(w: number, h: number, max = MAX_EDGE): { width: number; height: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

function toBlob(c: HTMLCanvasElement, q: number): Promise<Blob | null> {
  return new Promise((res) => c.toBlob(res, 'image/webp', q));
}

export async function resizeToWebp(file: File): Promise<Resized> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error('That file could not be read as an image.');
  }
  const { width, height } = fitSize(bmp.width, bmp.height);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('This browser cannot resize images.');
  ctx.drawImage(bmp, 0, 0, width, height);
  bmp.close();
  for (const q of [0.82, 0.7, 0.55]) {
    const blob = await toBlob(c, q);
    if (!blob || blob.type !== 'image/webp') throw new Error('This browser cannot encode WebP. Use a recent Chrome, Edge or Firefox.');
    if (blob.size <= MAX_BYTES) return { blob, width, height };
  }
  throw new Error('The image is still over 1.5 MB after resizing. Use a smaller picture.');
}
