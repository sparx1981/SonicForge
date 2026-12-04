import { analyze, compare } from '../server/analysis.js';
import type { Patch, PatchMetadata, PCM, SoundMode } from '../server/types.js';
import { makeSound } from './match-synth.js';

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
type Analysis = ReturnType<typeof analyze>;

export async function matchReference(reference: Analysis, mode: SoundMode, render: (patch: Patch) => Promise<PCM>) {
  if (!reference.activeDurationMs) throw new Error('The reference has no audible signal.');
  if (reference.activeDurationMs > 10000) throw new Error('Choose a reference segment of 10 seconds or less for Auto Match.');
  const length = clamp((reference.activeDurationMs + 30) / 1000, 0.07, 10.03);
  const pitchSamples = reference.pitchContour.flatMap(point => point.hz === null ? [] : [point.hz]);
  const sorted = pitchSamples.toSorted((a, b) => a - b);
  const pitch = sorted[Math.floor(sorted.length / 2)] ?? clamp(reference.centroid.averageHz / 5, 70, 1300);
  const tonal = clamp(pitchSamples.length / Math.max(1, reference.pitchContour.length), 0.1, 0.88);
  const params: PatchMetadata['params'] = [
    { id: 'level', label: 'Output level', min: 0, max: 1, default: 0.85, step: 0.01 },
    { id: 'pitch', label: 'Body pitch', min: 30, max: 2400, default: pitch, step: 1, unit: 'Hz' },
    { id: 'body', label: 'Tonal body', min: 0, max: 1, default: tonal, step: 0.01 },
    { id: 'ring', label: 'Metallic ring', min: 0, max: 1, default: tonal * 0.4, step: 0.01 },
    { id: 'transient', label: 'Transient click', min: 0, max: 1, default: clamp((reference.crestDb - 10) / 22, 0, 0.8), step: 0.01 },
    { id: 'noise', label: 'Noise layer', min: 0, max: 1, default: 1 - tonal, step: 0.01 },
    { id: 'brightness', label: 'Brightness', min: 120, max: 14000, default: reference.centroid.averageHz * 1.8, step: 1, unit: 'Hz' },
    { id: 'attack', label: 'Attack', min: 2, max: Math.min(1000, length * 350), default: reference.attackMs, step: 1, unit: 'ms' },
    { id: 'decay', label: 'Decay', min: 20, max: length * 1000, default: reference.decayMs * 1.5, step: 1, unit: 'ms' },
    { id: 'drop', label: 'Pitch drop', min: 1, max: 4, default: (pitchSamples[0] ?? pitch) / pitch, step: 0.01 },
  ];
  const base = Object.fromEntries(params.map(p => [p.id, p.default]));
  const candidates: Record<string, number>[] = [
    {}, { noise: 0.95, body: 0.07, ring: 0.04 }, { body: 0.95, noise: 0.08, ring: 0.12 },
    { body: 0.65, noise: 0.3, ring: 0.85, drop: 1.2 }, { attack: 3, decay: length * 800, drop: 2.6, transient: 0.9 },
    { attack: length * 280, noise: 0.9, body: 0.2, decay: length * 650, transient: 0 },
  ];
  function metadata(overrides: Record<string, number>): PatchMetadata {
    const values = { ...base, ...overrides };
    return {
      id: 'matched-sound', name: 'Matched sound', mode, durationSec: length,
      params: params.filter(param => mode === 'one-shot' || param.id !== 'decay').map(param => ({
        ...param, default: clamp(values[param.id], param.min, param.max),
      })),
    };
  }
  async function evaluate(patchMetadata: PatchMetadata) {
    const pcm = await render({ metadata: patchMetadata, createSound: makeSound(patchMetadata) });
    const synthesis = analyze(pcm);
    const comparison = { ...compare(reference, synthesis), synthesis, automationCount: 0 };
    // The UI shows the standard score. Tie-break candidates with similar loudness and active duration.
    const rank = comparison.score - 0.15 * Math.abs(comparison.deltas.rmsDbfs)
      - 1.5 * Math.abs(comparison.deltas.activeDurationMs) / Math.max(1, reference.activeDurationMs);
    return { metadata: patchMetadata, pcm, comparison, rank };
  }
  let best = await evaluate(metadata(candidates[0]));
  for (const candidate of candidates.slice(1)) {
    const result = await evaluate(metadata(candidate));
    if (result.rank > best.rank) best = result;
  }
  for (const [id, factors] of [
    ['brightness', [0.56, 1.8]], ['pitch', [0.71, 1.41]], ['decay', [0.62, 1.5]], ['noise', [0.65, 1.4]],
  ] as const) {
    if (mode === 'parametric' && id === 'decay') continue;
    const values = Object.fromEntries(best.metadata.params.map(param => [param.id, param.default]));
    for (const factor of factors) {
      const result = await evaluate(metadata({ ...values, [id]: values[id] * factor }));
      if (result.rank > best.rank) best = result;
    }
  }
  return best;
}

export function matchedSource(metadata: PatchMetadata, template: string) {
  return `${template}\nexport const metadata = ${JSON.stringify(metadata, null, 2)};\nexport const createSound = makeSound(metadata);\n`;
}

export function matchId(id: string, exists: (id: string) => boolean) {
  const prefix = id.slice(0, 67).replace(/-+$/, '');
  let candidate = `${prefix}-match`;
  for (let index = 2; exists(candidate); index++) candidate = `${prefix}-match-${index}`;
  return candidate;
}
