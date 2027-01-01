// Marks the form field an error is about: message under it, aria-invalid, aria-describedby and focus. The mark goes when
// the field is edited, and before the next attempt (clearFields).
let n = 0;
const marked = new Map<HTMLElement, { note: Element; before: string | null; off: () => void }>();

export function clearField(field: HTMLElement): void {
  const m = marked.get(field);
  if (!m) return;
  marked.delete(field);
  m.off();
  if (m.note.className === 'field-error') m.note.remove();
  field.removeAttribute('aria-invalid');
  if (m.before === null) field.removeAttribute('aria-describedby');
  else field.setAttribute('aria-describedby', m.before);
}

/** Removes the marks inside `root`, and those of fields that are no longer on the page. */
export function clearFields(root: ParentNode): void {
  for (const field of [...marked.keys()]) if (root.contains(field) || !field.isConnected) clearField(field);
}

/**
 * `field` is an input, select, textarea, or a button to point at (a button gets no aria-invalid). `shown` is an element
 * that already displays the message (a dialog's own message line), so that it is not written twice.
 */
export function markField(field: HTMLElement, message: string, shown?: HTMLElement): void {
  clearField(field);
  const note = shown ?? document.createElement('p');
  if (!shown) {
    note.className = 'field-error';
    note.id = `field-error-${++n}`;
    note.textContent = message;
    (field.closest('label') ?? field).after(note);
  }
  const before = field.getAttribute('aria-describedby');
  field.setAttribute('aria-describedby', before ? `${before} ${note.id}` : note.id);
  if (!(field instanceof HTMLButtonElement)) field.setAttribute('aria-invalid', 'true');
  const edited = () => clearField(field);
  field.addEventListener('input', edited);
  field.addEventListener('change', edited);
  marked.set(field, { note, before, off: () => { field.removeEventListener('input', edited); field.removeEventListener('change', edited); } });
  for (let d = field.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  field.focus();
  field.scrollIntoView({ block: 'center' });
}

/** The visible name of a field: the text of its label, without the controls inside it. */
export function fieldName(field: HTMLElement): string {
  const label = field.closest('label') ?? (field.id ? document.querySelector(`label[for="${field.id}"]`) : null);
  const own = [...(label?.childNodes ?? [])].find((c) => c.nodeType === Node.TEXT_NODE && c.textContent!.trim());
  return (own?.textContent ?? label?.querySelector('span')?.textContent ?? field.getAttribute('aria-label') ?? field.textContent ?? '').trim();
}
