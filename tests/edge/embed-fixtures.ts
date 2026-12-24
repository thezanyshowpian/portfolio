// Tiny valid-header MP4/WebM fixtures for the embed specs (not decodable, only sniffable).
/** A few KB: valid ftyp header (MP4) or EBML magic (WebM) + a byte pattern so ranges can be checked exactly. */
export function fixture(kind: 'mp4' | 'webm', size = 4096): Buffer {
  const head = kind === 'mp4' ? Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]) : Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0x42, 0xf7, 0x81, 1, 0, 0, 0]);
  const b = Buffer.alloc(size);
  head.copy(b);
  for (let i = head.length; i < size; i++) b[i] = (i * 7 + 3) % 251;
  return b;
}

