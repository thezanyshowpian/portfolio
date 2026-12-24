// Browser-side video helpers: read size from metadata, grab the first frame as a WebP poster.
import { fitSize, MAX_BYTES } from './image.ts';

export const MAX_VIDEO_BYTES = 52_428_800; // 50 MB, same as the server cap
export type Probe = { width: number; height: number; duration: number };

function load(file: File): Promise<{ v: HTMLVideoElement; url: string }> {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    const done = (ok: boolean) => {
      v.onloadedmetadata = v.onerror = null;
      clearTimeout(t);
      if (ok) res({ v, url });
      else {
        URL.revokeObjectURL(url);
        rej(new Error('That video could not be read. Use a standard MP4 (H.264) or WebM file.'));
      }
    };
    const t = setTimeout(() => done(false), 15000);
    v.onloadedmetadata = () => done(true);
    v.onerror = () => done(false);
    v.src = url;
  });
}

/** Width, height and duration from the file's metadata. Rejects when the browser cannot decode it. */
export async function probeVideo(file: File): Promise<Probe> {
  const { v, url } = await load(file);
  try {
    const width = v.videoWidth, height = v.videoHeight;
    if (!width || !height) throw new Error('That video has no picture track.');
    return { width, height, duration: Number.isFinite(v.duration) ? v.duration : 0 };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** First frame as a WebP (long edge <= 1600, <= 1.5 MB). null whenever anything fails: the video is then inserted without a poster. */
export async function posterFromVideo(file: File): Promise<{ blob: Blob; width: number; height: number } | null> {
  let loaded: { v: HTMLVideoElement; url: string };
  try {
    loaded = await load(file);
  } catch {
    return null;
  }
  const { v, url } = loaded;
  try {
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('seek timeout')), 8000);
      v.onseeked = () => { clearTimeout(t); res(); };
      v.onerror = () => { clearTimeout(t); rej(new Error('seek failed')); };
      v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
    });
    if (!v.videoWidth || !v.videoHeight) return null;
    const { width, height } = fitSize(v.videoWidth, v.videoHeight);
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, width, height);
    for (const q of [0.8, 0.65, 0.5]) {
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', q));
      if (!blob || blob.type !== 'image/webp') return null;
      if (blob.size <= MAX_BYTES) return { blob, width, height };
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
