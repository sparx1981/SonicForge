import type { Patch } from '../../server/types.js';

export const metadata: Patch['metadata'] = {
  id: 'engine-loop', name: 'V8 Engine', mode: 'parametric', durationSec: 3,
  params: [
    { id: 'rpm', label: 'Engine speed', min: 750, max: 6500, default: 1400, unit: 'RPM', control: 'xy-x' },
    { id: 'load', label: 'Load', min: 0, max: 1, default: 0.3, control: 'xy-y' },
    { id: 'tone', label: 'Tone', min: 0.45, max: 2.6, default: 1, step: 0.01 },
    { id: 'roughness', label: 'Roughness', min: 0, max: 1, default: 0.2, step: 0.01 },
  ],
};

export const createSound: Patch['createSound'] = (ctx, destination, initial = {}) => {
  const voices = [-2, 2].map(detune => {
    const voice = ctx.createOscillator();
    voice.type = 'sawtooth';
    voice.detune.value = detune;
    return voice;
  });
  const drive = ctx.createGain();
  drive.gain.value = 0.45;
  const saturation = ctx.createWaveShaper();
  saturation.curve = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh(2 * (i / 512 - 1)));
  const filter = ctx.createBiquadFilter();
  filter.frequency.value = 600;
  filter.Q.value = 0.7;
  const level = ctx.createGain();
  level.gain.value = 0;
  const output = ctx.createGain();
  output.gain.value = 0;
  voices.forEach(voice => voice.connect(drive));
  drive.connect(saturation).connect(filter).connect(level).connect(output).connect(destination);

  let rpm = initial.rpm ?? 1400;
  let load = initial.load ?? 0.3;
  let tone = initial.tone ?? 1;
  let roughness = initial.roughness ?? 0.2;
  function update(time: number, ramp: number) {
    voices.forEach(voice => voice.frequency.setTargetAtTime(rpm / 15, time, ramp));
    filter.frequency.setTargetAtTime((140 + rpm * (0.27 + 0.31 * load)) * tone, time, ramp);
    drive.gain.setTargetAtTime(0.3 + roughness * 0.75, time, ramp);
    voices.forEach((voice, i) => voice.detune.setTargetAtTime((i === 0 ? -1 : 1) * roughness * 10, time, ramp));
    level.gain.setTargetAtTime(0.18 + 0.34 * load, time, ramp);
  }
  return {
    start(time = ctx.currentTime) {
      update(time, 0.001);
      output.gain.setValueAtTime(0, time);
      output.gain.linearRampToValueAtTime(1, time + 0.005);
      // Hold the attack endpoint explicitly for the offline renderer.
      output.gain.setValueAtTime(1, time + 0.005);
      voices.forEach(voice => voice.start(time));
    },
    stop(time = ctx.currentTime) {
      output.gain.setTargetAtTime(0, time, 0.002);
      voices.forEach(voice => voice.stop(time + 0.015));
    },
    setParam(id, value, rampSec = 0.03) {
      if (id === 'rpm') rpm = value;
      if (id === 'load') load = value;
      if (id === 'tone') tone = value;
      if (id === 'roughness') roughness = value;
      update(ctx.currentTime, Math.max(0.001, rampSec / 3));
    },
  };
};
