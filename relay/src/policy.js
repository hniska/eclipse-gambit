// Limits and checks for the relay. Kept apart from index.js because a Worker
// entry file may only export handlers and Durable Object classes.

export const MAX_MESSAGE_BYTES = 16 * 1024;
export const RATE_BURST = 120;
export const RATE_PER_SEC = 60;
export const MAX_AGE_MS = 2 * 60 * 60 * 1000;
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{6,16}$/; // Crockford base32 (no I L O U)
export const SEATS = ['host', 'guest'];

export function validCode(code) {
  return CODE_RE.test(code || '');
}

// Check an Origin header against ALLOWED_ORIGINS (comma list) and DEV mode.
export function originAllowed(origin, env) {
  const list = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const dev = env.DEV === '1' || env.DEV === 1 || env.DEV === true;
  if (!origin) return dev; // browsers always send Origin
  if (list.includes('*')) return true;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (dev && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return true;
  for (const entry of list) {
    if (entry === origin) return true;
    const m = entry.match(/^(https?:\/\/)?\*\.(.+)$/);
    if (m) {
      if (m[1] && m[1] !== url.protocol + '//') continue;
      const base = m[2].replace(/\/$/, '');
      if (url.host === base) continue; // wildcard needs a real subdomain
      if (url.host.endsWith('.' + base)) return true;
    }
  }
  return false;
}

