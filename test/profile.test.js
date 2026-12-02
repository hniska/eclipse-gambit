import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFILE_KEY, defaultProfile, loadProfile, saveProfile, recordGame, recordRush, summaryLine, winRecordLine, totals,
} from '../src/meta/profile.js';

const game = (winner, mode = 'ai-dawn', humanSides = ['dawn']) => ({ mode, humanSides, winner, now: 1 });

test('Map storage round trip', () => {
  const store = new Map();
  const p = loadProfile(store);
  assert.deepEqual(p, defaultProfile());
  recordGame(p, game('dawn'));
  recordRush(p, { score: 500, duels: 3, now: 1 });
  assert.equal(saveProfile(store, p), true);
  assert.ok(store.has(PROFILE_KEY));
  assert.deepEqual(loadProfile(store), p);
});

test('a localStorage-like object also works', () => {
  const data = {};
  const ls = { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } };
  const p = loadProfile(ls);
  recordRush(p, { score: 10, duels: 1 });
  saveProfile(ls, p);
  assert.equal(loadProfile(ls).rush.best, 10);
});

test('win streak: a win adds 1, a loss resets, a draw keeps', () => {
  const p = defaultProfile();
  let r = recordGame(p, game('dawn'));
  assert.deepEqual(r, { result: 'win', streak: 1, bestStreak: 1, newBestStreak: true, prevStreak: 0 });
  r = recordGame(p, game('dusk', 'ai-dusk', ['dusk']));
  assert.equal(r.result, 'win'); assert.equal(r.streak, 2);
  r = recordGame(p, game('draw'));
  assert.equal(r.result, 'draw'); assert.equal(r.streak, 2); assert.equal(r.newBestStreak, false);
  r = recordGame(p, game('dusk'));
  assert.equal(r.result, 'loss'); assert.equal(r.streak, 0); assert.equal(r.bestStreak, 2); assert.equal(r.prevStreak, 2);
  r = recordGame(p, game('dawn', 'skirmish'));
  assert.equal(r.streak, 1); assert.equal(r.newBestStreak, false);
  assert.deepEqual(totals(p), { w: 3, l: 1, d: 1 });
  assert.deepEqual(p.games['ai-dawn'], { w: 1, l: 1, d: 1 });
  assert.deepEqual(p.games.skirmish, { w: 1, l: 0, d: 0 });
});

test('hotseat, demo, rush and debug games are not counted', () => {
  const p = defaultProfile();
  assert.equal(recordGame(p, game('dawn', 'hotseat', ['dawn', 'dusk'])), null);
  assert.equal(recordGame(p, game('dawn', 'demo', [])), null);
  assert.equal(recordGame(p, game('dawn', 'rush', ['dawn'])), null);
  assert.equal(recordGame(p, game('dawn', 'debug', ['dawn'])), null);
  assert.equal(recordGame(p, game('dawn', 'ai-dawn', ['dawn', 'dusk'])), null);
  assert.deepEqual(p, defaultProfile());
});

test('rush best updates only when higher', () => {
  const p = defaultProfile();
  assert.deepEqual(recordRush(p, { score: 400, duels: 2 }), { newBest: true });
  assert.deepEqual(recordRush(p, { score: 300, duels: 4 }), { newBest: false });
  assert.deepEqual(recordRush(p, { score: 400, duels: 5 }), { newBest: false });
  assert.equal(p.rush.best, 400); assert.equal(p.rush.bestDuels, 2); assert.equal(p.rush.runs, 3);
  assert.deepEqual(recordRush(p, { score: 401, duels: 3 }), { newBest: true });
  assert.equal(p.rush.bestDuels, 3);
});

test('corrupt JSON or a wrong version gives the defaults', () => {
  for (const raw of ['{not json', 'null', '42', '"x"', JSON.stringify({ v: 2, streak: 9 }), JSON.stringify([1, 2])]) {
    const store = new Map([[PROFILE_KEY, raw]]);
    assert.deepEqual(loadProfile(store), defaultProfile(), raw);
  }
  // Bad field values are cleaned.
  const store = new Map([[PROFILE_KEY, JSON.stringify({ v: 1, streak: -3, bestStreak: 'x', games: { 'ai-dawn': { w: 2, l: null } }, rush: { best: 7.6 } })]]);
  const p = loadProfile(store);
  assert.equal(p.streak, 0); assert.equal(p.bestStreak, 0);
  assert.deepEqual(p.games['ai-dawn'], { w: 2, l: 0, d: 0 });
  assert.equal(p.rush.best, 7); assert.equal(p.rush.runs, 0);
});

test('a storage that throws does not crash', () => {
  const bad = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  const p = loadProfile(bad);
  assert.deepEqual(p, defaultProfile());
  assert.equal(saveProfile(bad, p), false);
  assert.deepEqual(loadProfile(null), defaultProfile());
  assert.equal(saveProfile(null, p), false);
  assert.equal(saveProfile({}, p), false);
});

test('summary and win lines', () => {
  const p = defaultProfile();
  assert.equal(summaryLine(p), '');
  recordRush(p, { score: 1840, duels: 6 });
  for (let i = 0; i < 7; i++) recordGame(p, game('dawn'));
  for (let i = 0; i < 3; i++) recordGame(p, game('dusk'));
  recordGame(p, game('dawn'));
  recordGame(p, game('dawn'));
  assert.equal(summaryLine(p), 'Rush best 1840 (6 duels) · Vs AI 9 W 3 L · Streak 2');
  const p2 = defaultProfile();
  recordRush(p2, { score: 90, duels: 1 });
  assert.equal(summaryLine(p2), 'Rush best 90 (1 duel)');
  // a first run lost in duel 1 has score 0: no 'Rush best 0' line
  const p0 = defaultProfile();
  recordRush(p0, { score: 0, duels: 0 });
  assert.equal(p0.rush.runs, 1);
  assert.equal(summaryLine(p0), '');
  const p3 = defaultProfile();
  let rec = recordGame(p3, game('dawn'));
  rec = recordGame(p3, game('dawn'));
  assert.equal(winRecordLine(p3, rec), 'Win streak 2. New best! Record vs AI: 2 W 0 L.');
  rec = recordGame(p3, game('dusk'));
  assert.equal(winRecordLine(p3, rec), 'Your win streak of 2 ends. Record vs AI: 2 W 1 L.');
  rec = recordGame(p3, game('dawn'));
  assert.equal(winRecordLine(p3, rec), 'Win streak 1 (best 2). Record vs AI: 3 W 1 L.');
  rec = recordGame(p3, game('draw'));
  assert.equal(winRecordLine(p3, rec), 'Win streak stays at 1. Record vs AI: 3 W 1 L 1 D.');
  assert.equal(winRecordLine(p3, null), '');
  // Playtest fix: a first loss (no streak to lose) does not talk about a streak of 0.
  const p4 = defaultProfile();
  rec = recordGame(p4, game('dusk'));
  assert.equal(winRecordLine(p4, rec), 'Record vs AI: 0 W 1 L.');
});
