import test from 'node:test';
import assert from 'node:assert/strict';
import { pausableTimeout } from '../src/ui/pause.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('pausableTimeout: fires after the time when not paused', async () => {
  let fired = 0;
  pausableTimeout(() => fired++, 120, () => false, 20);
  await wait(60); assert.equal(fired, 0);
  await wait(120); assert.equal(fired, 1);
});

test('pausableTimeout: waits while paused, then runs the rest of the time', async () => {
  let fired = 0, paused = true;
  pausableTimeout(() => fired++, 100, () => paused, 20);
  await wait(300); assert.equal(fired, 0);
  paused = false;
  await wait(50); assert.equal(fired, 0);
  await wait(150); assert.equal(fired, 1);
});

test('pausableTimeout: cancel stops it', async () => {
  let fired = 0;
  const cancel = pausableTimeout(() => fired++, 60, () => false, 20);
  cancel();
  await wait(150); assert.equal(fired, 0);
});
