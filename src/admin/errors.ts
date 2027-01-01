// Server error details (and the editor's own checks, which use the same words) -> which field is wrong and what to say
// about it in plain language (interface I4: the server's format does not change). Pure: errors.check.ts.

export type Area = 'post' | 'author' | 'content' | 'doc' | 'comment';
export type Problem = {
  /** Field key: the editor's or tab's name for the control; in Site content its data-field. '' = the list's Add button. */
  field: string;
  /** Site content: which entry of a list. `value` picks a skills folder by its name. */
  row?: { list: 'paragraph' | 'link' | 'folder' | 'image'; index?: number; value?: string; last?: boolean };
  /** Completes "<field name> ...". */
  says: string;
  /** `says` is the whole message, not to be prefixed with the field's name. */
  whole?: true;
};

const EMPTY = 'is empty. Fill it in.';
const HIDDEN = 'has a hidden line break or control character. Delete it and type it again.';
const LINK = 'must be a full web address starting with https://, or a file of this site such as /projects/report.pdf.';
const HTTP = 'must be a web address starting with https:// or http://.';
const long = (n: string) => `is too long: use at most ${n} characters.`;

/** The three things a single line of text can have wrong with it. */
function lineFault(rest: string): string | null {
  let m: RegExpMatchArray | null;
  if (/^is (empty|required)$/.test(rest)) return EMPTY;
  if ((m = rest.match(/^is longer than (\d+) characters$/))) return long(m[1]);
  if (rest === 'contains a line break or control character') return HIDDEN;
  return null;
}
const line = (detail: string, name: string) => (detail.startsWith(`${name} `) ? lineFault(detail.slice(name.length + 1)) : null);

function post(d: string, code: string): Problem | null {
  let m: RegExpMatchArray | null;
  const at = (field: string, says: string): Problem => ({ field, says });
  if (code === 'unsafe_html') return at('md', 'has something the server does not allow. Remove that part and save again.');
  if (code === 'slug_taken') return at('slug', 'is already used by another post. Pick a different one.');
  if (d === 'title is required') return at('title', EMPTY);
  if ((m = d.match(/^(title|excerpt|markdown) is longer than (\d+) characters$/))) return at(m[1] === 'markdown' ? 'md' : m[1], long(m[2]));
  if (d.startsWith('slug must be')) return at('slug', 'may use only the letters a to z (small), digits and hyphens, at most 80, and must start with a letter or digit.');
  if (d === 'markdown is over 1 MB' || d === 'html is over 2 MB') return at('md', 'is too long for one post. Split it in two.');
  if (d.startsWith('tags must be')) return at('tags', 'has a tag that is too long. Shorten it.');
  if ((m = d.match(/^at most (\d+) tags$/))) return at('tags', `can hold at most ${m[1]} tags.`);
  if (/^(publish_at |scheduled posts need|pick a date)/.test(d)) return at('when', 'needs a date and time in the future.');
  if (d === 'reference posts need ref_url') return at('refUrl', 'is needed for a reference post.');
  if (d.startsWith('ref_url must')) return at('refUrl', HTTP);
  if (d.startsWith('ref_source')) return at('refSource', 'is too long. Shorten it.');
  if ((m = d.match(/^series_name must be 1-(\d+)/))) return at('series', `needs 1 to ${m[1]} characters.`);
  if (d === 'series_part needs series_name') return at('series', 'is needed when a part number is set.');
  if (d.startsWith('published and scheduled posts need series_part')) return at('part', 'is needed when a series name is set.');
  if (d.startsWith('series_part must')) return at('part', 'must be a whole number, 1 or more.');
  if (/^(authors |at most \d+ authors|unknown author)/.test(d)) return at('authors', 'include one that cannot be used (or too many). Remove it and add it again.');
  if (d.startsWith('cover_asset_id')) return at('cover', 'is not there any more. Upload it again.');
  if (d.startsWith('og_asset_id')) return at('og', 'is not there any more. Upload it again.');
  return null;
}

