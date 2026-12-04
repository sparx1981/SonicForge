import type { PCM } from '../server/types.js';

export const sampleRate = 44100;
export const maxInputBytes = 32 * 1024 * 1024;
export const maxDurationSec = 30;

export function normalize(pcm: PCM) {
  let peak = 0;
  for (const channel of pcm.channels) {
    for (const value of channel) peak = Math.max(peak, Math.abs(value));
  }
  if (peak < 0.0001 || !Number.isFinite(peak)) throw new Error('Reference contains no usable audio.');
  return { ...pcm, channels: pcm.channels.map(channel => channel.map(value => value * 0.95 / peak)) };
}

export function wavBytes(pcm: PCM): Uint8Array<ArrayBuffer> {
  const channels = pcm.channels.length;
  const samples = pcm.channels[0].length;
  const block = channels * 2;
  const output = new Uint8Array(44 + samples * block);
  const view = new DataView(output.buffer);
  const write = (text: string, offset: number) => output.set(new TextEncoder().encode(text), offset);
  write('RIFF', 0);
  view.setUint32(4, output.length - 8, true);
  write('WAVEfmt ', 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, pcm.sampleRate, true);
  view.setUint32(28, pcm.sampleRate * block, true);
  view.setUint16(32, block, true);
  view.setUint16(34, 16, true);
  write('data', 36);
  view.setUint32(40, samples * block, true);
  for (let i = 0; i < samples; i++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.max(-1, Math.min(1, pcm.channels[channel][i]));
      view.setInt16(44 + i * block + channel * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
    }
  }
  return output;
}

export type ReferenceSegment = { start: number; length: number };
