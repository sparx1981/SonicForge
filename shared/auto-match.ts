import { analyze, compare } from '../server/analysis.js';
import type { Patch, PatchMetadata, PCM, SoundMode } from '../server/types.js';
import { makeSound } from './match-synth.js';

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
type Analysis = ReturnType<typeof analyze>;
type MatchedMetadata = PatchMetadata & { envelope?: number[]; envelopeAttack?: number; noiseType: BiquadFilterType; noiseFrequency: number };
type MatchProgress = (completed: number, total: number) => void;

function medianPitch(analysis: Analysis) {
  const pitches = analysis.pitchContour.flatMap(point => point.hz === null ? [] : [point.hz]).sort((a, b) => a - b);
  return pitches[Math.floor(pitches.length / 2)];
}

export async function matchReference(reference: Analysis, mode: SoundMode, render: (patch: Patch) => Promise<PCM>, onProgress?: MatchProgress) {
  if (!reference.activeDurationMs) throw new Error('The reference has no audible signal.');
  if (reference.activeDurationMs > 10000) throw new Error('Choose a reference segment of 10 seconds or less for Auto Match.');
  const length = clamp((reference.activeDurationMs + 30) / 1000, 0.07, 10.03);
  const pitchSamples = reference.pitchContour.flatMap(point => point.hz === null ? [] : [point.hz]);
  const targetPitch = medianPitch(reference);
  const pitch = targetPitch ?? clamp(reference.centroid.averageHz / 5, 70, 1300);
  const pitchedFraction = pitchSamples.length / Math.max(1, reference.pitchContour.length);
  const tonal = clamp(pitchedFraction, 0.1, 0.94);
  const firstStrongBucket = Math.max(0, reference.envelope.findIndex(value => value >= 0.7));
  const attack = reference.activeDurationMs * (firstStrongBucket + 0.5) / reference.envelope.length;
  const noiseType = reference.bands.highMid + reference.bands.air > 45 ? 'highpass' : 'lowpass';
  const shapedEnvelope = reference.envelope.filter((_, index) => index % 2 === 0);
  const params: PatchMetadata['params'] = [
    { id: 'level', label: 'Output level', min: 0, max: 2, default: 0.85, step: 0.01 },
    { id: 'pitch', label: 'Body pitch', min: 30, max: 2400, default: pitch, step: 1, unit: 'Hz' },
    { id: 'body', label: 'Tonal body', min: 0, max: 1, default: tonal, step: 0.01 },
    { id: 'ring', label: 'Metallic ring', min: 0, max: 1, default: tonal * 0.4, step: 0.01 },
    { id: 'transient', label: 'Transient click', min: 0, max: 1, default: clamp((reference.crestDb - 10) / 22, 0, 0.8), step: 0.01 },
    { id: 'noise', label: 'Noise layer', min: 0, max: 1, default: 1 - tonal, step: 0.01 },
    { id: 'brightness', label: 'Brightness', min: 120, max: 14000, default: reference.centroid.averageHz * 1.8, step: 1, unit: 'Hz' },
    { id: 'attack', label: 'Attack', min: 2, max: Math.min(1000, length * 350), default: attack, step: 1, unit: 'ms' },
    { id: 'decay', label: 'Decay', min: 20, max: length * 1000, default: reference.activeDurationMs - attack, step: 1, unit: 'ms' },
    { id: 'drop', label: 'Pitch drop', min: 1, max: 4, default: (pitchSamples[0] ?? pitch) / pitch, step: 0.01 },
  ];
  const base = Object.fromEntries(params.map(p => [p.id, p.default]));
  const candidates: { values: Record<string, number>; shaped: boolean }[] = [
    { values: {}, shaped: true },
    { values: {}, shaped: false },
    { values: { noise: 0.95, body: 0.07, ring: 0.04 }, shaped: true },
    { values: { body: 1, noise: 0, ring: 0, transient: 0, drop: 1 }, shaped: true },
    { values: { body: 0.65, noise: 0.3, ring: 0.85, drop: 1.2 }, shaped: true },
    { values: { attack: 3, decay: length * 800, drop: 2.6, transient: 0.9 }, shaped: false },
  ];
  function metadata(overrides: Record<string, number>, shaped: boolean): MatchedMetadata {
    const values = { ...base, ...overrides };
    return {
      id: 'matched-sound', name: 'Matched sound', mode, durationSec: length, noiseType,
      noiseFrequency: clamp(reference.centroid.averageHz * (noiseType === 'highpass' ? 0.28 : 1.3), 120, 9000),
      envelopeAttack: (firstStrongBucket + 0.5) / reference.envelope.length,
      envelope: mode === 'one-shot' && shaped ? shapedEnvelope : undefined,
      params: params.filter(param => mode === 'one-shot' || param.id !== 'decay').map(param => ({
        ...param, default: clamp(values[param.id], param.min, param.max),
      })),
    };
  }

  const search = [
    ['brightness', [0.56, 1.8]], ['pitch', [0.85, 1.18]], ['decay', [0.72, 1.35]], ['noise', [0.65, 1.4]],
  ] as const;
  const total = candidates.length + search.reduce((count, [id, factors]) =>
    count + (id === 'decay' && mode === 'parametric' ? 0 : factors.length), 0) + 1;
  let completed = 0;
  async function evaluate(patchMetadata: MatchedMetadata) {
    onProgress?.(completed++, total);
    const pcm = await render({ metadata: patchMetadata, createSound: makeSound(patchMetadata) });
    const synthesis = analyze(pcm);
    const comparison = { ...compare(reference, synthesis), synthesis, automationCount: 0 };
    const candidatePitch = medianPitch(synthesis);
    const pitchError = targetPitch && candidatePitch
      ? Math.min(1, Math.abs(Math.log2(candidatePitch / targetPitch)))
      : targetPitch ? 1 : 0;
    const durationError = Math.min(1, Math.abs(comparison.deltas.activeDurationMs) / reference.activeDurationMs);
    const rank = comparison.score - 28 * pitchedFraction * pitchError - 12 * durationError
      - 0.15 * Math.abs(comparison.deltas.rmsDbfs);
    return { metadata: patchMetadata, pcm, comparison, rank };
  }

  let best = await evaluate(metadata(candidates[0].values, candidates[0].shaped));
  for (const candidate of candidates.slice(1)) {
    const result = await evaluate(metadata(candidate.values, candidate.shaped));
    if (result.rank > best.rank) best = result;
  }
  for (const [id, factors] of search) {
    if (mode === 'parametric' && id === 'decay') continue;
    const values = Object.fromEntries(best.metadata.params.map(param => [param.id, param.default]));
    for (const factor of factors) {
      const result = await evaluate(metadata({ ...values, [id]: values[id] * factor }, Boolean(best.metadata.envelope)));
      if (result.rank > best.rank) best = result;
    }
  }
  const values = Object.fromEntries(best.metadata.params.map(param => [param.id, param.default]));
  const peak = 10 ** (best.comparison.synthesis.peakDbfs / 20);
  const correction = Math.min(0.96 / peak, 10 ** (-best.comparison.deltas.rmsDbfs / 20), 2 / values.level);
  if (Number.isFinite(correction) && Math.abs(correction - 1) > 0.03) {
    best = await evaluate(metadata({ ...values, level: values.level * correction }, Boolean(best.metadata.envelope)));
  }
  onProgress?.(total, total);
  return best;
}

export function matchedSource(metadata: MatchedMetadata, template: string) {
  return `${template}\nexport const metadata = ${JSON.stringify(metadata, null, 2)};\nexport const createSound = makeSound(metadata);\n`;
}

export function matchId(id: string, exists: (id: string) => boolean) {
  const prefix = id.slice(0, 67).replace(/-+$/, '');
  let candidate = `${prefix}-match`;
  for (let index = 2; exists(candidate); index++) candidate = `${prefix}-match-${index}`;
  return candidate;
}