function author(d: string): Problem | null {
  if (/^(name is required|the author needs a name)/.test(d)) return { field: 'naName', says: 'is required (at most 100 characters).' };
  if (/^(social_url must|the social link must)/.test(d)) return { field: 'naUrl', says: 'must start with https:// or http://.' };
  return null;
}

function doc(d: string, code: string): Problem | null {
  let m: RegExpMatchArray | null;
  if (d.startsWith('a document name is required')) return { field: 'title', says: 'is required (at most 120 characters).' };
  if (d === 'text is required' || d === 'the document has no text') return { field: 'text', says: EMPTY };
  if ((m = d.match(/^one document can hold (\d+) characters$/))) return { field: 'text', says: long(m[1]) };
  if (d.startsWith('this is not a text file')) return { field: 'text', says: 'is not plain text, so it was refused. Paste or type the words, or choose a .txt, .md or .pdf file.' };
  if (code === 'corpus_full') return { field: '', says: `Not saved: ${d}.`, whole: true };
  return null;
}

function comment(d: string): Problem | null {
  const m = d.match(/^comment must be 1 to (\d+) characters$/);
  return m ? { field: 'draft', says: `needs 1 to ${m[1]} characters.` } : null;
}

const NOUN = { label: 'label', display: 'display', href: 'href' } as const;

