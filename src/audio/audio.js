// Procedural audio for ECLIPSE GAMBIT. No files: all sound is made with WebAudio.
// Music is generated live by a look-ahead scheduler. All melodies are original.

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

// Scales as semitone offsets
const DORIAN = [0, 2, 3, 5, 7, 9, 10];
const MINOR_PENT = [0, 3, 5, 7, 10];
const PHRYGIAN = [0, 1, 3, 5, 7, 8, 10];

export const SFX_NAMES = [
  'ui', 'select', 'move', 'hover', 'invalid',
  'spell_blink', 'spell_mend', 'spell_bind', 'spell_tideturn', 'spell_transpose', 'spell_rekindle', 'spell_spirit',
  'combat_start', 'countdown', 'fight',
  'fire_melee', 'fire_bolt', 'fire_spread', 'fire_beam_charge', 'fire_beam', 'fire_nova', 'fire_orb', 'fire_cone', 'fire_wave',
  'hit', 'hit_heavy', 'block', 'death', 'pillar', 'victory', 'defeat', 'tide', 'turn',
  'dash', 'dodge', 'crit', 'kill', 'heartbeat',
];
export const MUSIC_MODES = ['title', 'board', 'combat', 'victory', 'none'];

// Minimum gap between two sounds of the same name (seconds) to avoid clipping.
const MIN_GAP = {
  hover: 0.06, fire_bolt: 0.035, fire_spread: 0.05, fire_cone: 0.07, hit: 0.04, hit_heavy: 0.06,
  block: 0.05, fire_melee: 0.05, move: 0.05, select: 0.04, ui: 0.03,
  dash: 0.06, dodge: 0.1, crit: 0.06, kill: 0.3, heartbeat: 0.5,
};
const MAX_SFX_VOICES = 40;

// ---- mix levels (set from dev/audio-levels.mjs measurements; run that script after any change)
// Default master level. All sound goes through: master -> glue compressor -> peak limiter -> soft clip.
export const MASTER_GAIN = 0.85;
const MUSIC_SCALE = 0.29;       // music bus = user music volume * this
const SFX_SCALE = 0.9;          // sfx bus = user sfx volume * this
const LOOP_TRIM_DB = -11;         // cone breath loop (sfxStart)
// Per-sound trim in dB, applied on the sfx stage. Frequent sounds are quiet, rare accents are loud.
export const SFX_TRIM_DB = { ui: 7, select: -8.5, move: -5.5, hover: 16, invalid: -9.5, spell_blink: -13, spell_mend: -14.5, spell_bind: -8.5, spell_tideturn: -14.5, spell_transpose: -9.5, spell_rekindle: -15, spell_spirit: -12.5, combat_start: -16.5, countdown: -8, fight: -13.5, fire_melee: -2.5, fire_bolt: -4.5, fire_spread: -8.5, fire_beam_charge: -13, fire_beam: -13.5, fire_nova: -14.5, fire_orb: -11.5, fire_cone: 5, fire_wave: -16, hit: -10, hit_heavy: -15.5, block: -12, death: -11, pillar: -10, victory: -13, defeat: -9, tide: -9.5, turn: -10.5, dash: -5.5, dodge: -15, crit: -9.5, kill: -13, heartbeat: -20 };
// Arena twists sfx (pickups, shield, last stand, ally strikes, arena zones). Trims from dev/audio-levels.mjs.
SFX_NAMES.push('pickup_spawn', 'pickup_heal', 'pickup_power', 'pickup_shield', 'pickup_haste', 'shield_break', 'last_stand', 'ally_call', 'ally_strike', 'zone_warn', 'zone_hit');
Object.assign(SFX_TRIM_DB, { pickup_spawn: -15.5, pickup_heal: -17, pickup_power: -9.5, pickup_shield: -13, pickup_haste: -10, shield_break: -15.5, last_stand: -15, ally_call: -8, ally_strike: -15.5, zone_warn: -15.5, zone_hit: -14.5 });
Object.assign(MIN_GAP, { pickup_spawn: 0.15, ally_call: 0.12, zone_warn: 0.12, zone_hit: 0.1, shield_break: 0.2, last_stand: 0.4 });
// Per music mode trim in dB.
export const MUSIC_TRIM_DB = { title: -8.5, board: -4.5, combat: -8.5, victory: -5.5 };
// Duel drama: versus card, knockout finisher, in-duel callouts.
SFX_NAMES.push('versus', 'finisher', 'callout');
Object.assign(SFX_TRIM_DB, { versus: -14, finisher: -15, callout: -6 });
Object.assign(MIN_GAP, { versus: 0.5, finisher: 0.8, callout: 0.3 });
const dbToGain = (d) => Math.pow(10, d / 20);

