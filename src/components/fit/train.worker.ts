// Module worker: trains every config off the main thread, one message per finished config.
import { CONFIGS, createTrainer } from './train';

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage(msg: unknown): void;
};

ctx.onmessage = (e: MessageEvent) => {
  if (!e.data || e.data.type !== 'train') return;
  CONFIGS.forEach(([h, st, sd], index) => {
    const tr = createTrainer(h, st, sd);
    tr.step(st);
    ctx.postMessage({ type: 'fit', index, fit: tr.result() });
  });
};
