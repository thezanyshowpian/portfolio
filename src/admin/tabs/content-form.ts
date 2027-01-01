// Form building blocks of the Site content tab. A field is an element plus get(); lists rebuild nothing while typing.
export type Field<T> = { el: HTMLElement; get(): T };

type Attrs = Record<string, string | boolean | ((e: Event) => void)>;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') e.addEventListener(k, v);
    else if (typeof v === 'boolean') e.toggleAttribute(k, v);
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}
export const button = (text: string, onClick: () => void, label = '', cls = 'btn small') => h('button', { type: 'button', class: cls, click: onClick, ...(label ? { 'aria-label': label } : {}) }, text);

let n = 0;
/** One text field. `rows` makes it a textarea; line breaks in a single-paragraph field become spaces. */
export function text(label: string, value: string, o: { max?: number; rows?: number; hint?: string; multiline?: boolean; label?: string; key?: string } = {}): Field<string> & { input: HTMLInputElement | HTMLTextAreaElement } {
  const input = o.rows ? h('textarea', { rows: String(o.rows) }) : h('input', { type: 'text', autocomplete: 'off' });
  input.value = value;
  if (o.max) input.maxLength = o.max;
  if (o.label) input.setAttribute('aria-label', o.label);
  if (o.key) input.dataset.field = o.key; // which field an error is about (../errors.ts)
  const el = h('div', { class: 'cnt-field' }, h('label', {}, label, input));
  if (o.hint) {
    const id = `content-hint-${++n}`;
    input.setAttribute('aria-describedby', id);
    el.append(h('p', { class: 'hint', id }, o.hint));
  }
  return { el, input, get: () => (o.multiline ? input.value : input.value.replace(/\s*[\r\n]+\s*/g, ' ')).trim() };
}

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
export function textLines(label: string, value: string[], o: { rows?: number; hint?: string; label?: string; key?: string } = {}): Field<string[]> {
  const f = text(label, value.join('\n'), { rows: o.rows ?? 4, multiline: true, ...o });
  return { el: f.el, get: () => lines(f.get()) };
}

/**
 * An ordered list with Up, Down, Remove and Add. `item` builds one entry. Entries are moved in the DOM, never rebuilt, so
 * nothing typed is lost; focus follows the entry.
 */
export function list<T>(o: { legend: string; name: string; values: T[]; item(v: T): Field<T>; blank?: () => T; max?: number; changed(): void }): Field<T[]> {
  const box = h('div', { class: 'cnt-list' });
  const rows: { li: HTMLElement; field: Field<T>; up: HTMLButtonElement; down: HTMLButtonElement; del: HTMLButtonElement | null; head: HTMLElement }[] = [];
  const add = o.blank ? button(`Add ${o.name}`, () => { (append(o.blank!()).field.el.querySelector<HTMLElement>('input, textarea') ?? add!).focus(); refresh(); o.changed(); }, '', 'btn') : null;
  const refresh = () => {
    rows.forEach((r, i) => {
      const name = `${o.name} ${i + 1}`;
      r.head.textContent = `${name[0].toUpperCase()}${name.slice(1)}`;
      r.li.setAttribute('aria-label', name);
      r.up.setAttribute('aria-label', `Move ${name} up`);
      r.down.setAttribute('aria-label', `Move ${name} down`);
      r.del?.setAttribute('aria-label', `Remove ${name}`);
      r.up.disabled = i === 0;
      r.down.disabled = i === rows.length - 1;
    });
    if (add) add.disabled = rows.length >= (o.max ?? Infinity);
  };
  const move = (r: (typeof rows)[number], d: 1 | -1) => {
    const i = rows.indexOf(r);
    const other = rows[i + d];
    if (!other) return;
    rows.splice(i, 1);
    rows.splice(i + d, 0, r);
    // move the neighbour, so that the entry with the focus stays in place in the document
    if (d < 0) r.li.after(other.li);
    else r.li.before(other.li);
    refresh();
    const [first, second] = d < 0 ? [r.up, r.down] : [r.down, r.up];
    (first.disabled ? second : first).focus();
    o.changed();
  };
  function append(v: T) {
    const field = o.item(v);
    const head = h('span', { class: 'cnt-n', 'aria-hidden': 'true' });
    const r: (typeof rows)[number] = {
      field, head, li: h('div', { role: 'group' }),
      up: button('Up', () => move(r, -1)), down: button('Down', () => move(r, 1)),
      del: o.blank ? button('Remove', () => {
        const i = rows.indexOf(r);
        rows.splice(i, 1);
        r.li.remove();
        refresh();
        (rows[Math.min(i, rows.length - 1)]?.del ?? add)?.focus();
        o.changed();
      }) : null,
    };
    r.li.append(h('div', { class: 'cnt-rowh' }, head, r.up, r.down, ...(r.del ? [r.del] : [])), field.el);
    rows.push(r);
    box.append(r.li);
    return r;
  }
  o.values.forEach(append);
  refresh();
  return { el: h('fieldset', {}, h('legend', {}, o.legend), box, ...(add ? [add] : [])), get: () => rows.map((r) => r.field.get()) };
}
