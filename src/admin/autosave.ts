// Local autosave: the editor's unsaved state goes to localStorage (debounced) and is offered back on reopen.
export type Draft = {
  savedAt: number;
  /** Server version the draft was based on (null for a post that was never saved). */
  baseVersion: number | null;
  fields: Record<string, unknown>;
};

const PREFIX = 'admin-autosave:';
export const draftKey = (postId: number | null) => `${PREFIX}${postId ?? 'new'}`;

export function readDraft(postId: number | null): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(postId));
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    return d && typeof d.savedAt === 'number' && d.fields && typeof d.fields === 'object' ? d : null;
  } catch {
    return null;
  }
}

export function writeDraft(postId: number | null, d: Draft): boolean {
  try {
    localStorage.setItem(draftKey(postId), JSON.stringify(d));
    return true;
  } catch {
    return false; // quota or private mode: autosave is best effort
  }
}

export function clearDraft(postId: number | null): void {
  try {
    localStorage.removeItem(draftKey(postId));
  } catch {
    /* ignore */
  }
}
