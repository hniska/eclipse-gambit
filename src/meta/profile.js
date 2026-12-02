// Player profile: record against the AI, win streak and the Duel Rush best score.
// Pure logic. The storage is injected (localStorage in the browser, a Map-like object
// in node tests). Every storage access is in try/catch: a blocked or broken storage
// gives the defaults and never stops the game.
export const PROFILE_KEY = 'eg.profile.v1';
export const COUNTED_MODES = ['ai-dawn', 'ai-dusk', 'skirmish'];

export function defaultProfile() {
  return { v: 1, games: {}, streak: 0, bestStreak: 0, rush: { best: 0, bestDuels: 0, runs: 0 }, lastPlayed: null };
}

const num = (x) => (Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);

function sanitize(raw) {
  const d = defaultProfile();
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return d;
  const games = {};
  if (raw.games && typeof raw.games === 'object') {
    for (const [mode, g] of Object.entries(raw.games)) {
      if (g && typeof g === 'object') games[mode] = { w: num(g.w), l: num(g.l), d: num(g.d) };
    }
  }
  const r = raw.rush && typeof raw.rush === 'object' ? raw.rush : {};
  return {
    v: 1, games,
    streak: num(raw.streak), bestStreak: num(raw.bestStreak),
    rush: { best: num(r.best), bestDuels: num(r.bestDuels), runs: num(r.runs) },
    lastPlayed: typeof raw.lastPlayed === 'number' ? raw.lastPlayed : null,
  };
}

function readRaw(storage) {
  if (!storage) return null;
  if (typeof storage.getItem === 'function') return storage.getItem(PROFILE_KEY);
  if (typeof storage.get === 'function') return storage.get(PROFILE_KEY);
  return null;
}

export function loadProfile(storage) {
  try {
    const raw = readRaw(storage);
    if (raw == null) return defaultProfile();
    return sanitize(JSON.parse(raw));
  } catch (_) {
    return defaultProfile();
  }
}

/** Returns true when the write worked. */
export function saveProfile(storage, p) {
  try {
    const s = JSON.stringify(p);
    if (typeof storage.setItem === 'function') storage.setItem(PROFILE_KEY, s);
    else if (typeof storage.set === 'function') storage.set(PROFILE_KEY, s);
    else return false;
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Count one finished board game. Only a single human against the AI counts
 * (modes ai-dawn, ai-dusk, skirmish). Returns null when the game does not count, else
 * { result:'win'|'loss'|'draw', streak, bestStreak, newBestStreak }.
 */
export function recordGame(p, { mode, humanSides, winner, now } = {}) {
  if (!p || !Array.isArray(humanSides) || humanSides.length !== 1 || !COUNTED_MODES.includes(mode)) return null;
  const result = winner === 'draw' || !winner ? 'draw' : winner === humanSides[0] ? 'win' : 'loss';
  const g = p.games[mode] || (p.games[mode] = { w: 0, l: 0, d: 0 });
  let newBestStreak = false;
  const prevStreak = p.streak;
  if (result === 'win') {
    g.w++;
    p.streak++;
    if (p.streak > p.bestStreak) { p.bestStreak = p.streak; newBestStreak = true; }
  } else if (result === 'loss') {
    g.l++;
    p.streak = 0;
  } else {
    g.d++;
  }
  p.lastPlayed = now ?? Date.now();
  return { result, streak: p.streak, bestStreak: p.bestStreak, newBestStreak, prevStreak };
}

/** Count one finished Duel Rush run. Returns { newBest }. */
export function recordRush(p, { score = 0, duels = 0, now } = {}) {
  p.rush.runs++;
  const newBest = score > p.rush.best;
  if (newBest) { p.rush.best = Math.round(score); p.rush.bestDuels = duels; }
  p.lastPlayed = now ?? Date.now();
  return { newBest };
}

/** Totals over all counted modes: { w, l, d }. */
export function totals(p) {
  const t = { w: 0, l: 0, d: 0 };
  for (const g of Object.values(p.games || {})) { t.w += g.w; t.l += g.l; t.d += g.d; }
  return t;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function recordText(p) {
  const t = totals(p);
  return `${t.w} W ${t.l} L${t.d ? ` ${t.d} D` : ''}`;
}

/** One line for the title screen, e.g. 'Rush best 1840 (6 duels) · Vs AI 7 W 3 L · Streak 2'. Empty when no data. */
export function summaryLine(p) {
  const parts = [];
  if (p.rush.best > 0) parts.push(`Rush best ${p.rush.best} (${plural(p.rush.bestDuels, 'duel')})`);
  const t = totals(p);
  if (t.w + t.l + t.d > 0) parts.push(`Vs AI ${recordText(p)}`);
  if (p.streak > 0) parts.push(`Streak ${p.streak}`);
  return parts.join(' · ');
}

/** One line for the win screen after recordGame, e.g. 'Win streak 3 (best 4). Record vs AI: 7 W 3 L.' */
export function winRecordLine(p, rec) {
  if (!rec) return '';
  let head;
  if (rec.result === 'win') head = rec.newBestStreak && rec.streak > 1 ? `Win streak ${rec.streak}. New best!` : `Win streak ${rec.streak} (best ${rec.bestStreak}).`;
  else if (rec.result === 'loss') head = rec.prevStreak > 0 ? `Your win streak of ${rec.prevStreak} ends.` : '';
  else head = `Win streak stays at ${rec.streak}.`;
  return `${head ? head + ' ' : ''}Record vs AI: ${recordText(p)}.`;
}
