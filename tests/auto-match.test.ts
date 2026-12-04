import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze } from '../server/analysis.js';
import { render } from '../server/engine.js';
import { matchReference } from '../shared/auto-match.js';

test('auto match keeps bright pitch, pulsing envelopes and reference loudness', async () => {
  const sampleRate = 44100;
  const duration = 0.45;
  for (const [pitch, pulsing] of [[1710, false], [550, true]] as const) {
    const channel = Float32Array.from({ length: Math.floor(sampleRate * duration) }, (_, i) => {
      const time = i / sampleRate;
      const gain = pulsing ? 0.25 + 0.65 * Math.sin(2 * Math.PI * time / duration) ** 2 : 0.7;
      return gain * Math.sin(2 * Math.PI * pitch * time) * Math.min(1, time / 0.006, (duration - time) / 0.012);
    });
    const progress: number[] = [];
    const reference = analyze({ sampleRate, channels: [channel] });
    const match = await matchReference(reference, 'one-shot', render,
      (completed, total) => progress.push(completed / total));
    const matchedPitch = match.metadata.params.find(param => param.id === 'pitch')!.default;
    assert.ok(Math.abs(matchedPitch - pitch) < pitch * 0.05, `Matched ${pitch} Hz reference at ${matchedPitch} Hz`);
    assert.ok(match.comparison.score >= 85, `Match score was ${match.comparison.score}`);
    assert.ok(Math.abs(match.comparison.deltas.rmsDbfs) <= 2);
    assert.ok(match.comparison.synthesis.peakDbfs <= 0);
    assert.equal(progress[0], 0);
    assert.equal(progress.at(-1), 1);
  }
});
