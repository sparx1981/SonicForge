import type { Patch } from '../../server/types.js';

export const metadata: Patch['metadata'] = {
  id: 'kick-ball', name: 'Ball Kick', mode: 'one-shot', durationSec: 0.32,
  params: [
    { id: 'intensity', label: 'Intensity', min: 0, max: 1, default: 0.8 },
    { id: 'pitch', label: 'Body pitch', min: 0.5, max: 2, default: 1, step: 0.01 },
    { id: 'attack', label: 'Attack', min: 2, max: 12, default: 3, unit: 'ms', step: 1 },
    { id: 'decay', label: 'Decay', min: 0.3, max: 1, default: 1, step: 0.01 },
    { id: 'brightness', label: 'Tail brightness', min: 160, max: 4000, default: 420, unit: 'Hz' },
  ],
};

export const createSound: Patch['createSound'] = (ctx, destination, initial = {}) => {
  const master = ctx.createGain();
  master.gain.value = (initial.intensity ?? 0.8) * 0.8;
  master.connect(destination);
  const body = ctx.createOscillator();
  const contact = ctx.createOscillator();
  contact.type = 'triangle';
  const tail = ctx.createBufferSource();
  const buffer = ctx.createBuffer(1, Math.ceil(0.30 * ctx.sampleRate), ctx.sampleRate);
  let seed = 812;
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed / 2147483648 - 1;
  }
  tail.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = initial.brightness ?? 420;
  let pitch = initial.pitch ?? 1;
  let attack = (initial.attack ?? 3) / 1000;
  let decay = initial.decay ?? 1;
  tail.connect(filter);

  function layer(source: AudioScheduledSourceNode, input: AudioNode, time: number, gain: number, length: number) {
    const envelope = ctx.createGain();
    input.connect(envelope).connect(master);
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(gain, time + Math.min(attack, length * 0.45));
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + length);
    source.start(time);
    source.stop(time + length);
  }

  return {
    start(time = ctx.currentTime) {
      body.frequency.setValueAtTime(170 * pitch, time);
      body.frequency.exponentialRampToValueAtTime(54 * pitch, time + 0.075);
      contact.frequency.setValueAtTime(780, time);
      contact.frequency.exponentialRampToValueAtTime(160, time + 0.012);
      contact.frequency.setValueAtTime(160, time + 0.012);
      layer(contact, contact, time, 0.23, 0.015);
      layer(body, body, time, 0.8, 0.24 * decay);
      layer(tail, filter, time + 0.01, 0.23, 0.29 * decay);
    },
    stop(time = ctx.currentTime) {
      master.gain.setTargetAtTime(0, time, 0.002);
    },
    setParam(id, value, rampSec = 0.03) {
      const now = ctx.currentTime;
      const ramp = Math.max(0.001, rampSec / 3);
      if (id === 'intensity') master.gain.setTargetAtTime(value * 0.8, now, ramp);
      if (id === 'pitch') {
        pitch = value;
        body.frequency.cancelScheduledValues(now);
        body.frequency.setTargetAtTime(54 * pitch, now, ramp);
      }
      if (id === 'attack') attack = value / 1000;
      if (id === 'decay') decay = value;
      if (id === 'brightness') filter.frequency.setTargetAtTime(value, now, ramp);
    },
  };
};