function content(d: string, code: string): Problem | null {
  let m: RegExpMatchArray | null;
  let says: string | null;
  const at = (field: string, s: string, row?: Problem['row']): Problem => ({ field, says: s, ...(row ? { row } : {}) });
  const count = (list: 'paragraph' | 'link' | 'folder' | 'image', what: string, min: string, max: string, got: string): Problem => ({
    field: '', row: { list }, whole: true, says: `${what}: ${min} to ${max} are allowed, and there ${got === '1' ? 'is' : 'are'} ${got}.`,
  });
  if (code === 'slug_taken') return at('title', 'is already the name of another project (perhaps under Removed projects). Change it.');
  if (code === 'unsafe_html') return at('study', 'has something the project panel does not allow. Remove that part and save again.');
  if (code === 'too_large' && d.includes('case study')) return at('study', 'is too long. Shorten it.');
  if (d === 'markdown and html must both be text, or both be left out') return at('study', 'could not be prepared. Preview it and save again.');

  for (const [name, field] of [['subtitle', 'subtitle'], ['intro line', 'intro'], ['photo description', 'alt'], ['photo caption', 'caption'], ['label', 'meta'], ['title', 'title'], ['summary', 'summary'], ['result', 'result'], ['a tag', 'tags']] as const) {
    if ((says = line(d, name))) return at(field, field === 'tags' ? `have one that ${says.replace(/^is /, 'is ')}` : says);
  }
  if ((m = d.match(/^paragraphs: (\d+) to (\d+) allowed, got (\d+)$/))) return count('paragraph', 'Paragraphs', m[1], m[2], m[3]);
  if ((m = d.match(/^contact links: (\d+) to (\d+) allowed, got (\d+)$/))) return count('link', 'Contact links', m[1], m[2], m[3]);
  if ((m = d.match(/^skill groups: (\d+) to (\d+) allowed, got (\d+)$/))) return count('folder', 'Folders', m[1], m[2], m[3]);
  if ((m = d.match(/^images: (\d+) to (\d+) allowed, got (\d+)$/))) return count('image', 'Images', m[1], m[2], m[3]);
  if ((m = d.match(/^paragraph (\d+) (.*)$/)) && (says = lineFault(m[2]))) return at('paragraph', says, { list: 'paragraph', index: +m[1] - 1 });
  if ((m = d.match(/^(label|text) of link (\d+) (.*)$/)) && (says = lineFault(m[3]))) return at(m[1] === 'label' ? NOUN.label : NOUN.display, says, { list: 'link', index: +m[2] - 1 });
  if ((m = d.match(/^address of link (\d+) must be/))) return at('href', 'must start with https://, or be mailto:name@example.com.', { list: 'link', index: +m[1] - 1 });
  if ((m = d.match(/^folder "(.*)" is there twice$/))) return at('folder', 'is used twice. Give each folder its own name.', { list: 'folder', value: m[1], last: true });
  if ((m = d.match(/^folder "(.*)": 1 to 20/))) return at('folder', 'may use 1 to 20 letters, digits, dots, hyphens or plus signs, without spaces.', { list: 'folder', value: m[1] });
  if ((m = d.match(/^items of (.*): (\d+) to (\d+) allowed, got (\d+)$/))) return at('items', `need ${m[2]} to ${m[3]} lines; there are ${m[4]}.`, { list: 'folder', value: m[1] });
  if ((m = d.match(/^an item of (.*?) (is .*|contains .*)$/)) && (says = lineFault(m[2]))) return at('items', `have a line that ${says}`, { list: 'folder', value: m[1] });
  if ((m = d.match(/^tags: \d+ to (\d+) allowed/))) return at('tags', `can hold at most ${m[1]} tags.`);
  if ((m = d.match(/^highlights: \d+ to (\d+) allowed/))) return at('highlights', `can hold at most ${m[1]} lines.`);
  if ((m = d.match(/^highlight (\d+) (.*)$/)) && (says = lineFault(m[2]))) return at('highlights', `have a line (number ${m[1]}) that ${says}`);
  if ((m = d.match(/^(repo|report|presentation|demo|live) must be/))) return at(m[1], LINK);
  if ((m = d.match(/^address of image (\d+) must be/))) return at('src', LINK, { list: 'image', index: +m[1] - 1 });
  if ((m = d.match(/^description of image (\d+) (.*)$/)) && (says = lineFault(m[2]))) return at('alt', says, { list: 'image', index: +m[1] - 1 });
  if ((m = d.match(/^width and height of image (\d+) /))) return { field: 'width', row: { list: 'image', index: +m[1] - 1 }, whole: true, says: `Width and height of image ${m[1]} must be whole numbers from 1 to 10000.` };
  if (d.startsWith('Give the project a title')) return { field: 'title', says: d, whole: true };

  // the schema check runs first and answers "path: message"
  if ((m = d.match(/^([a-zA-Z_][\w.]*): /))) {
    const [a, b, c] = m[1].split('.');
    const bad = 'is not filled in correctly. Check it.';
    // an empty list
    if (a === 'about' && b === undefined) return count('paragraph', 'Paragraphs', '1', '12', '0');
    if (a === 'handles' && b === undefined) return count('link', 'Contact links', '1', '8', '0');
    if (a === 'groups' && b === undefined) return count('folder', 'Folders', '1', '12', '0');
    if (a === 'groups' && c === 'items') return at('items', 'need at least one line.', { list: 'folder', index: +b });
    if (a === 'about') return at('paragraph', bad, { list: 'paragraph', index: +b });
    if (a === 'photo') return at(b, bad);
    if (a === 'handles' && c) return at(c, bad, { list: 'link', index: +b });
    if (a === 'groups' && c) return at(c, bad, { list: 'folder', index: +b });
    if (a === 'gallery' && c) return at(c, c === 'width' || c === 'height' ? 'must be a whole number from 1 to 10000.' : bad, { list: 'image', index: +b });
    if (/^(repo|report|presentation|demo|live)$/.test(a)) return at(a, LINK);
    if (/^(subtitle|intro|meta|title|summary|result|tags|highlights)$/.test(a)) return at(a, bad);
  }
  return null;
}

export function explain(area: Area, code: string, detail = ''): Problem | null {
  if (area === 'post') return post(detail, code);
  if (area === 'content') return content(detail, code);
  if (area === 'doc') return doc(detail, code);
  return area === 'author' ? author(detail) : comment(detail);
}
