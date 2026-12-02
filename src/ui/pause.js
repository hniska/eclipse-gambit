// A timeout that does not run while paused() is true (the help screen is open in a duel).
// Pure logic, no DOM. Returns a cancel function. `tick` is the poll step in ms.
export function pausableTimeout(fn, ms, paused, tick = 50) {
  let left = ms, last = Date.now(), id = 0, dead = false;
  const step = () => {
    if (dead) return;
    const now = Date.now();
    if (!paused()) left -= now - last;
    last = now;
    if (left <= 0) { dead = true; fn(); return; }
    id = setTimeout(step, paused() ? tick : Math.min(tick, left));
  };
  id = setTimeout(step, Math.min(tick, Math.max(0, left)));
  return () => { dead = true; clearTimeout(id); };
}
export const pausableSleep = (ms, paused) => new Promise((r) => pausableTimeout(r, ms, paused));
