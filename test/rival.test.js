import test from 'node:test';
import assert from 'node:assert/strict';
import { BARKS, BARK_KEYS } from '../src/data/barks.js';
import { RIVALS, pickRival, createBarker, duelOutcome, duelBarkKey, FORCED_KEYS } from '../src/meta/rival.js';

const DENY = ['archon', 'golem', 'djinni', 'phoenix', 'banshee', 'valkyrie', 'unicorn', 'manticore', 'basilisk', 'juggernaut', 'shapeshifter', 'wizard'];

test('rivals: three named rivals with a style', () => {
  assert.equal(RIVALS.length, 3);
  assert.deepEqual(RIVALS.map((r) => r.id).sort(), ['caller', 'gambler', 'warden']);
  for (const r of RIVALS) {
    assert.ok(r.name && r.title && /^#[0-9a-f]{6}$/i.test(r.sigilColor), r.id);
    assert.ok(Object.keys(r.style).length >= 3, r.id);
    assert.ok(r.tip.length <= 60, r.id);
  }
});

test('barks: >= 4 lines per key, <= 60 chars, no empty lines, no deny-list words', () => {
  for (const r of RIVALS) {
    const book = BARKS[r.id];
    assert.ok(book, r.id);
    for (const key of BARK_KEYS) {
      const lines = book[key];
      assert.ok(Array.isArray(lines) && lines.length >= 4, `${r.id}.${key}`);
      assert.equal(new Set(lines).size, lines.length, `${r.id}.${key} has duplicates`);
      for (const l of lines) {
        assert.ok(typeof l === 'string' && l.trim().length > 0, `${r.id}.${key}: empty line`);
        assert.ok(l.length <= 60, `${r.id}.${key}: too long: ${l}`);
        for (const w of DENY) assert.ok(!l.toLowerCase().includes(w), `${r.id}.${key}: '${w}' in ${l}`);
      }
    }
  }
  for (const r of RIVALS) for (const t of [r.name, r.title, r.tip]) for (const w of DENY) assert.ok(!t.toLowerCase().includes(w));
});

test('barker: never repeats one of the last 3 lines', () => {
  for (const r of RIVALS) {
    for (let seed = 1; seed <= 20; seed++) {
      const say = createBarker({ rival: r, seed });
      const said = [];
      for (let i = 0; i < 60; i++) {
        const key = i % 3 === 0 ? 'intro' : i % 3 === 1 ? 'aiCasts' : 'aiWinsDuel';
        const l = say(key, { turn: i * 2, force: true });
        assert.ok(l);
        assert.ok(!said.slice(-3).includes(l), `${r.id} seed ${seed}: repeat of ${l}`);
        said.push(l);
      }
    }
  }
});

test('barker: the turn gap blocks a bark; forced keys always speak', () => {
  const say = createBarker({ rival: RIVALS[0], seed: 3 });
  assert.ok(say('intro', { turn: 0 }));
  assert.ok(say('aiCasts', { turn: 0 }), 'the intro does not count toward the gap');
  assert.equal(say('aiCasts', { turn: 1 }), null);
  assert.ok(say('aiCasts', { turn: 2 }));
  assert.equal(say('aiCasts', { turn: 3 }), null);
  assert.ok(say('aiCasts', { turn: 4 }));
  assert.ok(say('intro', { turn: 5 }));
  assert.equal(say('aiCasts', { turn: 5 }), null, 'an intro never resets the gap');
  assert.ok(say('aiCasts', { turn: 6 }));
  assert.equal(say('aiCasts', { turn: 6 }), null);
  assert.equal(say('aiCasts', { turn: 7 }), null);
  assert.equal(say('aiCasts', { turn: 1 }), null);
  for (const k of FORCED_KEYS) assert.ok(say(k, { turn: 7 }), k);
  assert.ok(say('aiCasts', { turn: 7, force: true }));
  assert.equal(say('noSuchKey', { turn: 99, force: true }), null);
});

test('barker: duel-result keys speak about 60% of the time', () => {
  let n = 0;
  const say = createBarker({ rival: RIVALS[1], seed: 9 });
  for (let i = 0; i < 1000; i++) if (say('aiWinsDuel', { turn: i * 2 })) n++;
  assert.ok(n > 520 && n < 680, `spoke ${n} of 1000`);
  // Seeded: the same seed gives the same lines.
  const a = createBarker({ rival: RIVALS[2], seed: 42 }), b = createBarker({ rival: RIVALS[2], seed: 42 });
  for (let i = 0; i < 50; i++) assert.equal(a('aiLosesDuel', { turn: i * 2 }), b('aiLosesDuel', { turn: i * 2 }));
});

test('pickRival is deterministic and uses all rivals', () => {
  const seen = new Set();
  for (let s = 0; s < 200; s++) {
    assert.equal(pickRival(s), pickRival(s));
    seen.add(pickRival(s).id);
  }
  assert.equal(seen.size, 3);
});

test('duelOutcome: from death and combatEnd events', () => {
  const side = { h1: 'dawn', a1: 'dusk' };
  const sideOf = (id) => side[id] || null;
  const c = { attacker: { pieceId: 'h1', side: 'dawn' }, defender: { pieceId: 'a1', side: 'dusk' } };
  assert.equal(duelOutcome([{ type: 'combatEnd', attackerWon: true }, { type: 'death', pieceId: 'a1' }], c, 'dusk', sideOf), 'human');
  assert.equal(duelOutcome([{ type: 'combatEnd', defenderWon: true }, { type: 'death', pieceId: 'h1' }], c, 'dusk', sideOf), 'ai');
  assert.equal(duelOutcome([{ type: 'combatEnd' }, { type: 'death', pieceId: 'h1' }, { type: 'death', pieceId: 'a1' }], c, 'dusk', sideOf), 'both');
  // A human spirit loses: no piece dies, combatEnd says the defender won.
  const sp = { attacker: { pieceId: null, side: 'dawn' }, defender: { pieceId: 'a1', side: 'dusk' } };
  assert.equal(duelOutcome([{ type: 'combatEnd', defenderWon: true }], sp, 'dusk', sideOf), 'ai');
  assert.equal(duelOutcome([{ type: 'tide' }], c, 'dusk', sideOf), null);
});

test('barker: a duel at turn 0 or 1 can bark after the intro', () => {
  let spoke = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const say = createBarker({ rival: RIVALS[seed % 3], seed });
    assert.ok(say('intro', { turn: 0 }));
    if (say('aiWinsDuel', { turn: 1 })) spoke++;
  }
  assert.ok(spoke > 90 && spoke < 150, `first duel spoke ${spoke} of 200`);
});

