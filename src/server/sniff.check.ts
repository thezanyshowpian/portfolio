// Run: node src/server/sniff.check.ts
import assert from 'node:assert/strict';
import { MAX_VIDEO, sniffVideo } from './sniff.ts';

const mp4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
assert.deepEqual(sniffVideo(mp4), { ext: 'mp4', mime: 'video/mp4' });
assert.deepEqual(sniffVideo(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])), { ext: 'webm', mime: 'video/webm' });
assert.equal(sniffVideo(new Uint8Array(0)), null, 'empty');
assert.equal(sniffVideo(new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0])), null, 'exe');
assert.equal(sniffVideo(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), null, 'png');
assert.equal(sniffVideo(mp4.slice(0, 8)), null, 'truncated mp4 (< 12 bytes)');
assert.equal(sniffVideo(new Uint8Array([0x1a, 0x45, 0xdf])), null, 'truncated webm');
const riff = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
assert.equal(sniffVideo(riff), null, 'webp is not a video');
assert.equal(MAX_VIDEO, 50 * 1024 * 1024);
console.log('sniff.check ok');
