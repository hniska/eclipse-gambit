// Regression tests for the Step 1e playtest reports (text and pure logic).
import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS, SPELLS, spellDesc } from '../src/data/units.js';
import { ATTACK_TIPS } from '../src/ui/versus.js';
import { createGame } from '../src/rules/game.js';

test('Spirit spell text: the Quick Skirmish leader rule shows only in Quick Skirmish', () => {
  const classic = createGame({ seed: 1 }), sk = createGame({ seed: 1, preset: 'skirmish' });
  assert.ok(!/skirmish|leader/i.test(spellDesc('spirit', classic)), spellDesc('spirit', classic));
  assert.match(spellDesc('spirit', sk), /cannot attack a leader/);
  assert.ok(!/skirmish/i.test(spellDesc('spirit', { })), 'old states have no rules: classic');
  assert.equal(spellDesc('blink', sk), SPELLS.blink.desc);
});

test('Unit text agrees with the attack: breath units, bolt units', () => {
  for (const [id, u] of Object.entries(UNITS)) {
    const b = u.blurb.toLowerCase();
    if (u.combat.attack === 'cone') {
      assert.match(b, /breath/, `${id}: cone attack is a breath`);
      assert.ok(!/toxic/.test(b), `${id}: the finisher says BURNED, so the breath is not toxic (${u.blurb})`);
    }
    if (u.combat.attack === 'bolt') assert.ok(!/\brings?\b/.test(b), `${id}: a bolt unit has no rings (${u.blurb})`);
  }
  assert.ok(!/fire/i.test(ATTACK_TIPS.cone), `cone tip fits all breath units: ${ATTACK_TIPS.cone}`);
});

// Playtest fix: a game ended by domination "with no warning I noticed". When the AI is one
// round from a domination win, the human gets a toast (once per warning).
test('domination warning: a toast for the human when the AI side is one round from a win', async () => {
  const { hudModel, domWarnings } = await import('../src/ui/boardHud.js');
  const g = createGame({ seed: 2, preset: 'skirmish' });
  const ctl = { dawn: 'human', dusk: 'ai' };
  g.dominate = { dawn: 0, dusk: g.rules.dominateRounds - 1 };
  let r = domWarnings({}, hudModel(g), ctl);
  assert.equal(r.toasts.length, 1);
  assert.match(r.toasts[0], /Dusk wins at the end of this round/);
  r = domWarnings(r.state, hudModel(g), ctl);
  assert.equal(r.toasts.length, 0, 'once per warning');
  g.dominate.dusk = 0;
  r = domWarnings(r.state, hudModel(g), ctl);
  g.dominate.dusk = g.rules.dominateRounds - 1;
  assert.equal(domWarnings(r.state, hudModel(g), ctl).toasts.length, 1, 'a new warning after a break');
  // the human side close to a win, or no human: no toast
  g.dominate = { dawn: g.rules.dominateRounds - 1, dusk: 0 };
  assert.equal(domWarnings({}, hudModel(g), ctl).toasts.length, 0);
  assert.equal(domWarnings({}, hudModel(g), { dawn: 'ai', dusk: 'ai' }).toasts.length, 0);
});
