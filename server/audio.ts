import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { promisify } from 'node:util';
import ipaddr from 'ipaddr.js';
import { ProxyAgent } from 'proxy-agent';
import type { PCM } from './types.js';

export const sampleRate = 44100;
export const maxInputBytes = 32 * 1024 * 1024;
export const maxDurationSec = 30;
export const ffmpeg = (args: string[]) => promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', ...args], {
  encoding: 'buffer', maxBuffer: 12 * 1024 * 1024, timeout: 30_000,
});

export async function download(source: string, target: string, signal = AbortSignal.timeout(20_000), redirects = 0): Promise<void> {
  const url = new URL(source);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || redirects > 4) {
    throw new Error('Use a public HTTP(S) audio URL with at most four redirects.');
  }
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast')) {
    throw new Error('Audio URLs must use a public IP address.');
  }
  const { address, family } = addresses[0];
  // A configured proxy is part of the local network policy and resolves proxied destinations.
  const agent = new ProxyAgent();
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  try {
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      get(url, {
        signal, family, agent,
        lookup: (_host, _options, callback) => callback(null, address, family),
      }, resolve).on('error', reject);
    });
    const status = response.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
      response.destroy();
      return download(new URL(response.headers.location, url).href, target, signal, redirects + 1);
    }
    if (status !== 200 || Number(response.headers['content-length']) > maxInputBytes) {
      response.destroy();
      throw new Error(`Audio download failed or exceeded the size limit (HTTP ${status}).`);
    }
    let received = 0;
    await pipeline(response, new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > maxInputBytes) callback(new Error('Audio download exceeds 32 MiB.'));
        else callback(null, chunk);
      },
    }), createWriteStream(target), { signal });
  } finally {
    agent.destroy();
  }
}

export async function decode(path: string): Promise<PCM> {
  const { stdout } = await ffmpeg([
    '-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3,ogg', '-i', path,
    '-map', '0:a:0', '-t', String(maxDurationSec + 0.01), '-ar', String(sampleRate),
    '-ac', '2', '-f', 'f32le', 'pipe:1',
  ]);
  const frames = stdout.length / 8;
  if (!frames || frames > maxDurationSec * sampleRate) throw new Error('Audio must be between 0 and 30 seconds.');
  const channels = [0, 1].map(channel =>
    Float32Array.from({ length: frames }, (_, i) => stdout.readFloatLE((i * 2 + channel) * 4)));
  if (channels[0].every((value, i) => value === channels[1][i])) channels.pop();
  return { sampleRate, channels };
}

export function normalize(pcm: PCM) {
  let peak = 0;
  for (const channel of pcm.channels) {
    for (const value of channel) peak = Math.max(peak, Math.abs(value));
  }
  if (peak < 0.0001 || !Number.isFinite(peak)) throw new Error('Reference contains no usable audio.');
  return { ...pcm, channels: pcm.channels.map(channel => channel.map(value => value * 0.95 / peak)) };
}

export function wav(pcm: PCM) {
  const channels = pcm.channels.length;
  const samples = pcm.channels[0].length;
  const block = channels * 2;
  const output = Buffer.alloc(44 + samples * block);
  output.write('RIFF');
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVEfmt ', 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(channels, 22);
  output.writeUInt32LE(pcm.sampleRate, 24);
  output.writeUInt32LE(pcm.sampleRate * block, 28);
  output.writeUInt16LE(block, 32);
  output.writeUInt16LE(16, 34);
  output.write('data', 36);
  output.writeUInt32LE(samples * block, 40);
  for (let i = 0; i < samples; i++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.max(-1, Math.min(1, pcm.channels[channel][i]));
      output.writeInt16LE(Math.round(value * (value < 0 ? 32768 : 32767)), 44 + i * block + channel * 2);
    }
  }
  return output;
}
