// Arena word labels (LAST STAND, ALLY STRIKE, pickups, DODGE): one at a time, by priority,
// with a gap, never off screen (playtest report: 'LAS14STAND', 'ST STAND' cut at the edge).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWordQueue, wordPriority, clampLabel, isNumberText } from '../src/gfx/arenaWords.js';

test('isNumberText: damage numbers are not words', () => {
  assert.ok(isNumberText('14')); assert.ok(isNumberText('27!'));
  assert.ok(!isNumberText('LAST STAND')); assert.ok(!isNumberText('+HEAL'));
});

test('word queue: one word at a time, highest priority first, gap between words', () => {
  const q = createWordQueue({ gap: 0.4, stale: 0.9 });
  q.push({ text: 'DODGE' }, 0);
  q.push({ text: 'ALLY STRIKE' }, 0);
  q.push({ text: 'LAST STAND' }, 0);
  q.push({ text: 'ALLY STRIKE' }, 0.05); // the same word again: merged, not a second label
  assert.equal(q.size, 3);
  assert.equal(q.take(0.1).text, 'LAST STAND');
  assert.equal(q.take(0.2), null, 'gap: no second word 0.1 s after the first');
  assert.equal(q.take(0.5).text, 'ALLY STRIKE');
  assert.equal(q.take(0.95), null, 'DODGE is stale (older than 0.9 s)');
  assert.equal(q.size, 0);
  assert.ok(wordPriority('LAST STAND') > wordPriority('ALLY STRIKE'));
  assert.ok(wordPriority('ALLY STRIKE') > wordPriority('DODGE'));
});

test('word queue: clear() drops all (a knockout callout wins)', () => {
  const q = createWordQueue();
  q.push({ text: 'LAST STAND' }, 0); q.push({ text: 'DODGE' }, 0);
  q.clear(1);
  assert.equal(q.take(1), null);
  assert.equal(q.take(1.2), null, 'gap after clear');
  q.push({ text: 'DODGE' }, 1.3);
  assert.equal(q.take(1.5).text, 'DODGE');
});

test('clampLabel keeps the whole label inside the free screen area', () => {
  const W = 1440, H = 900;
  assert.deepEqual(clampLabel(10, 450, 200, 40, W, H, 80, 0), { x: 108, y: 450 });
  assert.deepEqual(clampLabel(1435, 450, 200, 40, W, H, 80, 0), { x: 1332, y: 450 });
  assert.deepEqual(clampLabel(700, 30, 200, 40, W, H, 80, 0), { x: 700, y: 108 });
  assert.deepEqual(clampLabel(700, 899, 200, 40, W, H, 80, 120), { x: 700, y: 752 });
  // label wider than the screen: centred
  assert.equal(clampLabel(10, 450, 2000, 40, W, H).x, 720);
});
