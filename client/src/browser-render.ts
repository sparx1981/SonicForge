import { maxDurationSec, sampleRate } from '../../shared/pcm.js';
import { settingsFor } from '../../shared/parameters.js';
import type { AutomationPoint, Patch, PCM } from '../../server/types.js';

export function decodeBrowserAudio(bytes: ArrayBuffer) {
  return new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(bytes);
}

export function toPCM(buffer: AudioBuffer): PCM {
  return {
    sampleRate: buffer.sampleRate,
    channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i)),
  };
}

export async function renderBrowser(patch: Patch, initial: Record<string, number> = {}, points: AutomationPoint[] = []) {
  const { durationSec, params, mode } = patch.metadata;
  if (!Number.isFinite(durationSec) || durationSec < 0.02 || durationSec > maxDurationSec) {
    throw new Error('Patch duration must be between 0.02 and 30 seconds.');
  }
  const frames = Math.ceil(durationSec * sampleRate);
  const context = new OfflineAudioContext(2, frames, sampleRate);
  const values = settingsFor(patch.metadata, initial);
  const blocks = new Map<number, AutomationPoint[]>();
  for (const point of [...points].sort((a, b) => a.time - b.time)) {
    const param = params.find(item => item.id === point.id);
    if (!param || !Number.isFinite(point.time) || point.time < 0 || point.time >= durationSec) continue;
    const value = Math.min(param.max, Math.max(param.min, point.value));
    const frame = Math.floor(point.time * sampleRate / 128) * 128;
    if (frame === 0) values[param.id] = value;
    else if (frame < frames - 128) {
      const group = blocks.get(frame) ?? [];
      group.push({ ...point, value });
      blocks.set(frame, group);
    }
  }
  const sound = patch.createSound(context, context.destination, values);
  sound.start(0);
  if (mode === 'parametric') sound.stop(durationSec - 0.015);
  const automation = Array.from(blocks, ([frame, group]) => context.suspend(frame / sampleRate).then(async () => {
    try {
      for (const point of group) sound.setParam(point.id, point.value);
    } finally {
      await context.resume();
    }
  }));
  const rendered = context.startRendering();
  await Promise.all(automation);
  return rendered;
}
