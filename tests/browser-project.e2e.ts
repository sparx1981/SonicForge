import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { chromium } from 'playwright';
import { unzipSync } from 'fflate';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('browser storage and ZIP handoff work without a hosted API', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sonicforge-browser-test-'));
  const patches = join(dir, 'patches');
  const env = { SONICFORGE_PATCHES: patches, SONICFORGE_EXPORTS: join(dir, 'exports') };
  const hosted = express();
  hosted.use(express.static('client/browser-dist'));
  const staticServer = hosted.listen(0, '127.0.0.1');
  const client = new Client({ name: 'browser-handoff-test', version: '1.0.0' });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let backend: ReturnType<typeof spawn> | undefined;
  try {
    await once(staticServer, 'listening');
    const address = staticServer.address();
    assert.ok(address && typeof address !== 'string');
    const studioURL = `http://127.0.0.1:${address.port}/`;
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    const blocked: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith(studioURL) && !url.startsWith(studioURL + 'api/')) return route.continue();
      blocked.push(url);
      return route.abort();
    });
    await page.goto(studioURL);
    await page.locator('.library').getByRole('button', { name: 'New sound' }).click();
    await page.getByRole('button', { name: 'Audio or video' }).click();
    await page.getByLabel('Patch ID').fill('browser-kick');
    await page.getByLabel('Reference audio').setInputFiles('patches/kick-ball/demo.wav');
    await page.getByRole('button', { name: 'Analyze reference' }).click();
    await page.getByRole('button', { name: 'Choose starting preset' }).click();
    await page.getByLabel('Sound preset').selectOption('impact');
    await page.getByRole('button', { name: 'Apply preset' }).click();
    await page.getByRole('heading', { name: 'Ball Kick' }).waitFor();
    const intensity = page.getByRole('slider', { name: 'Intensity' });
    await intensity.fill('0.55');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button =>
      button.textContent?.trim() === 'Save settings' && button.disabled));
    await page.reload();
    await page.waitForFunction(() => (document.querySelector('input[type=range]') as HTMLInputElement | null)?.value === '0.55');
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await page.getByRole('meter', { name: 'Match score' }).waitFor();

    async function saveDownload(action: () => Promise<unknown>) {
      const pending = page.waitForEvent('download');
      await action();
      const download = await pending;
      const path = await download.path();
      assert.ok(path);
      return readFile(path);
    }

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('button', { name: 'Prepare export' }).click();
    const exportLink = page.getByRole('link', { name: 'Download bundle (.zip)' });
    const web = unzipSync(await saveDownload(() => exportLink.click()));
    assert.ok(web['browser-kick-source.js']);
    assert.match(Buffer.from(web['browser-kick.js']).toString(), /"intensity":0.55/);
    await page.getByLabel('Target').selectOption('android-oneshot');
    await page.getByRole('button', { name: 'Prepare export' }).click();
    const android = unzipSync(await saveDownload(() => exportLink.click()));
    assert.equal(Buffer.from(android['browser_kick_01.wav']).subarray(0, 4).toString(), 'RIFF');
    await page.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'Project ZIP', exact: true }).click();
    await page.getByRole('button', { name: 'Prepare project ZIP' }).click();
    const transferLink = page.getByRole('link', { name: 'Download project ZIP' });
    const withoutReference = unzipSync(await saveDownload(() => transferLink.click()));
    assert.equal(withoutReference['reference.wav'], undefined);
    await page.getByLabel('Include reference audio').check();
    await page.getByRole('button', { name: 'Prepare project ZIP' }).click();
    const archive = await saveDownload(() => transferLink.click());
    assert.ok(unzipSync(archive)['reference.wav']);
    await page.getByRole('button', { name: 'Close' }).click();
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);

    backend = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      env: { ...process.env, ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    let desktopURL = '';
    for await (const line of backend.stdout!) {
      desktopURL = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? '';
      if (desktopURL) break;
    }
    assert.ok(desktopURL);
    const upload = new FormData();
    upload.set('file', new Blob([archive]), 'browser-kick.sonicforge.zip');
    assert.equal((await fetch(desktopURL + '/api/projects/import', { method: 'POST', body: upload })).status, 400);
    upload.set('trusted', 'true');
    const imported = await fetch(desktopURL + '/api/projects/import', { method: 'POST', body: upload });
    assert.equal(imported.status, 201, await imported.text());
    const desktopPatch = await (await fetch(desktopURL + '/api/patches/browser-kick/studio')).json();
    assert.equal(desktopPatch.settings.intensity, 0.55);
    assert.equal(desktopPatch.patchError, undefined);

    const transport = new StdioClientTransport({
      command: process.execPath, args: ['--import', 'tsx', 'mcp/index.ts'], stderr: 'inherit', env,
    });
    await client.connect(transport);
    async function call(name: string, args: Record<string, unknown> = {}) {
      const response = await client.callTool({ name, arguments: args });
      const content = response.content as { text: string }[];
      assert.equal(Boolean(response.isError), false, content[0].text);
      return JSON.parse(content[0].text);
    }
    assert.equal((await call('list_patches'))[0].id, 'browser-kick');
    const analysis = await call('get_reference_analysis', { patchId: 'browser-kick' });
    assert.ok(analysis.durationMs > 0);
    const sourcePath = join(patches, 'browser-kick', 'patch.ts');
    const source = await readFile(sourcePath, 'utf8');
    await writeFile(sourcePath, source.replace('Ball Kick', 'Refined Kick').replace('170, time', '155, time'));
    const comparison = await call('render_and_compare', { patchId: 'browser-kick' });
    assert.ok(comparison.score >= 0 && comparison.score <= 100);
    const desktopArchive = await (await fetch(desktopURL + '/api/patches/browser-kick/project?reference=1')).arrayBuffer();
    await page.locator('.library').getByRole('button', { name: 'Import project' }).click();
    await page.getByLabel('Project ZIP').setInputFiles({
      name: 'browser-kick.sonicforge.zip', mimeType: 'application/zip', buffer: Buffer.from(desktopArchive),
    });
    await page.getByLabel('I trust the patch code in this ZIP').check();
    await page.getByLabel('Replace existing project with the same ID').check();
    await page.getByRole('button', { name: 'Import project ZIP' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Refined Kick' }).waitFor();
    await page.getByRole('slider', { name: 'Intensity' }).waitFor();
    assert.equal(await intensity.inputValue(), '0.55');

    const match = await fetch(desktopURL + '/api/patches/browser-kick/match', { method: 'POST' });
    assert.equal(match.status, 201, await match.clone().text());
    const { id: matchId } = await match.json();
    assert.equal(matchId, 'browser-kick-match');
    const matched = await (await fetch(desktopURL + '/api/patches/browser-kick-match/studio')).json();
    assert.ok(matched.metadata.params.length >= 8);
    assert.ok(matched.comparison.score > 35);
    assert.equal(matched.patchError, undefined);

    const clip = join(dir, 'tone-clip.webm');
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-t', '1', '-c:v', 'libvpx', '-c:a', 'libopus', clip]);
    await page.locator('.library').getByRole('button', { name: 'New sound' }).click();
    await page.getByRole('button', { name: 'Audio or video' }).click();
    await page.getByLabel('Patch ID').fill('video-tone');
    await page.getByLabel('Reference audio').setInputFiles(clip);
    await page.getByLabel('Start (seconds)', { exact: true }).fill('0.2');
    await page.getByLabel('Length (seconds)', { exact: true }).fill('0.4');
    await page.getByRole('button', { name: 'Analyze reference' }).click();
    await page.getByRole('heading', { name: 'video-tone', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Match sound' }).click();
    await page.getByRole('heading', { name: 'video-tone · Match' }).waitFor();
    await page.getByRole('meter', { name: 'Match score' }).waitFor();
    const score = Number(await page.getByRole('meter', { name: 'Match score' }).getAttribute('aria-valuenow'));
    assert.ok(score > 35, `Unexpected browser match score ${score}`);
    for (const label of ['Body pitch', 'Tonal body', 'Metallic ring', 'Transient click', 'Noise layer', 'Attack', 'Decay']) {
      await page.getByRole('slider', { name: label, exact: true }).waitFor();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
  } finally {
    await client.close();
    await browser?.close();
    staticServer.close();
    if (backend?.exitCode === null && !backend.signalCode) {
      const exited = once(backend, 'exit');
      backend.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
