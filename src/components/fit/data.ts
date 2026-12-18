// Pure, deterministic data for the fit story. No DOM access.
export function rng(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 1 | seed) + 0x6d2b79f5) >>> 0;
    return ((seed ^ (seed >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Fit {
  name: string;
  arch: number[] | null;
  y: ArrayLike<number>;
  band: ArrayLike<number>;
  mse: number;
}

const R = rng(42);
const gauss = (): number => {
  let u = 0;
  let v = 0;
  while (!u) u = R();
  while (!v) v = R();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

export const truthF = (x: number): number => Math.sin(x * 4 * Math.PI) * 0.8;

export const DATA: [number, number][] = Array.from({ length: 200 }, (): [number, number] => {
  const x = R();
  return [x, truthF(x) + gauss() * 0.18];
}).sort((a, b) => a[0] - b[0]);

export const ORDER: number[] = DATA.map((_, i) => i).sort(() => R() - 0.5);

export const XS: number[] = Array.from({ length: 161 }, (_, i) => i / 160);

/** OLS line with 95% prediction band. */
export function linFit(): Fit {
  const n = DATA.length;
  const mx = DATA.reduce((a, d) => a + d[0], 0) / n;
  const my = DATA.reduce((a, d) => a + d[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  DATA.forEach(([x, y]) => {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  });
  const w = sxy / sxx;
  const b = my - w * mx;
  const s = Math.sqrt(DATA.reduce((a, [x, y]) => a + (y - (w * x + b)) ** 2, 0) / (n - 2));
  return {
    name: 'linear regression',
    arch: null,
    y: XS.map((x) => w * x + b),
    band: XS.map((x) => 1.96 * s * Math.sqrt(1 + 1 / n + (x - mx) ** 2 / sxx)),
    mse: s * s,
  };
}
