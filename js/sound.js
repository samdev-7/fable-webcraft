// Procedural WebAudio sound effects (no external assets).
'use strict';

const Sfx = (() => {
  let ctx = null, master = null, noiseBuf = null;
  let volume = 0.7;

  function ensure() {
    if (ctx) return true;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = volume;
      master.connect(ctx.destination);
      const len = ctx.sampleRate * 1;
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { return false; }
    return true;
  }

  function resume() { if (ensure() && ctx.state === 'suspended') ctx.resume(); }
  function setVolume(v) { volume = v; if (master) master.gain.value = v; }

  // filtered noise burst
  function burst(freq, dur, gain, q = 1, type = 'lowpass', pitchEnd = null) {
    if (!ensure() || ctx.state === 'suspended') return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (pitchEnd) f.frequency.exponentialRampToValueAtTime(pitchEnd, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  function tone(freq, dur, gain, type = 'sine', freqEnd = null) {
    if (!ensure() || ctx.state === 'suspended') return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.05);
  }

  // material -> [filterFreq, durMult, gainMult]
  const MATS = {
    stone: [620, 1.0, 1.0], wood: [380, 1.1, 1.0], gravel: [900, 1.1, 0.9],
    grass: [1100, 0.9, 0.8], sand: [1500, 0.8, 0.7], glass: [2600, 0.7, 0.9],
    snow: [1300, 0.9, 0.6], cloth: [800, 0.9, 0.6],
  };
  function matOf(blockId) {
    const blk = Blocks[blockId];
    return MATS[blk ? blk.sound : 'stone'] || MATS.stone;
  }

  function dig(blockId) { // mining hit
    const [f, d, g] = matOf(blockId);
    burst(f * (0.9 + Math.random() * 0.2), 0.09 * d, 0.25 * g);
  }
  function breakBlock(blockId) {
    const [f, d, g] = matOf(blockId);
    burst(f * 0.8 * (0.9 + Math.random() * 0.2), 0.22 * d, 0.45 * g);
    if (Blocks[blockId] && Blocks[blockId].sound === 'glass') burst(3600, 0.3, 0.3, 4, 'bandpass');
  }
  function place(blockId) {
    const [f, d, g] = matOf(blockId);
    burst(f * (0.95 + Math.random() * 0.15), 0.13 * d, 0.4 * g);
  }
  function step(blockId) {
    const [f, d, g] = matOf(blockId);
    burst(f * 1.2 * (0.9 + Math.random() * 0.25), 0.07 * d, 0.12 * g);
  }
  function pop() { tone(320, 0.12, 0.25, 'sine', 760); }
  function hurt() { tone(210, 0.14, 0.3, 'square', 150); }
  function splash() { burst(900, 0.4, 0.3, 2, 'bandpass', 500); }
  function eat() { burst(700 + Math.random() * 300, 0.08, 0.25, 1.5, 'bandpass'); }
  function burp() { tone(160, 0.25, 0.3, 'sawtooth', 90); }
  function click() { burst(1800, 0.035, 0.25, 2, 'bandpass'); }
  function toolBreak() { burst(1200, 0.25, 0.4, 3, 'bandpass', 400); }
  function fizz() { burst(2200, 0.5, 0.35, 1, 'highpass', 800); }
  function bubble() { tone(420, 0.09, 0.12, 'sine', 700); }

  return { resume, setVolume, dig, breakBlock, place, step, pop, hurt, splash, eat, burp, click, toolBreak, fizz, bubble, get volume() { return volume; } };
})();
