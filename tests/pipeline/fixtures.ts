// Shared fixtures for the pipeline checks (node, jsdom) and the browser spec (Chromium). Plain data only.
import type { AssetInfo, Gist } from '../../src/admin/pipeline/types.ts';

export const ASSETS: Array<[string, AssetInfo]> = [
  ['/media/posts/demo/12.webp', { id: 12, width: 1600, height: 900, alt: 'Asset alt 12' }],
  ['/media/posts/demo/13.webp', { id: 13, width: 1200, height: 800, alt: 'Asset alt 13' }],
  ['/media/posts/demo/14.webp', { id: 14, width: 1600, height: 600, alt: '' }],
];

/** gist id -> response; missing ids make the fetch fail. */
export const GISTS: Record<string, Gist> = {
  aaaaaa1: { files: [{ filename: 'hello.py', language: 'Python', content: 'print("hi")\n' }, { filename: 'notes.txt', language: 'Text', content: '<b>not bold</b>' }] },
  bbbbbb2: {
    files: [
      { filename: '"><img src=x onerror=alert(1)>.js', language: 'x" onload="alert(1)', content: '</code></pre><script>alert(1)</script><iframe src=x>' },
      { filename: 'a.html', language: null, content: '<script>alert(1)</script><img src=x onerror=1>' },
    ],
  },
};

export function mockFetchGist(_url: string, id: string): Promise<Gist> {
  const g = GISTS[id];
  return g ? Promise.resolve(g) : Promise.reject(new Error('404'));
}
