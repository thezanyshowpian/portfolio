import { test, expect, type Page } from '@playwright/test';

// p2-10: no stray dot at the softmax fan ends before the fan line has been drawn there (phone build-in).
// Root cause: the draw animation uses stroke-dasharray "1 1" + dashoffset 1 on pathLength=1 paths; the zero-length
// dash that starts exactly at the path end is painted by stroke-linecap:round as a dot at every path end.
const VPS = [[390, 844], [375, 667], [320, 568], [412, 915]] as const;
const TIMES = [0, 400, 1300, 1700, 1800]; // ms of the build-in timeline

type Probe = { k: number; progress: number; safe: number; t: number; bad: number; px: number };

async function probe(page: Page, t: number): Promise<Probe[]> {
  // restart the CSS build-in, freeze every animation at t (+ per-element delay is part of the animation timeline)
  const ends = await page.evaluate((t) => {
    const svg = document.getElementById('tf')!;
    svg.classList.remove('assemble');
    void svg.getBoundingClientRect();
    svg.classList.add('assemble');
    const out: { k: number; progress: number; len: number; x: number; y: number; w: number; sx: number }[] = [];
    for (const a of svg.getAnimations({ subtree: true })) { a.pause(); a.currentTime = t; }
    const paths = [...svg.querySelectorAll<SVGPathElement>('path[data-role="logit"]')];
    for (const p of paths) {
      const pt = p.getPointAtLength(p.getTotalLength());
      const m = p.getScreenCTM()!;
      const an = p.getAnimations().find(x => (x as CSSAnimation).animationName === 'hb-draw');
      const prog = an ? (an.effect!.getComputedTiming().progress ?? 0) : 1;
      out.push({ k: Number(p.dataset.k), progress: prog, len: p.getTotalLength() * m.a, x: pt.x * m.a + m.e, y: pt.y * m.d + m.f, w: Number(p.getAttribute('stroke-width')), sx: m.a });
    }
    return out;
  }, t);
  const res: Probe[] = [];
  for (const e of ends) {
    const r = Math.max(2, (e.w / 2 + 1) * e.sx);
    const clip = { x: Math.max(0, e.x - r), y: Math.max(0, e.y - r), width: 2 * r, height: 2 * r };
    const vh = page.viewportSize()!;
    expect(clip.y >= 0 && clip.y + clip.height <= vh.height && clip.x + clip.width <= vh.width, `fan end ${e.k} inside the viewport: ${JSON.stringify(clip)}`).toBe(true);
    // the page has a faint grid backdrop: compare against the same clip with the diagram hidden
    // animations stay as frozen ('disabled' would finish them and paint the end state)
    const shot = async () => (await page.screenshot({ clip, animations: 'allow', caret: 'initial' })).toString('base64');
    const withSvg = await shot();
    await page.evaluate(() => { document.getElementById('tf')!.style.visibility = 'hidden'; });
    const bare = await shot();
    await page.evaluate(() => { document.getElementById('tf')!.style.visibility = ''; });
    const bad = await page.evaluate(async ([a, b]) => {
      const px = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d')!; g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, bmp.width, bmp.height).data;
      };
      const [d, e] = [await px(a), await px(b)]; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - e[i]) + Math.abs(d[i + 1] - e[i + 1]) + Math.abs(d[i + 2] - e[i + 2]) > 24) n++;
      return n;
    }, [withSvg, bare]);
    res.push({ k: e.k, progress: e.progress, safe: 1 - 2 * r / e.len, t, bad, px: clip.width * clip.height });
  }
  return res;
}

for (const [w, h] of VPS) {
  test(`phone build-in: no stray dot at softmax fan ends ${w}x${h} @hero`, async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: w, height: h });
    await page.route('**/api/predict', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"v":1,"ok":false,"error":"disabled"}' }));
    await page.goto('/');
    await expect(page.locator('#tf.cp')).toBeVisible();
    await page.waitForFunction(() => !document.getElementById('tf')!.classList.contains('assemble'), null, { timeout: 20000 });
    // freeze the diagram's own loop so nothing else repaints the area
    await page.evaluate(() => { // instant scroll (the page may use smooth scrolling); put the diagram's bottom (fan ends) in view
      const b = document.querySelector('#hero svg#tf')!.getBoundingClientRect();
      window.scrollTo({ top: window.scrollY + b.bottom - innerHeight + 24, behavior: 'instant' });
    });
    await page.waitForTimeout(300);
    const fails: string[] = [];
    let checked = 0;
    for (const t of TIMES) {
      for (const p of await probe(page, t)) {
        if (p.progress >= Math.min(0.5, p.safe)) continue; // only frames where the line is clearly still short of its end
        checked++;
        if (p.bad > 0) fails.push(`t=${t}ms row ${p.k}: ${p.bad} non-background px at fan end (line progress ${p.progress.toFixed(2)})`);
      }
    }
    expect(checked, 'sampled at least some pre-draw frames').toBeGreaterThan(5);
    expect(fails, fails.join('\n')).toEqual([]);
  });
}
