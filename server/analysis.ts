import type { PCM } from './types.js';

export const bandNames = ['subBass', 'bass', 'lowMid', 'mid', 'highMid', 'air'] as const;
const bandEdges = [20, 60, 250, 500, 2000, 6000, 20000];
const db = (value: number) => 20 * Math.log10(Math.max(1e-6, value));
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function spectrum(frame: Float64Array) {
  const size = frame.length;
  const imag = new Float64Array(size);
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [frame[i], frame[j]] = [frame[j], frame[i]];
  }
  for (let width = 2; width <= size; width *= 2) {
    const half = width / 2;
    for (let j = 0; j < half; j++) {
      const angle = -2 * Math.PI * j / width;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      for (let left = j; left < size; left += width) {
        const right = left + half;
        const real = frame[right] * cosine - imag[right] * sine;
        const imaginary = frame[right] * sine + imag[right] * cosine;
        frame[right] = frame[left] - real;
        imag[right] = imag[left] - imaginary;
        frame[left] += real;
        imag[left] += imaginary;
      }
    }
  }
  return frame.slice(0, size / 2).map((value, i) => value ** 2 + imag[i] ** 2);
}

function estimatePitch(samples: Float64Array, start: number, end: number, rate: number) {
  const stride = 4;
  const minLag = Math.max(2, Math.floor(rate / stride / 2400));
  const maxLag = Math.min(Math.floor(rate / stride / 45), Math.floor((end - start) / stride / 2));
  const count = Math.min(512, Math.floor((end - start) / stride) - maxLag);
  if (maxLag <= minLag || count < 32) return null;
  const scores = [0];
  for (let lag = 1; lag <= maxLag; lag++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < count; i++) {
      const x = samples[start + i * stride];
      const y = samples[start + (i + lag) * stride];
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }
    scores.push(xy / Math.max(1e-10, Math.sqrt(xx * yy)));
  }
  for (let lag = minLag; lag < maxLag; lag++) {
    if (scores[lag] >= 0.8 && scores[lag] > scores[lag - 1] && scores[lag] >= scores[lag + 1]) {
      const left = scores[lag - 1];
      const right = scores[lag + 1];
      const correction = (left - right) / (2 * (left - 2 * scores[lag] + right));
      return rate / stride / (lag + correction);
    }
  }
  return null;
}

export function analyze({ sampleRate, channels }: PCM) {
  const length = channels[0].length;
  const mono = new Float64Array(length);
  const energy = new Float64Array(length);
  let peak = 0, peakIndex = 0, power = 0;
  for (let i = 0; i < length; i++) {
    let amplitude = 0, sum = 0, squares = 0;
    for (const channel of channels) {
      const sample = channel[i];
      amplitude = Math.max(amplitude, Math.abs(sample));
      sum += sample;
      squares += sample * sample;
    }
    mono[i] = sum / channels.length;
    energy[i] = squares / channels.length;
    power += energy[i];
    if (amplitude > peak) {
      peak = amplitude;
      peakIndex = i;
    }
  }
  const threshold = Math.max(0.0001, peak * 0.01);
  const active = (i: number) => channels.some(channel => Math.abs(channel[i]) >= threshold);
  let start = 0, end = length;
  while (start < end && !active(start)) start++;
  while (end > start && !active(end - 1)) end--;
  let decay = end;
  while (decay > peakIndex + 1 && !channels.some(channel => Math.abs(channel[decay - 1]) >= peak * 0.1)) decay--;
  const envelope: number[] = [];
  const centroid: number[] = [];
  const pitchContour: { timeMs: number; hz: number | null }[] = [];
  const bands = bandNames.map(() => 0);
  let crossings = 0;
  for (let i = start + 1; i < end; i++) crossings += Number((mono[i] >= 0) !== (mono[i - 1] >= 0));
  const ms = (samples: number) => 1000 * samples / sampleRate;

  for (let bucket = 0; bucket < 40; bucket++) {
    const from = start + Math.floor((end - start) * bucket / 40);
    const to = start + Math.floor((end - start) * (bucket + 1) / 40);
    let bucketEnergy = 0;
    for (let i = from; i < to; i++) bucketEnergy += energy[i];
    envelope.push(Math.sqrt(bucketEnergy / Math.max(1, to - from)));
    const size = 4096;
    const center = Math.floor((from + to) / 2);
    const powers = new Float64Array(size / 2);
    for (const channel of channels) {
      const frame = Float64Array.from({ length: size }, (_, i) =>
        (channel[center - size / 2 + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1))));
      spectrum(frame).forEach((value, i) => { powers[i] += value; });
    }
    let weight = 0, total = 0;
    powers.forEach((value, i) => {
      const hz = i * sampleRate / size;
      const band = bandNames.findIndex((_, b) => hz >= bandEdges[b] && hz < bandEdges[b + 1]);
      if (band < 0) return;
      bands[band] += value;
      const magnitude = Math.sqrt(value);
      weight += magnitude * hz;
      total += magnitude;
    });
    centroid.push(total ? weight / total : 0);
    if (bucket % 4 === 0) pitchContour.push({
      timeMs: ms(center),
      hz: estimatePitch(mono, Math.max(start, center - 2048), Math.min(end, center + 2048), sampleRate),
    });
  }

  const rms = Math.sqrt(power / Math.max(1, length));
  const maxEnvelope = Math.max(...envelope, 1e-6);
  const bandPower = bands.reduce((a, b) => a + b, 0);
  return {
    durationMs: ms(length), activeDurationMs: ms(end - start), leadingSilenceMs: ms(start),
    peakDbfs: db(peak), rmsDbfs: db(rms), crestDb: peak ? db(peak / rms) : 0,
    attackMs: ms(Math.max(0, peakIndex - start)), decayMs: ms(Math.max(0, decay - 1 - peakIndex)),
    envelope: envelope.map(value => value / maxEnvelope),
    transients: envelope.flatMap((value, i) => value >= maxEnvelope * 0.3 &&
      value > (envelope[i - 1] ?? 0) && value >= (envelope[i + 1] ?? 0)
      ? [{ timeMs: ms(start + (i + 0.5) * (end - start) / envelope.length), strength: value / maxEnvelope }] : []),
    bands: Object.fromEntries(bandNames.map((name, i) => [name, bandPower ? 100 * bands[i] / bandPower : 0])),
    centroid: { startHz: centroid[0], peakHz: Math.max(...centroid), averageHz: mean(centroid), endHz: centroid.at(-1)!, trajectoryHz: centroid },
    zeroCrossingRate: crossings / Math.max(1, end - start - 1),
    pitchContour,
  };
}

