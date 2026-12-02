// Arena word labels (LAST STAND, ALLY STRIKE, pickup names, DODGE, DASH). Pure logic: no DOM.
// Only one word shows at a time. A queue gives the next word by priority, with a gap between
// words; old words are dropped. clampLabel keeps a label inside the free screen area.

const PRIORITY = { 'LAST STAND': 3, 'ALLY STRIKE': 2, DODGE: 1, DASH: 0 };

/** Damage and shield numbers ('14', '27!') are not words: they keep their own layer. */
export function isNumberText(text) {
  return /^\d+!?$/.test(String(text));
}

/** Higher shows first. Pickup names (HEAL, AEGIS, ...) are 2, as ALLY STRIKE. */
export function wordPriority(text) {
  const p = PRIORITY[String(text)];
  return p != null ? p : 2;
}

/**
 * opts: { gap: seconds between two words, stale: seconds after which a waiting word is dropped }.
 * push(item, now): item = { text, ... }. The same text that waits already is merged.
 * take(now): the next item to show now, or null (gap not over, or nothing waits).
 * clear(now): drop all waiting words and start a new gap (a knockout callout shows).
 */
export function createWordQueue({ gap = 0.4, stale = 0.9 } = {}) {
  let items = [];
  let lastAt = -Infinity;
  return {
    push(item, now) {
      if (!item || item.text == null) return;
      const same = items.find((q) => q.item.text === item.text);
      if (same) { same.at = now; same.item = item; return; }
      items.push({ item, at: now, prio: wordPriority(item.text) });
    },
    take(now) {
      items = items.filter((q) => now - q.at <= stale);
      if (!items.length || now - lastAt < gap) return null;
      let best = items[0];
      for (const q of items) if (q.prio > best.prio || (q.prio === best.prio && q.at < best.at)) best = q;
      items = items.filter((q) => q !== best);
      lastAt = now;
      return best.item;
    },
    clear(now) { items = []; lastAt = now != null ? now : -Infinity; },
    get size() { return items.length; },
  };
}

/**
 * Centre (x, y) of a label of size w x h, moved so that the label is fully inside the screen
 * (vw x vh) below the top HUD cover and above the bottom cover, with a margin.
 */
export function clampLabel(x, y, w, h, vw, vh, top = 0, bottom = 0, margin = 8) {
  const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
  return {
    x: clamp(x, margin + w / 2, vw - margin - w / 2),
    y: clamp(y, top + margin + h / 2, vh - bottom - margin - h / 2),
  };
}
