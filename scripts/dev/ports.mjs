// Every local test port derives from ONE knob, PORT_BASE (default 4390), so that two git worktrees can run tests at
// the same time without testing each other's build. Offsets: +0 fake JWKS, +1..+2 home-on-wrangler servers,
// +5..+8 edge servers, +9 astro preview.
// Use bases at least 10 apart (e.g. 4500, 4510, 4600).
export const PORT_BASE = Number(process.env.PORT_BASE || 4390);
if (!Number.isInteger(PORT_BASE) || PORT_BASE < 1024 || PORT_BASE > 60000) throw new Error(`PORT_BASE must be an integer in 1024..60000, got ${process.env.PORT_BASE}`);

/** True when the base was changed: Playwright must then never reuse a server that is already listening. */
export const PORT_BASE_OVERRIDDEN = PORT_BASE !== 4390;
export const FAKE_JWKS_PORT = PORT_BASE;
export const PREVIEW_PORT = PORT_BASE + 9;
export const EDGE_PORTS = /** @type {const} */ ({ homePlain: PORT_BASE + 1, homeEdit: PORT_BASE + 2, prodOff: PORT_BASE + 5, prod: PORT_BASE + 6, devNoR2: PORT_BASE + 7, devR2: PORT_BASE + 8 });
/** Explicit per server so that eight `wrangler pages dev` processes never race for the default 9229. */
export const inspectorPort = (port) => port + 5000;