test('duelBarkKey: flawless, leader hurt and plain results', () => {
  // Human wins with all HP (round regen not counted) -> flawless.
  assert.equal(duelBarkKey({ out: 'human', hero: { hp: 10 }, hpBefore: 10 }), 'playerFlawless');
  assert.equal(duelBarkKey({ out: 'human', hero: { hp: 12 }, hpBefore: 10, regen: 2 }), 'playerFlawless');
  // Regen hides lost HP: not flawless.
  assert.equal(duelBarkKey({ out: 'human', hero: { hp: 10 }, hpBefore: 10, regen: 2 }), 'aiLosesDuel');
  assert.equal(duelBarkKey({ out: 'human', hero: { hp: 7 }, hpBefore: 10 }), 'aiLosesDuel');
  // A spirit (no piece) or unknown HP before: never flawless.
  assert.equal(duelBarkKey({ out: 'human', hero: null, hpBefore: 10 }), 'aiLosesDuel');
  assert.equal(duelBarkKey({ out: 'human', hero: { hp: 10 }, hpBefore: null }), 'aiLosesDuel');
  // AI wins with its leader at < 40% HP -> aiLeaderHurt.
  const lead = (hp, o = {}) => ({ isLeader: true, alive: true, hp, maxHp: 20, ...o });
  assert.equal(duelBarkKey({ out: 'ai', leader: lead(7) }), 'aiLeaderHurt');
  assert.equal(duelBarkKey({ out: 'ai', leader: lead(8) }), 'aiWinsDuel', '40% is not hurt');
  assert.equal(duelBarkKey({ out: 'ai', leader: lead(3, { isLeader: false }) }), 'aiWinsDuel');
  assert.equal(duelBarkKey({ out: 'ai', leader: lead(3, { alive: false }) }), 'aiWinsDuel');
  assert.equal(duelBarkKey({ out: 'ai', leader: null }), 'aiWinsDuel');
  // No result -> no key.
  assert.equal(duelBarkKey({ out: 'both' }), null);
  assert.equal(duelBarkKey({ out: null }), null);
});
