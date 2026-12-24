// Magic-byte sniffing for uploads. Decides by the first bytes, never by the declared type.
export const MAX_VIDEO = 52_428_800; // 50 MB
export const VIDEO_SLACK = 1_048_576; // multipart overhead allowed on top of the cap (Content-Length check)

export type VideoKind = { ext: 'mp4' | 'webm'; mime: 'video/mp4' | 'video/webm' };

/** MP4: "ftyp" at bytes 4..8 (box size >= 8). WebM/Matroska: EBML header 1A 45 DF A3. */
export function sniffVideo(b: Uint8Array): VideoKind | null {
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return { ext: 'mp4', mime: 'video/mp4' };
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: 'webm', mime: 'video/webm' };
  return null;
}
