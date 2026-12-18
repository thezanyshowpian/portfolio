// Pure tanh-MLP trainer (full-batch Adam). No DOM access. Same math for worker and fallback.
import { DATA, XS, rng, type Fit } from './data';

/** [hidden layers, steps, seed] */
export const CONFIGS: [number[], number, number][] = [
  [[2], 250, 7],
  [[6], 700, 11],
  [[8, 8], 1400, 5],
  [[12, 12, 12], 2200, 3],
];

export interface Trainer {
  step(n: number): void;
  readonly done: boolean;
  result(): Fit;
}

export function createTrainer(hidden: number[], steps: number, seed: number): Trainer {
  const r = rng(seed);
  const sizes = [1, ...hidden, 1];
  const W: number[][][] = [];
  const B: number[][] = [];
  for (let l = 1; l < sizes.length; l++) {
    W.push(
      Array.from({ length: sizes[l] }, () =>
        Array.from({ length: sizes[l - 1] }, () => (r() * 2 - 1) * Math.sqrt(3 / sizes[l - 1]) * 1.6),
      ),
    );
    B.push(new Array(sizes[l]).fill(0));
  }
  const zero3 = () => W.map((m) => m.map((row) => row.map(() => 0)));
  const zero2 = () => B.map((b) => b.map(() => 0));
  const mW = zero3();
  const vW = zero3();
  const mB = zero2();
  const vB = zero2();
  const fwd = (x: number): number[][] => {
    const A: number[][] = [[x * 2 - 1]];
    for (let l = 0; l < W.length; l++) {
      const a = A[l];
      const z = W[l].map((row, i) => row.reduce((s, w, j) => s + w * a[j], B[l][i]));
      A.push(l < W.length - 1 ? z.map(Math.tanh) : z);
    }
    return A;
  };
  const lr = 0.03;
  const b1 = 0.9;
  const b2 = 0.999;
  let t = 0;

  function oneStep(): void {
    t++;
    const gW = zero3();
    const gB = zero2();
    for (const [x, y] of DATA) {
      const A = fwd(x);
      let d = [(2 * (A[A.length - 1][0] - y)) / DATA.length];
      for (let l = W.length - 1; l >= 0; l--) {
        const a = A[l];
        for (let i = 0; i < d.length; i++) {
          gB[l][i] += d[i];
          for (let j = 0; j < a.length; j++) gW[l][i][j] += d[i] * a[j];
        }
        if (l > 0) {
          const nd = new Array<number>(a.length).fill(0);
          for (let j = 0; j < a.length; j++) {
            let s = 0;
            for (let i = 0; i < d.length; i++) s += W[l][i][j] * d[i];
            nd[j] = s * (1 - a[j] * a[j]);
          }
          d = nd;
        }
      }
    }
    for (let l = 0; l < W.length; l++) {
      for (let i = 0; i < W[l].length; i++) {
        for (let j = 0; j < W[l][i].length; j++) {
          const g = gW[l][i][j];
          mW[l][i][j] = b1 * mW[l][i][j] + (1 - b1) * g;
          vW[l][i][j] = b2 * vW[l][i][j] + (1 - b2) * g * g;
          W[l][i][j] -= (lr * (mW[l][i][j] / (1 - b1 ** t))) / (Math.sqrt(vW[l][i][j] / (1 - b2 ** t)) + 1e-8);
        }
        const g = gB[l][i];
        mB[l][i] = b1 * mB[l][i] + (1 - b1) * g;
        vB[l][i] = b2 * vB[l][i] + (1 - b2) * g * g;
        B[l][i] -= (lr * (mB[l][i] / (1 - b1 ** t))) / (Math.sqrt(vB[l][i] / (1 - b2 ** t)) + 1e-8);
      }
    }
  }

  return {
    step(n: number) {
      for (let k = 0; k < n && t < steps; k++) oneStep();
    },
    get done() {
      return t >= steps;
    },
    result(): Fit {
      const pred = (x: number): number => {
        const A = fwd(x);
        return A[A.length - 1][0];
      };
      const mse = DATA.reduce((a, [x, y]) => a + (pred(x) - y) ** 2, 0) / DATA.length;
      const s = Math.sqrt(mse);
      return {
        name: `MLP 1→${hidden.join('→')}→1`,
        arch: sizes,
        y: new Float32Array(XS.map(pred)),
        band: new Float32Array(XS.map(() => 1.96 * s)),
        mse,
      };
    },
  };
}