export function createAudio(opts = {}) {
  let ctx = opts.ctx || null;       // may be injected (OfflineAudioContext for tests)
  let master, musicBus, sfxBus, comp, reverbIn, delayIn, noiseBuf;
  let muted = false;
  let vol = { music: 0.7, sfx: 0.9 };
  let sfxVoices = 0;
  const lastPlayed = {};
  let ready = false;

  // ------------------------------------------------------------ graph setup
  function init() {
    if (ready) return true;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC({ latencyHint: 'interactive' });
    }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_GAIN;
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 14; comp.ratio.value = 5;
    comp.attack.value = 0.004; comp.release.value = 0.2;
    // Peak limiter (fast, hard) and a soft clipper as a last guard: output never goes above about -1 dBFS.
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -6; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
    const clip = ctx.createWaveShaper();
    const CEIL = 0.89, N = 2048, curve = new Float32Array(N);
    for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * 2 - 1; curve[i] = CEIL * Math.tanh(x / CEIL); } // unity gain for small signals, ceiling at CEIL
    clip.curve = curve; clip.oversample = '2x';
    master.connect(comp); comp.connect(lim); lim.connect(clip); clip.connect(ctx.destination);

    musicBus = ctx.createGain(); musicBus.gain.value = vol.music * MUSIC_SCALE;
    sfxBus = ctx.createGain(); sfxBus.gain.value = vol.sfx * SFX_SCALE;
    musicBus.connect(master); sfxBus.connect(master);
    // Danger filter (low HP): music bus -> lowpass -> master. setDanger() moves the cutoff.
    {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.9;
      musicBus.disconnect(); musicBus.connect(lp); lp.connect(master);
      musicBus.danger = lp;
    }

    // Reverb: convolver with a generated noise impulse that decays.
    // opts.noConvolver: tests in headless Chrome cannot render a ConvolverNode offline.
    let rev;
    if (opts.noConvolver) rev = ctx.createGain();
    else { rev = ctx.createConvolver(); rev.buffer = makeImpulse(2.6, 2.8); }
    const revOut = ctx.createGain(); revOut.gain.value = 0.55;
    reverbIn = ctx.createGain(); reverbIn.gain.value = 1;
    const revLp = ctx.createBiquadFilter(); revLp.type = 'lowpass'; revLp.frequency.value = 5200;
    reverbIn.connect(revLp); revLp.connect(rev); rev.connect(revOut); revOut.connect(master);

    // Feedback delay with a dark filter in the loop.
    const dly = ctx.createDelay(1.5); dly.delayTime.value = 0.375;
    const fb = ctx.createGain(); fb.gain.value = 0.34;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2400;
    delayIn = ctx.createGain(); delayIn.gain.value = 1;
    delayIn.connect(dly); dly.connect(dlp); if (!opts.noConvolver) { dlp.connect(fb); fb.connect(dly); } // headless test skips the feedback loop
    const dOut = ctx.createGain(); dOut.gain.value = 0.4;
    dlp.connect(dOut); dOut.connect(master); dOut.connect(reverbIn);

    // Shared white noise buffer
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    ready = true;
    return true;
  }

  function makeImpulse(seconds, decay) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (t < 0.01 ? t * 100 : 1);
      }
    }
    return buf;
  }

  // ------------------------------------------------------------ voice helpers
  // Build an output stage: gain -> (pan) -> dest, plus reverb / delay sends.
  function outStage(dest, { pan = 0, rev = 0.15, dly = 0, revDest = null, dlyDest = null } = {}) {
    const g = ctx.createGain();
    let tail = g;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p); tail = p;
    }
    tail.connect(dest);
    if (rev > 0) { const s = ctx.createGain(); s.gain.value = rev; tail.connect(s); s.connect(revDest || reverbIn); }
    if (dly > 0) { const s = ctx.createGain(); s.gain.value = dly; tail.connect(s); s.connect(dlyDest || delayIn); }
    return g;
  }

  // One oscillator note with an ADSR-like envelope.
  // o: type, f (Hz), t (start), dur, gain, a (attack), r (release), detune (cents),
  //    slide (target Hz at end), lp (lowpass Hz), lpEnd, q, out (node), fm ({ratio, depth})
  function tone(o) {
    const t = o.t, a = o.a ?? 0.005, r = o.r ?? 0.1, end = t + o.dur;
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t);
    if (o.slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.slide), end);
    if (o.detune) osc.detune.value = o.detune;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.gain ?? 0.2, t + a);
    g.gain.setTargetAtTime(0.0001, end, r / 3);
    let node = osc;
    let filt = null;
    if (o.lp) {
      filt = ctx.createBiquadFilter(); filt.type = 'lowpass';
      filt.frequency.setValueAtTime(o.lp, t);
      if (o.lpEnd) filt.frequency.exponentialRampToValueAtTime(Math.max(60, o.lpEnd), end);
      filt.Q.value = o.q ?? 0.7;
      osc.connect(filt); node = filt;
    }
    node.connect(g); g.connect(o.out);
    let mod = null;
    if (o.fm) {
      mod = ctx.createOscillator(); mod.type = 'sine';
      mod.frequency.value = o.f * o.fm.ratio;
      const md = ctx.createGain();
      md.gain.setValueAtTime(o.f * o.fm.depth, t);
      md.gain.exponentialRampToValueAtTime(Math.max(1, o.f * o.fm.depth * 0.05), end);
      mod.connect(md); md.connect(osc.frequency);
      mod.start(t); mod.stop(end + r + 0.05);
    }
    osc.start(t); osc.stop(end + r + 0.05);
    return osc;
  }

  // Filtered noise burst.
  // o: t, dur, gain, type ('lowpass'|'bandpass'|'highpass'), f, fEnd, q, a, out
  function noise(o) {
    const t = o.t, end = t + o.dur;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(o.f || 1000, t);
    if (o.fEnd) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.fEnd), end);
    f.Q.value = o.q ?? 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.gain ?? 0.2, t + (o.a ?? 0.003));
    g.gain.setTargetAtTime(0.0001, end - o.dur * 0.6, o.dur * 0.25);
    src.connect(f); f.connect(g); g.connect(o.out);
    src.start(t, Math.random() * 1.5); src.stop(end + 0.1);
    return src;
  }

  // Bell / glass tone: sine + FM partial.
  function bell(out, t, midi, gain = 0.12, dur = 1.6, bright = 1) {
    const f = mtof(midi);
    tone({ type: 'sine', f, t, dur, gain, a: 0.004, r: dur * 0.8, out, fm: { ratio: 3.5, depth: 1.2 * bright } });
    tone({ type: 'sine', f: f * 2.01, t, dur: dur * 0.5, gain: gain * 0.25, a: 0.003, r: dur * 0.4, out });
  }

  // Soft pad chord made of detuned oscillators.
  function pad(out, t, midis, dur, gain = 0.05, dark = false) {
    for (const m of midis) {
      for (const d of [-9, 8]) {
        tone({
          type: dark ? 'sawtooth' : 'triangle', f: mtof(m), t, dur, gain: gain, a: dur * 0.35, r: dur * 0.6,
          detune: d, lp: dark ? 700 : 1400, lpEnd: dark ? 1500 : 900, out,
        });
      }
    }
  }

  // Kick drum
  function kick(out, t, gain = 0.5) {
    tone({ type: 'sine', f: 150, slide: 42, t, dur: 0.16, gain, a: 0.001, r: 0.14, out });
    noise({ t, dur: 0.02, gain: gain * 0.3, type: 'highpass', f: 2500, out });
  }
  function snare(out, t, gain = 0.3) {
    noise({ t, dur: 0.18, gain, type: 'bandpass', f: 2200, q: 0.6, out });
    tone({ type: 'triangle', f: 210, slide: 150, t, dur: 0.1, gain: gain * 0.7, a: 0.001, r: 0.08, out });
  }
  function hat(out, t, gain = 0.08, open = false) {
    noise({ t, dur: open ? 0.16 : 0.04, gain, type: 'highpass', f: 7500, q: 0.5, out });
  }

  // ------------------------------------------------------------ music
  // Each mode has: bpm, stepsPerBeat, and step(n, t, bus, st) that schedules notes.
  const modes = {};

  // TITLE: slow mysterious pads and sparse bells. 56 bpm, 4 beats per bar.
  {
    const chords = [ // D dorian colour, roots in MIDI
      [50, 57, 60, 64], // Dm9-ish
      [46, 53, 57, 62], // Bb maj7
      [48, 55, 59, 62], // C add9
      [43, 50, 55, 58], // Gm7
    ];
    modes.title = {
      bpm: 56, spb: 2, // 8th-note grid
      step(n, t, bus, st) {
        const bar = Math.floor(n / 8), pos = n % 8;
        const chord = chords[bar % 4];
        if (pos === 0) {
          pad(bus.out, t, chord, 60 / 56 * 4 + 1.5, 0.045, false);
          tone({ type: 'sine', f: mtof(chord[0] - 12), t, dur: 4.2, gain: 0.16, a: 1.2, r: 2, out: bus.out });
        }
        if (Math.random() < (pos % 2 === 0 ? 0.32 : 0.14)) {
          st.walk = Math.max(0, Math.min(12, (st.walk ?? 6) + pick([-2, -1, -1, 1, 1, 2, 3])));
          const deg = st.walk;
          const midi = 62 + DORIAN[deg % 7] + 12 * Math.floor(deg / 7);
          bell(bus.send, t, midi, rnd(0.07, 0.12), rnd(1.6, 2.6), 1);
        }
        if (bar % 4 === 3 && pos === 4 && Math.random() < 0.6) bell(bus.send, t, 86 - pick([0, 2, 5]), 0.05, 3, 1.4);
      },
    };
  }

  // BOARD: calm strategic pulse. 84 bpm, 16th grid. Arpeggios evolve every 8 bars.
  {
    const prog = [
      { root: 45, tones: [0, 3, 7, 12, 15] },   // Am
      { root: 41, tones: [0, 4, 7, 12, 16] },   // F
      { root: 48, tones: [0, 4, 7, 12, 14] },   // C
      { root: 43, tones: [0, 4, 7, 11, 14] },   // G
    ];
    const patterns = [
      [0, 2, 1, 3, 2, 4, 3, 2],
      [0, 1, 2, 4, 3, 2, 1, 3],
      [4, 2, 3, 1, 2, 0, 1, 3],
    ];
    modes.board = {
      bpm: 84, spb: 4,
      step(n, t, bus, st) {
        const bar = Math.floor(n / 16), pos = n % 16;
        const evo = Math.floor(bar / 8);            // evolves every 8 bars
        const ch = prog[(bar + (evo % 2 ? 1 : 0)) % 4];
        const pat = patterns[evo % patterns.length];
        if (pos === 0) {
          pad(bus.out, t, [ch.root + 12, ch.root + 12 + ch.tones[1], ch.root + 12 + ch.tones[2]], 60 / 84 * 4 + 1, 0.032, false);
          tone({ type: 'sine', f: mtof(ch.root - 12), t, dur: 2.6, gain: 0.2, a: 0.02, r: 0.9, out: bus.out });
        }
        // soft pulse on beats 1 and 3
        if (pos === 0 || pos === 8) tone({ type: 'sine', f: 90, slide: 48, t, dur: 0.14, gain: 0.16, a: 0.002, r: 0.12, out: bus.out });
        // arpeggio on 8th notes, with light dropout so it breathes
        if (pos % 2 === 0) {
          const idx = pat[(pos / 2) % pat.length];
          const midi = ch.root + 24 + ch.tones[idx % ch.tones.length];
          const keep = 0.8 - (bar % 4 === 3 ? 0.25 : 0);
          if (Math.random() < keep) {
            tone({
              type: 'triangle', f: mtof(midi), t, dur: 0.18, gain: 0.07, a: 0.004, r: 0.25,
              lp: 2600, lpEnd: 700, out: bus.send,
            });
            tone({ type: 'sine', f: mtof(midi + 12), t, dur: 0.08, gain: 0.025, r: 0.2, out: bus.send });
          }
        }
        // occasional minor-pentatonic bell phrase on later evolutions
        if (evo >= 1 && pos === 12 && Math.random() < 0.5) {
          bell(bus.send, t, ch.root + 36 + pick(MINOR_PENT), 0.06, 2, 0.8);
        }
        // faint shaker texture
        if (pos % 4 === 2) hat(bus.out, t, 0.015 + evo * 0.004);
      },
    };
  }

  // COMBAT: driving, ~130 bpm, 16th grid. Kick, snare, hats, bass ostinato, stabs.
  {
    const roots = [40, 40, 41, 38]; // E, E, F, D   (E phrygian feel)
    const bassPat = [0, null, 0, 12, null, 0, 1, null, 0, null, 7, null, 0, 12, 3, null];
    modes.combat = {
      bpm: 130, spb: 4,
      step(n, t, bus, st) {
        const bar = Math.floor(n / 16), pos = n % 16;
        const root = roots[Math.floor(bar / 2) % 4];
        // drums
        if (pos % 4 === 0) kick(bus.out, t, 0.55);
        if (pos === 14 && bar % 2 === 1) kick(bus.out, t, 0.4);
        if (pos === 4 || pos === 12) snare(bus.out, t, 0.26);
        if (pos % 2 === 0) hat(bus.out, t, pos % 4 === 2 ? 0.09 : 0.05, pos === 10);
        if (pos % 2 === 1 && Math.random() < 0.35) hat(bus.out, t, 0.03);
        // bass ostinato
        const b = bassPat[pos];
        if (b !== null) {
          tone({ type: 'sawtooth', f: mtof(root + b), t, dur: 0.16, gain: 0.17, a: 0.003, r: 0.06, lp: 520, lpEnd: 160, q: 4, out: bus.out });
          tone({ type: 'sine', f: mtof(root + b - 12), t, dur: 0.16, gain: 0.18, a: 0.003, r: 0.06, out: bus.out });
        }
        // tension stab chord every 4 bars, rising riser on last beat of the 4th bar
        if (bar % 4 === 0 && pos === 0) {
          for (const iv of [0, 3, 7, 10]) tone({
            type: 'sawtooth', f: mtof(root + 24 + iv), t, dur: 0.5, gain: 0.04, a: 0.01, r: 0.5, detune: rnd(-12, 12),
            lp: 3200, lpEnd: 600, out: bus.send,
          });
        }
        if (bar % 4 === 3 && pos === 8) {
          const dur = 60 / 130 * 2;
          noise({ t, dur, gain: 0.08, type: 'bandpass', f: 400, fEnd: 6000, q: 2, a: dur * 0.8, out: bus.send });
        }
        // lead motif: phrygian line, sparse, on 2nd half of odd bars
        if (bar % 2 === 1 && pos % 2 === 0 && pos >= 8 && Math.random() < 0.7) {
          const deg = pick([0, 1, 3, 4, 5, 4, 3, 0]);
          tone({
            type: 'square', f: mtof(root + 36 + PHRYGIAN[deg % 7]), t, dur: 0.12, gain: 0.03, a: 0.005, r: 0.12,
            lp: 2200, out: bus.send,
          });
        }
        // low pulsing tension drone
        if (pos === 0) tone({ type: 'sawtooth', f: mtof(root - 12), t, dur: 60 / 130 * 4, gain: 0.05, a: 0.4, r: 0.4, lp: 200, out: bus.out });
      },
    };
  }

  // VICTORY: short fanfare then a warm pad bed.
  {
    // [step, midi, length in steps]  (8th grid, 112 bpm)
    const melody = [
      [0, 62, 1], [1, 66, 1], [2, 69, 2], [4, 74, 3], [7, 73, 1], [8, 74, 2], [10, 78, 2], [12, 81, 6],
    ];
    modes.victory = {
      bpm: 112, spb: 2, oneShot: true,
      step(n, t, bus) {
        const beat = 60 / 112 / 2;
        for (const [s, m, len] of melody) {
          if (s !== n) continue;
          const dur = len * beat;
          for (const d of [-7, 7]) tone({ type: 'sawtooth', f: mtof(m), t, dur, gain: 0.06, a: 0.012, r: 0.35, detune: d, lp: 2800, lpEnd: 1200, out: bus.send });
          bell(bus.send, t, m + 12, 0.07, dur + 1.2, 1);
          tone({ type: 'triangle', f: mtof(m - 24), t, dur, gain: 0.15, a: 0.01, r: 0.3, out: bus.out });
        }
        if (n === 0) kick(bus.out, t, 0.5);
        if (n === 12) { pad(bus.out, t, [50, 57, 62, 66, 69], 5, 0.05); kick(bus.out, t, 0.5); snare(bus.out, t, 0.25); }
        if (n >= 20 && n % 8 === 4 && Math.random() < 0.7) bell(bus.send, t, 74 + pick([0, 4, 7, 12]), 0.05, 2.5, 1);
      },
    };
  }

  // Scheduler state
  let cur = { name: 'none', bus: null };
  const sched = { nextTime: 0, step: 0, st: {}, timer: null };

  function makeBus() {
    // The reverb and delay sends of music go through their own fade gains (rv, dl) that follow the
    // bus gain: otherwise the music tail does not fade out or scale with the bus.
    const g = ctx.createGain(); g.gain.value = 0;
    g.connect(musicBus);
    const rv = ctx.createGain(); rv.gain.value = 0; rv.connect(reverbIn);
    const dl = ctx.createGain(); dl.gain.value = 0; dl.connect(delayIn);
    const out = outStage(g, { rev: 0.12, dly: 0, revDest: rv, dlyDest: dl });
    const send = outStage(g, { rev: 0.4, dly: 0.3, revDest: rv, dlyDest: dl });
    return { gain: g, all: [g, rv, dl], out, send };
  }

  function schedule(horizon) {
    const m = modes[cur.name];
    if (!m || !cur.bus) return;
    const stepDur = 60 / m.bpm / m.spb;
    let guard = 0;
    while (sched.nextTime < horizon && guard++ < 256) {
      if (!(m.oneShot && sched.step > 40)) m.step(sched.step, sched.nextTime, cur.bus, sched.st);
      sched.nextTime += stepDur;
      sched.step++;
    }
  }
  function tick() { if (ctx && cur.bus) schedule(ctx.currentTime + 0.18); }

  function setMusic(mode) {
    if (!MUSIC_MODES.includes(mode)) mode = 'none';
    wantedMusic = mode;
    if (!init()) return;
    if (mode === cur.name) return;
    const t = ctx.currentTime;
    // Fade out the old bus. Notes already scheduled ring out under the fade.
    if (cur.bus) {
      const old = cur.bus;
      for (const n of old.all) {
        n.gain.cancelScheduledValues(t);
        n.gain.setValueAtTime(n.gain.value, t);
        n.gain.linearRampToValueAtTime(0, t + 1.6);
      }
      setTimeout(() => { for (const n of old.all) { try { n.disconnect(); } catch (_) { /* ignore */ } } }, 5000);
    }
    cur = { name: mode, bus: null };
    if (mode === 'none') return;
    const bus = makeBus();
    const fade = mode === 'victory' ? 0.05 : 1.4;
    for (const n of bus.all) {
      n.gain.setValueAtTime(0, t);
      n.gain.linearRampToValueAtTime(dbToGain(MUSIC_TRIM_DB[mode] || 0), t + fade);
    }
    cur.bus = bus;
    sched.nextTime = t + 0.06; sched.step = 0; sched.st = {};
    if (!sched.timer && !opts.ctx) sched.timer = setInterval(tick, 25);
    tick();
  }
  let wantedMusic = 'none';

  // ------------------------------------------------------------ SFX
  // Side flavour: dawn bright and glassy, dusk dark and detuned.
  function flavor(side) {
    return side === 'dusk'
      ? { type: 'sawtooth', lp: 1800, det: 14, mul: 0.75, bright: 0.6 }
      : { type: 'triangle', lp: 6000, det: 0, mul: 1.0, bright: 1.2 };
  }

  const defs = {
    ui: (o, t, f) => tone({ type: 'sine', f: 880, slide: 1100, t, dur: 0.04, gain: 0.07, r: 0.05, out: o }),
    select: (o, t, f, p) => {
      const base = 660 * p;
      tone({ type: f.type, f: base, t, dur: 0.07, gain: 0.1, r: 0.1, lp: f.lp, out: o });
      tone({ type: 'sine', f: base * 1.5, t: t + 0.05, dur: 0.1, gain: 0.08, r: 0.18, out: o });
    },
    move: (o, t, f, p) => {
      noise({ t, dur: 0.14, gain: 0.07, type: 'bandpass', f: 500 * p, fEnd: 1400 * p, q: 1.2, out: o });
      tone({ type: 'sine', f: 180 * p, slide: 120 * p, t, dur: 0.1, gain: 0.12, r: 0.06, out: o });
    },
    hover: (o, t, f, p) => tone({ type: 'sine', f: 1500 * p, t, dur: 0.025, gain: 0.018, r: 0.04, out: o }),
    invalid: (o, t, f, p) => {
      tone({ type: 'square', f: 150 * p, t, dur: 0.1, gain: 0.07, r: 0.05, lp: 700, out: o });
      tone({ type: 'square', f: 112 * p, t: t + 0.09, dur: 0.14, gain: 0.07, r: 0.08, lp: 600, out: o });
    },
    spell_blink: (o, t) => {
      tone({ type: 'sine', f: 400, slide: 2400, t, dur: 0.18, gain: 0.12, r: 0.12, out: o });
      bell(o, t + 0.17, 96, 0.1, 0.8);
      noise({ t: t + 0.15, dur: 0.12, gain: 0.08, type: 'highpass', f: 4000, out: o });
    },
    spell_mend: (o, t) => [72, 76, 79, 84].forEach((m, i) => bell(o, t + i * 0.08, m, 0.09, 1.2)),
    spell_bind: (o, t) => {
      tone({ type: 'sawtooth', f: 330, slide: 70, t, dur: 0.5, gain: 0.1, r: 0.2, lp: 1200, lpEnd: 200, out: o });
      noise({ t, dur: 0.3, gain: 0.06, type: 'bandpass', f: 3000, fEnd: 400, out: o });
      tone({ type: 'square', f: 70, t: t + 0.4, dur: 0.15, gain: 0.12, r: 0.1, lp: 300, out: o });
    },
    spell_tideturn: (o, t) => {
      tone({ type: 'sine', f: 110, slide: 440, t, dur: 0.9, gain: 0.16, a: 0.3, r: 0.5, out: o });
      tone({ type: 'sine', f: 440, slide: 110, t, dur: 0.9, gain: 0.1, a: 0.3, r: 0.5, out: o });
      noise({ t, dur: 1.0, gain: 0.07, type: 'bandpass', f: 300, fEnd: 5000, q: 1.5, a: 0.6, out: o });
      bell(o, t + 0.85, 88, 0.1, 2);
    },
    spell_transpose: (o, t) => {
      tone({ type: 'sine', f: 600, slide: 1200, t, dur: 0.12, gain: 0.1, out: o });
      tone({ type: 'sine', f: 1200, slide: 600, t: t + 0.12, dur: 0.12, gain: 0.1, out: o });
      bell(o, t + 0.24, 91, 0.08, 0.7);
    },
    spell_rekindle: (o, t) => {
      noise({ t, dur: 0.5, gain: 0.08, type: 'lowpass', f: 500, fEnd: 3000, a: 0.3, out: o });
      [60, 67, 72, 79, 84].forEach((m, i) => bell(o, t + 0.15 + i * 0.07, m, 0.08, 1.4));
    },
    spell_spirit: (o, t) => {
      tone({ type: 'sawtooth', f: 90, slide: 220, t, dur: 0.7, gain: 0.12, a: 0.2, r: 0.4, lp: 800, out: o });
      noise({ t, dur: 0.6, gain: 0.1, type: 'bandpass', f: 800, fEnd: 2500, q: 3, a: 0.3, out: o });
      bell(o, t + 0.5, 79, 0.1, 1.8);
      bell(o, t + 0.62, 86, 0.08, 1.8);
    },
    combat_start: (o, t) => {
      tone({ type: 'sawtooth', f: 55, slide: 110, t, dur: 0.9, gain: 0.16, a: 0.5, r: 0.5, lp: 400, out: o });
      noise({ t, dur: 0.9, gain: 0.1, type: 'bandpass', f: 200, fEnd: 4000, q: 2, a: 0.7, out: o });
      kick(o, t + 0.85, 0.6);
    },
    countdown: (o, t, f, p) => {
      tone({ type: 'sine', f: 520 * p, t, dur: 0.14, gain: 0.16, r: 0.12, out: o });
      tone({ type: 'sine', f: 1040 * p, t, dur: 0.08, gain: 0.05, r: 0.1, out: o });
    },
    fight: (o, t) => {
      kick(o, t, 0.6);
      [0, 7, 12].forEach((iv) => tone({ type: 'sawtooth', f: mtof(64 + iv), t, dur: 0.4, gain: 0.07, r: 0.35, lp: 3000, out: o }));
      noise({ t, dur: 0.3, gain: 0.1, type: 'highpass', f: 3000, out: o });
    },
    // arena attacks
    fire_melee: (o, t, f, p) => {
      noise({ t, dur: 0.16, gain: 0.16, type: 'bandpass', f: 900 * p, fEnd: 3200 * p, q: 1, out: o });
      tone({ type: f.type, f: 200 * p, slide: 90 * p, t, dur: 0.1, gain: 0.08, lp: f.lp, out: o });
    },
    fire_bolt: (o, t, f, p) => {
      tone({ type: f.type, f: 1100 * p, slide: 280 * p, t, dur: 0.12, gain: 0.1 * f.mul, r: 0.06, lp: f.lp, out: o, detune: f.det });
      noise({ t, dur: 0.03, gain: 0.05, type: 'highpass', f: 4000, out: o });
    },
    fire_spread: (o, t, f, p) => {
      for (let i = 0; i < 3; i++) {
        tone({ type: f.type, f: (900 + i * 130) * p, slide: 300 * p, t: t + i * 0.012, dur: 0.14, gain: 0.07, r: 0.08, lp: f.lp, out: o, detune: f.det * (i - 1) });
      }
      noise({ t, dur: 0.1, gain: 0.07, type: 'bandpass', f: 2200, out: o });
    },
    fire_beam_charge: (o, t, f, p) => {
      tone({ type: f.type, f: 180 * p, slide: 1400 * p, t, dur: 0.35, gain: 0.1, a: 0.2, r: 0.1, lp: f.lp, out: o });
      noise({ t, dur: 0.35, gain: 0.05, type: 'highpass', f: 1500, fEnd: 8000, a: 0.3, out: o });
    },
    fire_beam: (o, t, f, p) => {
      tone({ type: 'sawtooth', f: 320 * p, t, dur: 0.5, gain: 0.1, a: 0.01, r: 0.3, lp: 3500, lpEnd: 600, out: o, detune: f.det });
      tone({ type: 'sine', f: 160 * p, t, dur: 0.5, gain: 0.14, a: 0.01, r: 0.3, out: o });
      noise({ t, dur: 0.45, gain: 0.1, type: 'bandpass', f: 4000, fEnd: 1200, q: 0.7, out: o });
    },
    fire_nova: (o, t, f, p) => {
      tone({ type: 'sine', f: 300 * p, slide: 60 * p, t, dur: 0.4, gain: 0.2, a: 0.004, r: 0.25, out: o });
      noise({ t, dur: 0.45, gain: 0.14, type: 'bandpass', f: 2500, fEnd: 300, q: 0.7, out: o });
      bell(o, t, f.bright > 1 ? 88 : 76, 0.05, 0.9);
    },
    fire_orb: (o, t, f, p) => {
      tone({ type: f.type, f: 220 * p, slide: 520 * p, t, dur: 0.3, gain: 0.1 * f.mul, a: 0.03, r: 0.2, lp: f.lp, out: o, fm: { ratio: 1.5, depth: 1.5 } });
      tone({ type: 'sine', f: 880 * p, t, dur: 0.15, gain: 0.04, out: o });
    },
    fire_cone: (o, t, f, p) => { // short grain; repeat it for a breath loop
      noise({ t, dur: 0.14, gain: 0.07, type: 'bandpass', f: 1200 * p, fEnd: 700, q: 0.9, a: 0.03, out: o });
    },
    fire_wave: (o, t, f, p) => {
      tone({ type: 'sine', f: 90 * p, slide: 38, t, dur: 0.55, gain: 0.3, a: 0.01, r: 0.3, out: o });
      noise({ t, dur: 0.5, gain: 0.14, type: 'lowpass', f: 1400, fEnd: 120, q: 0.7, out: o });
    },
    hit: (o, t, f, p) => {
      noise({ t, dur: 0.09, gain: 0.2, type: 'bandpass', f: 1800 * p, fEnd: 500, q: 0.8, out: o });
      tone({ type: 'sine', f: 240 * p, slide: 90, t, dur: 0.1, gain: 0.2, r: 0.06, out: o });
    },
    hit_heavy: (o, t, f, p) => {
      noise({ t, dur: 0.25, gain: 0.26, type: 'lowpass', f: 2200, fEnd: 150, q: 0.8, out: o });
      tone({ type: 'sine', f: 130 * p, slide: 36, t, dur: 0.3, gain: 0.34, a: 0.002, r: 0.2, out: o });
      noise({ t, dur: 0.05, gain: 0.15, type: 'highpass', f: 3000, out: o });
    },
    block: (o, t, f, p) => {
      bell(o, t, 84 + (p > 1 ? 2 : 0), 0.07, 0.35, 1.5);
      noise({ t, dur: 0.04, gain: 0.1, type: 'highpass', f: 5000, out: o });
    },
    death: (o, t, f, p) => {
      tone({ type: f.type, f: 440 * p, slide: 55, t, dur: 0.9, gain: 0.14, a: 0.01, r: 0.4, lp: 2200, lpEnd: 200, out: o, detune: f.det });
      noise({ t, dur: 0.8, gain: 0.14, type: 'lowpass', f: 3000, fEnd: 100, out: o });
      tone({ type: 'sine', f: 80, slide: 30, t: t + 0.05, dur: 0.6, gain: 0.3, r: 0.3, out: o });
    },
    // dodge-dash: short air whoosh that rises
    dash: (o, t, f, p) => {
      noise({ t, dur: 0.2, gain: 0.22, type: 'bandpass', f: 500 * p, fEnd: 2800 * p, q: 1.3, a: 0.03, out: o });
      tone({ type: 'sine', f: 240 * p, slide: 120 * p, t, dur: 0.12, gain: 0.08, r: 0.08, out: o });
    },
    // attack avoided: two bright glass notes
    dodge: (o, t, f, p) => {
      bell(o, t, f.bright > 1 ? 88 : 86, 0.08, 0.5, 1.4);
      bell(o, t + 0.07, f.bright > 1 ? 95 : 93, 0.06, 0.7, 1.4);
      noise({ t, dur: 0.08, gain: 0.04, type: 'highpass', f: 6500, out: o });
    },
    // critical hit: metal clang on top of the hit
    crit: (o, t, f, p) => {
      bell(o, t, 79, 0.1, 0.55, 2.4);
      noise({ t, dur: 0.06, gain: 0.18, type: 'highpass', f: 3500, out: o });
      tone({ type: 'sine', f: 190 * p, slide: 55, t, dur: 0.22, gain: 0.26, a: 0.002, r: 0.15, out: o });
    },
    // knockout: deep boom with a long low bell
    kill: (o, t, f, p) => {
      tone({ type: 'sine', f: 72 * p, slide: 28, t, dur: 0.9, gain: 0.42, a: 0.004, r: 0.5, out: o });
      noise({ t, dur: 0.9, gain: 0.16, type: 'lowpass', f: 1200, fEnd: 80, q: 0.7, out: o });
      noise({ t, dur: 0.05, gain: 0.14, type: 'highpass', f: 3000, out: o });
      bell(o, t + 0.04, 50, 0.1, 2.4, 0.6);
    },
    // low HP: soft double thump
    heartbeat: (o, t) => {
      tone({ type: 'sine', f: 64, slide: 40, t, dur: 0.1, gain: 0.28, a: 0.004, r: 0.1, lp: 300, out: o });
      tone({ type: 'sine', f: 58, slide: 38, t: t + 0.22, dur: 0.09, gain: 0.2, a: 0.004, r: 0.1, lp: 300, out: o });
    },
    pillar: (o, t, f, p) => {
      tone({ type: 'sine', f: 70 * p, slide: 45, t, dur: 0.35, gain: 0.2, a: 0.05, r: 0.3, out: o });
      noise({ t, dur: 0.35, gain: 0.08, type: 'lowpass', f: 600, fEnd: 200, a: 0.1, out: o });
    },
    victory: (o, t) => {
      [62, 66, 69, 74, 78, 81].forEach((m, i) => bell(o, t + i * 0.09, m, 0.09, 1.5));
      kick(o, t, 0.4);
    },
    defeat: (o, t) => {
      [57, 53, 50, 45].forEach((m, i) => tone({ type: 'sawtooth', f: mtof(m), t: t + i * 0.22, dur: 0.5, gain: 0.07, r: 0.4, lp: 900, out: o }));
      tone({ type: 'sine', f: 55, t: t + 0.7, dur: 1.2, gain: 0.2, a: 0.1, r: 0.8, out: o });
    },
    // board capture: glass and stone break (the loser shatters)
    capture_crash: (o, t, f, p) => {
      noise({ t, dur: 0.06, gain: 0.22, type: 'highpass', f: 2500, out: o });
      noise({ t: t + 0.01, dur: 0.38, gain: 0.12, type: 'bandpass', f: 5200 * p, fEnd: 1800, q: 0.9, a: 0.004, out: o });
      [91, 96, 98, 103].forEach((m, i) => bell(o, t + 0.012 * i + Math.random() * 0.02, m + (f.bright > 1 ? 0 : -3), 0.05, 0.35 + 0.1 * i, 2.2));
      tone({ type: 'sine', f: 150 * p, slide: 48, t, dur: 0.22, gain: 0.26, a: 0.002, r: 0.15, out: o });
    },
    // board capture: the winner lands on the square (low thud)
    capture_land: (o, t, f, p) => {
      tone({ type: 'sine', f: 95 * p, slide: 38, t, dur: 0.24, gain: 0.4, a: 0.002, r: 0.16, out: o });
      noise({ t, dur: 0.16, gain: 0.16, type: 'lowpass', f: 900, fEnd: 120, q: 0.7, a: 0.002, out: o });
      noise({ t, dur: 0.03, gain: 0.06, type: 'bandpass', f: 2400, out: o });
    },
    // board announcer, tier 2 callout: soft bell over a low drum
    herald: (o, t, f) => {
      tone({ type: 'sine', f: 70, slide: 46, t, dur: 0.45, gain: 0.3, a: 0.004, r: 0.3, out: o });
      noise({ t, dur: 0.3, gain: 0.07, type: 'lowpass', f: 500, fEnd: 90, a: 0.004, out: o });
      const m = f.bright > 1 ? [74, 81] : [69, 76];
      bell(o, t + 0.02, m[0], 0.08, 1.6, 0.9);
      bell(o, t + 0.11, m[1], 0.06, 1.8, 0.9);
    },
    tide: (o, t) => {
      noise({ t, dur: 1.2, gain: 0.1, type: 'bandpass', f: 350, fEnd: 1500, q: 1.2, a: 0.6, out: o });
      tone({ type: 'sine', f: 196, t, dur: 1.2, gain: 0.08, a: 0.5, r: 0.6, out: o });
      bell(o, t + 0.5, 79, 0.06, 1.8);
    },
    turn: (o, t, f) => {
      const m = f.bright > 1 ? [76, 83] : [64, 71];
      bell(o, t, m[0], 0.09, 0.9, f.bright);
      bell(o, t + 0.09, m[1], 0.07, 1.1, f.bright);
    },
  };
  Object.assign(defs, {
    // versus card: low boom with a metal ring on top
    versus: (o, t) => {
      tone({ type: 'sine', f: 62, slide: 34, t, dur: 0.7, gain: 0.4, a: 0.004, r: 0.5, out: o });
      noise({ t, dur: 0.35, gain: 0.12, type: 'lowpass', f: 900, fEnd: 90, out: o });
      noise({ t, dur: 0.04, gain: 0.1, type: 'highpass', f: 3500, out: o });
      bell(o, t + 0.02, 69, 0.08, 1.3, 2.2);
      bell(o, t + 0.02, 76, 0.05, 1.1, 2.6);
    },
    // knockout: a sub drop and a reversed swell that pulls into the freeze
    finisher: (o, t) => {
      tone({ type: 'sine', f: 110, slide: 26, t, dur: 1.1, gain: 0.42, a: 0.004, r: 0.6, out: o });
      noise({ t, dur: 0.6, gain: 0.1, type: 'bandpass', f: 400, fEnd: 5000, q: 1.4, a: 0.55, out: o });
      tone({ type: 'sawtooth', f: 220, slide: 880, t, dur: 0.55, gain: 0.05, a: 0.5, r: 0.06, lp: 1800, out: o });
      bell(o, t + 0.55, 57, 0.08, 2.2, 0.8);
    },
    // in-duel callout (FIRST BLOOD, COMBO): short brass hit
    callout: (o, t) => {
      for (const [m, d] of [[55, -8], [62, 6], [67, 0]]) tone({ type: 'sawtooth', f: mtof(m), t, dur: 0.16, gain: 0.07, a: 0.012, r: 0.2, detune: d, lp: 2600, lpEnd: 900, out: o });
      tone({ type: 'sine', f: 98, slide: 60, t, dur: 0.12, gain: 0.22, a: 0.003, r: 0.1, out: o });
    },
  });

  const alias = { 'sfx:ui': 'ui' };
  Object.assign(defs, {
    // an orb appears: soft rising glass shimmer
    pickup_spawn: (o, t) => {
      bell(o, t, 84, 0.05, 0.8, 0.8);
      bell(o, t + 0.08, 91, 0.04, 0.9, 0.8);
      noise({ t, dur: 0.35, gain: 0.03, type: 'highpass', f: 5000, fEnd: 9000, a: 0.15, out: o });
    },
    // heal: warm rising major arpeggio
    pickup_heal: (o, t) => {
      [67, 71, 74, 79].forEach((m, i) => bell(o, t + i * 0.055, m, 0.08, 0.9, 0.7));
      tone({ type: 'sine', f: 196, slide: 392, t, dur: 0.3, gain: 0.08, a: 0.03, r: 0.25, out: o });
    },
    // overcharge: ember whoosh up into a low growl
    pickup_power: (o, t, f, p) => {
      noise({ t, dur: 0.3, gain: 0.1, type: 'bandpass', f: 400 * p, fEnd: 2600 * p, q: 1.4, a: 0.08, out: o });
      tone({ type: 'sawtooth', f: 82 * p, slide: 164 * p, t, dur: 0.35, gain: 0.08, a: 0.05, r: 0.25, lp: 900, lpEnd: 2400, out: o });
      bell(o, t + 0.22, 76, 0.06, 0.7, 1.4);
    },
    // aegis: glassy shimmer with a soft hum
    pickup_shield: (o, t) => {
      bell(o, t, 88, 0.06, 1.0, 1.6);
      bell(o, t + 0.05, 95, 0.04, 1.1, 1.6);
      tone({ type: 'sine', f: 330, t, dur: 0.5, gain: 0.06, a: 0.06, r: 0.4, fm: { ratio: 2.01, depth: 0.3 }, out: o });
    },
    // haste: quick bright up sweep with two light ticks
    pickup_haste: (o, t, f, p) => {
      tone({ type: 'triangle', f: 500 * p, slide: 1800 * p, t, dur: 0.16, gain: 0.07, r: 0.08, out: o });
      noise({ t, dur: 0.18, gain: 0.07, type: 'bandpass', f: 1500, fEnd: 6000, q: 1.2, a: 0.02, out: o });
      bell(o, t + 0.12, 93, 0.04, 0.4, 1.2);
      bell(o, t + 0.19, 96, 0.035, 0.4, 1.2);
    },
    // shield breaks: glass shatter
    shield_break: (o, t) => {
      noise({ t, dur: 0.3, gain: 0.14, type: 'highpass', f: 3000, fEnd: 7000, out: o });
      [96, 91, 99, 88].forEach((m, i) => bell(o, t + i * 0.025, m, 0.045, 0.4, 2.2));
      tone({ type: 'sine', f: 220, slide: 90, t, dur: 0.2, gain: 0.1, r: 0.12, out: o });
    },
    // last stand: low drum hit and a minor horn swell
    last_stand: (o, t) => {
      kick(o, t, 0.22);
      tone({ type: 'sawtooth', f: mtof(45), t: t + 0.04, dur: 0.7, gain: 0.07, a: 0.12, r: 0.5, lp: 600, lpEnd: 1500, out: o, detune: -6 });
      tone({ type: 'sawtooth', f: mtof(52), t: t + 0.04, dur: 0.7, gain: 0.05, a: 0.12, r: 0.5, lp: 600, lpEnd: 1500, out: o, detune: 6 });
      tone({ type: 'sine', f: 55, t, dur: 0.6, gain: 0.1, a: 0.03, r: 0.4, out: o });
    },
    // ally call: two short bright horn notes (side flavour)
    ally_call: (o, t, f, p) => {
      const b = f.bright > 1 ? 72 : 67;
      tone({ type: f.type, f: mtof(b) * p, t, dur: 0.1, gain: 0.07, a: 0.01, r: 0.08, lp: f.lp, out: o });
      tone({ type: f.type, f: mtof(b + 7) * p, t: t + 0.11, dur: 0.16, gain: 0.07, a: 0.01, r: 0.14, lp: f.lp, out: o });
      noise({ t, dur: 0.25, gain: 0.03, type: 'bandpass', f: 2400, q: 2, out: o });
    },
    // ally strike lands: falling whistle into a deep thump
    ally_strike: (o, t, f, p) => {
      tone({ type: 'sine', f: 1600 * p, slide: 300 * p, t, dur: 0.12, gain: 0.05, r: 0.04, out: o });
      noise({ t: t + 0.08, dur: 0.3, gain: 0.16, type: 'lowpass', f: 1800, fEnd: 160, q: 0.8, out: o });
      tone({ type: 'sine', f: 110 * p, slide: 40, t: t + 0.08, dur: 0.3, gain: 0.26, a: 0.002, r: 0.2, out: o });
    },
    // a floor zone warns: low rumble with a soft rising hiss
    zone_warn: (o, t) => {
      tone({ type: 'sine', f: 60, slide: 90, t, dur: 0.6, gain: 0.12, a: 0.2, r: 0.3, out: o });
      noise({ t, dur: 0.6, gain: 0.05, type: 'bandpass', f: 600, fEnd: 2400, q: 1.5, a: 0.4, out: o });
    },
    // a vent erupts or a storm bolt hits: crackle and boom
    zone_hit: (o, t, f, p) => {
      noise({ t, dur: 0.05, gain: 0.14, type: 'highpass', f: 4000, out: o });
      noise({ t, dur: 0.45, gain: 0.14, type: 'lowpass', f: 2600, fEnd: 200, q: 0.7, out: o });
      tone({ type: 'sine', f: 90 * p, slide: 34, t, dur: 0.4, gain: 0.24, a: 0.003, r: 0.25, out: o });
    },
  });

  function sfx(name, o = {}) {
    if (muted || !ready) return;
    const def = defs[alias[name] || name];
    if (!def) return;
    const t0 = ctx.currentTime;
    const gap = MIN_GAP[name] || 0;
    if (gap && t0 - (lastPlayed[name] || -9) < gap) return;
    if (sfxVoices >= MAX_SFX_VOICES) return;
    lastPlayed[name] = t0;
    sfxVoices++;
    // Release the voice slot after a short budget; individual notes clean up themselves.
    setTimeout(() => { sfxVoices = Math.max(0, sfxVoices - 1); }, 450);
    const pitch = (o.pitch ?? 1) * (name === 'hover' || name === 'countdown' || name === 'heartbeat' ? 1 : rnd(0.96, 1.04));
    const stage = outStage(sfxBus, { pan: o.pan || 0, rev: name === 'kill' ? 0.3 : 0.16, dly: name.startsWith('spell') || name === 'turn' ? 0.12 : 0 });
    stage.gain.value = dbToGain(SFX_TRIM_DB[alias[name] || name] || 0);
    try { def(stage, t0 + 0.005, flavor(o.side), pitch); } catch (e) { console.warn('sfx error', name, e); }
  }

  // Looping sounds: sfxStart returns a handle for sfxStop. Used for the cone breath.
  const loops = new Map();
  let loopId = 0;
  function sfxStart(name, o = {}) {
    if (muted || !ready) return 0;
    const id = ++loopId;
    const stage = outStage(sfxBus, { pan: o.pan || 0, rev: 0.1 });
    stage.gain.value = dbToGain(LOOP_TRIM_DB);
    const t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = o.side === 'dusk' ? 700 : 1400; f.Q.value = 0.9;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 7;
    const lg = ctx.createGain(); lg.gain.value = 250; lfo.connect(lg); lg.connect(f.frequency);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.1, t + 0.08);
    src.connect(f); f.connect(g); g.connect(stage);
    src.start(t); lfo.start(t);
    loops.set(id, { src, lfo, g, stage });
    return id;
  }
  function sfxStop(id) {
    const l = loops.get(id);
    if (!l) return;
    loops.delete(id);
    const t = ctx.currentTime;
    l.g.gain.cancelScheduledValues(t);
    l.g.gain.setValueAtTime(l.g.gain.value, t);
    l.g.gain.linearRampToValueAtTime(0.0001, t + 0.12);
    l.src.stop(t + 0.15); l.lfo.stop(t + 0.15);
  }

  // ------------------------------------------------------------ public API
  return {
    // Call from a user gesture (click / touchend). Creates and resumes the context.
    unlock() {
      if (!init()) return;
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
      // iOS: play one silent buffer so the page is allowed to make sound.
      try {
        const b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource();
        s.buffer = b; s.connect(ctx.destination); s.start(0);
      } catch (_) { /* ignore */ }
      if (wantedMusic !== 'none' && cur.name !== wantedMusic) { const w = wantedMusic; cur = { name: 'none', bus: null }; setMusic(w); }
    },
    setMusic,
    // Music duck: drop the music to `level` (0..1) for `seconds`, then bring it back smoothly.
    duck(level = 0.3, seconds = 1) {
      if (!ready || !musicBus) return;
      const t = ctx.currentTime, g = musicBus.gain;
      g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
      g.setTargetAtTime(vol.music * MUSIC_SCALE * Math.max(0, Math.min(1, level)), t, 0.03);
      // Restore to the music volume at that time (setVolume can change it during the duck).
      clearTimeout(musicBus._duckT);
      musicBus._duckT = setTimeout(() => {
        if (musicBus) musicBus.gain.setTargetAtTime(vol.music * MUSIC_SCALE, ctx.currentTime, 0.25);
      }, Math.max(0.05, seconds) * 1000);
    },
    // Low HP danger: the music goes dull (lowpass 900 Hz) while on. 0.4 s ramp.
    setDanger(on) {
      const lp = ready && musicBus && musicBus.danger;
      if (!lp || lp._on === !!on) return;
      lp._on = !!on;
      const t = ctx.currentTime, f = lp.frequency;
      f.cancelScheduledValues(t); f.setValueAtTime(Math.max(20, f.value), t);
      f.exponentialRampToValueAtTime(on ? 900 : 20000, t + 0.4);
    },
    sfx,
    sfxStart,
    sfxStop,
    setMuted(b) {
      muted = !!b;
      if (master) master.gain.setTargetAtTime(muted ? 0 : MASTER_GAIN, ctx.currentTime, 0.03);
    },
    get muted() { return muted; },
    setVolume(music, sfxVol) {
      if (music != null) vol.music = Math.max(0, Math.min(1, music));
      if (sfxVol != null) vol.sfx = Math.max(0, Math.min(1, sfxVol));
      if (ready) {
        musicBus.gain.setTargetAtTime(vol.music * MUSIC_SCALE, ctx.currentTime, 0.05);
        sfxBus.gain.setTargetAtTime(vol.sfx * SFX_SCALE, ctx.currentTime, 0.05);
      }
    },
    // Pause / resume the context (e.g. tab hidden).
    suspend() { if (ctx && ctx.suspend) ctx.suspend().catch(() => {}); },
    resume() { if (ctx && ctx.resume) ctx.resume().catch(() => {}); },
    // ---- test helpers
    get context() { return ctx; },
    get sfxNames() { return SFX_NAMES.slice(); },
    // Make sure the graph exists, then schedule music up to a time (for offline tests).
    _init: init,
    _schedule: schedule,
  };
}

// Board feel sounds (capture cinematic, board announcer). Trims from dev/audio-levels.mjs.
SFX_NAMES.push('capture_crash', 'capture_land', 'herald');
Object.assign(SFX_TRIM_DB, { capture_crash: -11.5, capture_land: -13, herald: -14.5 });
Object.assign(MIN_GAP, { capture_crash: 0.08, capture_land: 0.1, herald: 0.4 });
