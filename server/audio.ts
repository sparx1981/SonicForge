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

import type { ReferenceSegment } from '../shared/pcm.js';
import { maxDurationSec, maxInputBytes, sampleRate, wavBytes } from '../shared/pcm.js';

export { maxDurationSec, maxInputBytes, normalize, sampleRate } from '../shared/pcm.js';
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

export async function decode(path: string, segment?: ReferenceSegment): Promise<PCM> {
  const { stdout } = await ffmpeg([
    '-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3,ogg,mov,matroska,webm',
    ...(segment ? ['-ss', String(segment.start)] : []), '-i', path,
    '-map', '0:a:0', '-t', String(segment?.length ?? maxDurationSec + 0.01), '-ar', String(sampleRate),
    '-ac', '2', '-f', 'f32le', 'pipe:1',
  ]);
  const frames = stdout.length / 8;
  if (!frames || frames > maxDurationSec * sampleRate) throw new Error('Audio must be between 0 and 30 seconds.');
  const channels = [0, 1].map(channel =>
    Float32Array.from({ length: frames }, (_, i) => stdout.readFloatLE((i * 2 + channel) * 4)));
  if (channels[0].every((value, i) => value === channels[1][i])) channels.pop();
  return { sampleRate, channels };
}

export function wav(pcm: PCM) {
  return Buffer.from(wavBytes(pcm));
}
