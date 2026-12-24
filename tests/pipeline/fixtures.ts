// Shared fixtures for the pipeline checks (node, jsdom) and the browser spec (Chromium). Plain data only.
import type { AssetInfo, Gist, XOembed } from '../../src/admin/pipeline/types.ts';

export const ASSETS: Array<[string, AssetInfo]> = [
  ['/media/posts/demo/12.webp', { id: 12, width: 1600, height: 900, alt: 'Asset alt 12' }],
  ['/media/posts/demo/13.webp', { id: 13, width: 1200, height: 800, alt: 'Asset alt 13' }],
  ['/media/posts/demo/14.webp', { id: 14, width: 1600, height: 600, alt: '' }],
  ['/media/posts/demo/20.mp4', { id: 20, width: 1280, height: 720, alt: 'Demo clip' }],
  ['/media/posts/demo/21.webp', { id: 21, width: 1280, height: 720, alt: 'Demo clip poster' }],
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

/** X status id -> oEmbed answer (the real shape recorded in spec blog.md 10.4); missing ids make the fetch fail. */
export const X_POSTS: Record<string, XOembed> = {
  '20': { url: 'https://x.com/jack/status/20', author_name: 'jack', author_url: 'https://x.com/jack', html: '<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">just setting up my twttr</p>&mdash; jack (@jack) <a href="https://x.com/jack/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a></blockquote>\n\n' },
  '21': { url: 'https://x.com/nerd/status/21', author_name: 'Nerd', html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Read <a href="https://t.co/abc123">https://t.co/abc123</a> then <a href="https://x.com/hashtag/ml?src=hash">#ml</a><br>second line &amp; a &lt;tag&gt;<br><br>third</p><p>another paragraph</p>&mdash; Nerd (@nerd) <a href="https://x.com/nerd/status/21?ref_src=twsrc%5Etfw">June 1, 2024</a></blockquote>' },
  '30': { html: '<blockquote class="twitter-tweet"><p>   </p>&mdash; x (@x) <a href="https://x.com/x/status/30">Jan 1, 2020</a></blockquote>' }, // no text => link card
  // hostile oEmbed answers (the proxy only checks that html is a string, so these can reach the pipeline)
  '40': { author_name: '<img src=x onerror=alert(1)>', author_url: 'javascript:alert(1)', html: '<blockquote><p>hi<script>alert(1)</script><style>p{x:y}</style> there</p></blockquote>' },
  '41': { html: '<blockquote><p style="position:fixed" onclick="alert(1)">styled <a href="javascript:alert(1)" onclick="alert(1)">js</a> <a href="JaVaScRiPt:alert(1)">js2</a> <a href="data:text/html,<script>alert(1)</script>">d</a> <a href="//evil.example">proto</a> <a href="https://ok.example/a">ok</a></p></blockquote>' },
  '42': { html: '<blockquote><p><iframe src="https://evil.example"></iframe><img src=x onerror=alert(1)><svg onload=alert(1)><text>svgtext</text></svg><video src=x onerror=alert(1)></video>after</p></blockquote>' },
  '43': { html: `<blockquote><p>${'long text '.repeat(500)}</p></blockquote>` },
  '44': { html: `<blockquote><p>${Array.from({ length: 12 }, (_, i) => `<a href="https://l${i}.example/">link${i}</a>`).join(' ')}</p></blockquote>` },
  '45': { html: '<blockquote><p>x <a href="https://ok.example/?a=javascript:alert(1)">tricky</a> <a href="https://u:p@ok.example/">cred</a></p></blockquote>', author_name: 'javascript:alert(1)' },
  '46': { html: '<blockquote><p onmouseover="alert(1)">a<a href="https://ok.example/" onmouseover="alert(1)" target="_top" rel="opener">b</a></p></blockquote>', author_name: '"><script>alert(1)</script>' },
  '47': { html: '<p class="embed embed-x" data-vimeo="1">not a blockquote</p>' },
};

export function mockFetchX(_url: string, _user: string, id: string): Promise<XOembed> {
  const o = X_POSTS[id];
  return o ? Promise.resolve(o) : Promise.reject(new Error('404'));
}