export function compare(reference: ReturnType<typeof analyze>, synth: ReturnType<typeof analyze>) {
  const similarity = (distance: number) => Math.max(0, 1 - Math.abs(distance));
  const bandDeltas = Object.fromEntries(bandNames.map(name => [name, synth.bands[name] - reference.bands[name]]));
  const envelopeError = mean(reference.envelope.map((value, i) => (value - synth.envelope[i]) ** 2));
  const referenceMean = mean(reference.envelope);
  const synthMean = mean(synth.envelope);
  const centered = reference.envelope.map(value => value - referenceMean);
  const other = synth.envelope.map(value => value - synthMean);
  const norm = Math.sqrt(mean(centered.map(value => value ** 2)) * mean(other.map(value => value ** 2)));
  const correlation = norm > 1e-10 ? mean(centered.map((value, i) => value * other[i])) / norm : 1 - Math.sqrt(envelopeError);
  const centroidError = mean(reference.centroid.trajectoryHz.map((value, i) =>
    Math.abs(value - synth.centroid.trajectoryHz[i]) / Math.max(1000, value, synth.centroid.trajectoryHz[i])));
  const attackMs = synth.attackMs - reference.attackMs;
  const centroidHz = synth.centroid.averageHz - reference.centroid.averageHz;
  const crestDb = synth.crestDb - reference.crestDb;
  const components = {
    envelope: Math.max(0, Math.min(1, correlation)) * similarity(Math.sqrt(envelopeError)),
    spectrum: similarity(Object.values(bandDeltas).reduce((sum, value) => sum + Math.abs(value), 0) / 200),
    centroid: similarity(centroidError),
    crestTransient: (similarity(crestDb / 20) + similarity(attackMs / 100) +
      similarity((synth.transients.length - reference.transients.length) / Math.max(4, reference.transients.length))) / 3,
  };
  const silentMismatch = (reference.activeDurationMs === 0) !== (synth.activeDurationMs === 0);
  const score = silentMismatch ? 0 : Math.round(100 * (
    0.35 * components.envelope + 0.35 * components.spectrum + 0.15 * components.centroid + 0.15 * components.crestTransient
  ));
  const diagnostics = [];
  if (silentMismatch) diagnostics.push('One signal is silent. Check the reference and patch output levels.');
  if (attackMs > 5) diagnostics.push(`Synthesized attack is ${Math.round(attackMs)} ms slower. Tighten the attack or add a transient.`);
  if (bandDeltas.bass < -6) diagnostics.push(`Bass is ${Math.round(-bandDeltas.bass)} percentage points lower. Increase the low-frequency body.`);
  if (centroidHz > 500) diagnostics.push(`Synthesized centroid is ${Math.round(centroidHz)} Hz higher. Try lowering the low-pass cutoff.`);
  return {
    score, components, diagnostics,
    deltas: { bands: bandDeltas, attackMs, centroidHz, crestDb, envelopeRms: Math.sqrt(envelopeError),
      activeDurationMs: synth.activeDurationMs - reference.activeDurationMs,
      decayMs: synth.decayMs - reference.decayMs, rmsDbfs: synth.rmsDbfs - reference.rmsDbfs },
  };
}
