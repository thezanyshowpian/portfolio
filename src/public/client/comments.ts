// The comment form (loaded only on a page that has one). Turnstile is loaded from Cloudflare on the first focus or
// touch of the form, never before. Typed text is kept on every error.

type Turnstile = {
  render(el: HTMLElement, o: Record<string, unknown>): string;
  reset(id: string): void;
};
const API = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

const MESSAGES: Record<string, string> = {
  rate_limited: 'You have sent several comments already. Please try again later.',
  challenge_failed: 'The bot check did not pass. Please try again.',
  comments_closed: 'Comments are closed.',
  paused: 'Comments are paused for a while. Please try again later.',
  not_found: 'This post no longer takes comments.',
  too_large: 'That comment is too long.',
};

export function initComments(form: HTMLFormElement): void {
  const box = form.querySelector<HTMLElement>('.cm-ts')!;
  const status = form.querySelector<HTMLElement>('.cm-status')!;
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  // Text already there (typed before this loaded, or restored by the browser) counts from the start of the page view.
  let started: number | null = form.querySelector<HTMLInputElement>('#cm-name')?.value || form.querySelector<HTMLTextAreaElement>('#cm-body')?.value ? 0 : null;
  let widget: string | null = null;
  let token = '';
  let waiting = false;
  let sending = false;

  const say = (text: string) => { status.textContent = text; };
  const stop = (text: string) => {
    waiting = false;
    button.disabled = false;
    say(text);
  };

  function render() {
    const api = (window as unknown as { turnstile?: Turnstile }).turnstile;
    if (!api) return stop('The bot check could not be loaded. Please try again.');
    widget = api.render(box, {
      sitekey: form.dataset.sitekey,
      action: 'comment',
      theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
      size: box.clientWidth < 300 ? 'compact' : 'flexible',
      callback: (t: string) => {
        token = t;
        if (waiting) void send();
      },
      'expired-callback': () => { token = ''; },
      'error-callback': () => {
        token = '';
        stop('The bot check did not work. Please try again.');
      },
    });
  }

  function load() {
    started ??= performance.now();
    if (document.getElementById('cm-turnstile')) return;
    const s = document.createElement('script');
    s.id = 'cm-turnstile';
    s.src = API;
    s.async = true;
    s.addEventListener('load', render);
    s.addEventListener('error', () => {
      s.remove(); // the next touch tries again
      stop('The bot check could not be loaded. Please check your connection and try again.');
    });
    document.head.append(s);
  }

  async function send() {
    waiting = false;
    sending = true;
    button.disabled = true;
    say('Sending...');
    const body = {
      slug: form.dataset.slug,
      name: field('name').value,
      body: field('body').value,
      website: field('website').value,
      token,
      elapsed_ms: Math.round(performance.now() - (started ?? performance.now())),
    };
    try {
      const r = await fetch('/api/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const answer = (await r.json().catch(() => ({}))) as { error?: string; detail?: string; message?: string };
      if (r.status === 202) {
        field('body').value = '';
        say(answer.message ?? 'Thanks.');
      } else if (answer.error === 'invalid') say(`Please check your comment: ${answer.detail}.`);
      else say(MESSAGES[answer.error ?? ''] ?? 'Comments are unavailable right now. Please try again later.');
    } catch {
      say('Could not reach the server. Your text is still here.');
    }
    // A token works once.
    token = '';
    if (widget !== null) (window as unknown as { turnstile: Turnstile }).turnstile.reset(widget);
    sending = false;
    button.disabled = false;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (sending) return;
    load();
    if (token) return void send();
    waiting = true;
    button.disabled = true;
    say('Checking that you are not a bot. Complete the check above if it asks.');
  });
  form.addEventListener('focusin', load);
  form.addEventListener('pointerdown', load);
  button.disabled = false;
  if (form.contains(document.activeElement)) load();
}
