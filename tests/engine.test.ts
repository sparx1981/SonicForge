import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { analyze, compare } from '../server/analysis.js';
import { decode, ffmpeg, wav } from '../server/audio.js';
import { render } from '../server/engine.js';
import * as kick from '../patches/kick-ball/patch.js';
import * as engine from '../patches/engine-loop/patch.js';

test('analysis identifies 440 Hz and handles silence', () => {
  const sampleRate = 44100;
  const signal = Float32Array.from({ length: sampleRate }, (_, i) => Math.sin(2 * Math.PI * 440 * i / sampleRate));
  const tone = analyze({ sampleRate, channels: [signal] });
  const silent = analyze({ sampleRate, channels: [new Float32Array(sampleRate)] });
  assert.ok(tone.bands.lowMid > 95);
  assert.ok(tone.pitchContour.every(point => point.hz && Math.abs(point.hz - 440) < 10));
  assert.equal(compare(tone, tone).score, 100);
  assert.equal(compare(tone, silent).score, 0);
});

test('one-shot render is repeatable and engine automation changes the output', async () => {
  const one = await render(kick);
  const two = await render(kick);
  assert.deepEqual(one, two);
  const idle = await render(engine, { rpm: 750 });
  const sweep = await render(engine, { rpm: 750 }, [
    { time: 0.7, id: 'rpm', value: 3000 },
    { time: 1.5, id: 'rpm', value: 5400 },
  ]);
  const sustained = idle.channels[0].slice(44100, 88200);
  const swept = sweep.channels[0].slice(44100, 88200);
  const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length);
  assert.ok(rms(sustained) > 0.02, 'Engine should sustain beyond its attack');
  assert.ok(rms(swept) > 0.02, 'Automation should preserve sustained output');
  assert.notDeepEqual(sustained, swept);
  for (const pcm of [one, sweep]) {
    const peak = pcm.channels[0].reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    assert.ok(peak > 0.01 && peak < 1, `Peak ${peak} is outside the expected range`);
  }
});

test('all five MCP tools work through stdio with both starters', { timeout: 45000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sonicforge-test-'));
  const library = join(temp, 'patches');
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', 'tsx', 'mcp/index.ts'], stderr: 'inherit',
    env: { SONICFORGE_PATCHES: library, SONICFORGE_EXPORTS: join(temp, 'exports') },
  });
  const client = new Client({ name: 'sonicforge-test', version: '1.0.0' });
  async function call(name: string, args: Record<string, unknown> = {}) {
    const response = await client.callTool({ name, arguments: args });
    const content = response.content as { text: string }[];
    assert.equal(Boolean(response.isError), false, content[0].text);
    return JSON.parse(content[0].text);
  }
  try {
    await cp('patches', library, { recursive: true });
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 5);
    assert.equal((await call('list_patches')).length, 2);

    for (const patch of [kick, engine]) {
      const { id: patchId, mode } = patch.metadata;
      const source = join(temp, `${patchId}.wav`);
      await writeFile(source, wav(await render(patch)));
      const reference = patchId === 'engine-loop' ? join(temp, 'engine.ogg') : source;
      if (reference !== source) await ffmpeg(['-i', source, '-c:a', 'libvorbis', '-q:a', '8', reference]);
      await call('ingest_reference', { patchId, mode, source: reference });
      assert.ok((await call('get_reference_analysis', { patchId })).activeDurationMs > 0);
      const comparison = await call('render_and_compare', { patchId });
      assert.ok(comparison.score >= 80, `Unexpected score for ${patchId}: ${comparison.score}`);
      await decode(comparison.preview);
    }

    const web = await call('export_patch', { patchId: 'kick-ball', target: 'web' });
    const webModule = await import(`data:text/javascript;base64,${(await readFile(web.files[0])).toString('base64')}`);
    assert.equal(webModule.metadata.id, 'kick-ball');
    const one = await call('export_patch', { patchId: 'kick-ball', target: 'android-oneshot', variations: 2 });
    assert.equal(one.files.length, 4);
    const mp3 = join(temp, 'kick.mp3');
    await ffmpeg(['-i', one.files[0], mp3]);
    assert.ok((await decode(mp3)).channels[0].length > 0);
    const loops = await call('export_patch', { patchId: 'engine-loop', target: 'android-parametric' });
    const manifest = JSON.parse(await readFile(loops.files.at(-1), 'utf8'));
    assert.equal(manifest.stems.length, 3);
    const firstStem = await decode(join(loops.directory, manifest.stems[0].wav));
    assert.equal(firstStem.channels[0].length, manifest.stems[0].loopEndFrame);
    assert.ok((await call('list_patches')).every((patch: { score: number }) => patch.score >= 80));
    assert.deepEqual(await readFile('CLAUDE.md'), await readFile('AGENTS.md'));
  } finally {
    await client.close();
    await rm(temp, { recursive: true, force: true });
  }
});
