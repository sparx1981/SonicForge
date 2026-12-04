import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';

test('studio uploads, reloads patches, auditions, compares, and exports', { timeout: 60000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sonicforge-studio-test-'));
  const patches = join(temp, 'patches');
  let server: ReturnType<typeof spawn> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await cp('patches', patches, { recursive: true });
    server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      env: { ...process.env, PORT: '0', SONICFORGE_PATCHES: patches, SONICFORGE_EXPORTS: join(temp, 'exports') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    server.stderr?.on('data', chunk => { stderr += chunk; });
    let url = '';
    for await (const line of server.stdout!) {
      url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? '';
      if (url) break;
    }
    assert.ok(url, stderr);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('heading', { name: 'Ball Kick' }).waitFor();
    await page.getByText('Watching patch files').waitFor();

    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await page.getByRole('meter', { name: 'Match score' }).waitFor();
    await page.getByText('Metric deltas').click();
    await page.getByText('Crest factor').waitFor();

    await page.getByRole('button', { name: 'Play Reference' }).click();
    await page.getByRole('button', { name: 'Stop Reference' }).waitFor();
    await page.getByRole('button', { name: 'Loop' }).click();
    await page.getByRole('button', { name: 'Play Synth' }).click();
    await page.getByRole('button', { name: 'Stop Synth' }).waitFor();
    await page.getByRole('button', { name: /A\/B/ }).click();
    await page.getByRole('button', { name: 'Stop Reference' }).click();
    await page.getByRole('button', { name: 'Loop' }).click();

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('button', { name: 'Prepare export' }).click();
    const link = page.getByRole('link', { name: 'kick-ball.js' });
    const download = page.waitForEvent('download');
    await link.click();
    assert.equal((await download).suggestedFilename(), 'kick-ball.js');
    await page.getByLabel('Target').selectOption('android-oneshot');
    await page.getByLabel('Variations').fill('2');
    await page.getByRole('button', { name: 'Prepare export' }).click();
    await page.getByRole('link', { name: 'kick-ball_02.ogg' }).waitFor();
    await page.getByRole('button', { name: 'Close' }).click();

    if (process.env.STUDIO_TEST_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.STUDIO_TEST_SCREENSHOTS, 'sonicforge-desktop.png'), fullPage: true });
    }

    await page.getByRole('button', { name: 'New sound' }).click();
    await page.getByRole('button', { name: 'Audio or video' }).click();
    await page.getByLabel('Patch ID').fill('browser-check');
    await page.getByLabel('Reference audio').setInputFiles('patches/kick-ball/demo.wav');
    await page.getByRole('button', { name: 'Analyze reference' }).click();
    await page.getByRole('heading', { name: 'browser-check' }).waitFor();
    await page.getByText('Reference ready.', { exact: false }).waitFor();
    await readFile(join(patches, 'browser-check', 'analysis.json'));

    const source = await readFile('patches/kick-ball/patch.ts', 'utf8');
    const patchFile = join(patches, 'browser-check', 'patch.ts');
    await writeFile(patchFile, source.replaceAll('kick-ball', 'browser-check').replace('Ball Kick', 'Browser Check'));
    await page.getByRole('heading', { name: 'Browser Check', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Play Synth' }).click();
    await writeFile(patchFile, source.replaceAll('kick-ball', 'browser-check').replace('Ball Kick', 'Browser Check Updated'));
    await page.getByRole('heading', { name: 'Browser Check Updated' }).waitFor();

    await page.getByRole('button', { name: /V8 Engine/ }).click();
    await page.getByRole('heading', { name: 'V8 Engine' }).waitFor();
    await page.getByRole('button', { name: 'Record sweep' }).click();
    const pad = page.locator('.xy-pad');
    await pad.click({ position: { x: 115, y: 30 } });
    await page.getByRole('button', { name: 'Finish sweep' }).click();
    await page.getByRole('button', { name: 'Play render' }).click();
    await page.getByRole('meter', { name: 'Match score' }).waitFor();
    const result = JSON.parse(await readFile(join(patches, 'engine-loop', 'comparison.json'), 'utf8'));
    assert.ok(result.automationCount >= 3);

    await page.getByRole('button', { name: 'Sweep', exact: true }).click();
    await page.getByRole('button', { name: 'Stop Synth' }).waitFor();
    await page.getByRole('button', { name: 'New sound' }).click();
    await page.getByLabel('Patch ID').fill('test-click');
    await page.getByLabel('Sound preset').selectOption('ui-click');
    await page.getByRole('button', { name: 'Create sound' }).click();
    await page.getByRole('heading', { name: 'UI Click' }).waitFor();
    await page.getByRole('button', { name: 'Rapid fire' }).click();
    await page.getByRole('button', { name: 'Stop Synth' }).waitFor();
    const intensity = page.getByRole('slider', { name: 'Intensity' });
    await intensity.fill('0.3');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.waitForFunction(async () => {
      const response = await fetch('/api/patches/test-click/studio');
      return (await response.json()).settings.intensity === 0.3;
    });
    await page.reload();
    await page.getByRole('heading', { name: 'UI Click' }).waitFor();
    await page.waitForFunction(() => (document.querySelector('input[type=range]') as HTMLInputElement | null)?.value === '0.3');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('button', { name: 'Prepare export' }).click();
    const bundleDownload = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download bundle (.zip)' }).click();
    const bundleFile = await (await bundleDownload).path();
    assert.ok(bundleFile);
    const entries = unzipSync(await readFile(bundleFile));
    assert.ok(entries['README.md'] && entries['test-click.ts']);
    const exported = await import(`data:text/javascript;base64,${Buffer.from(entries['test-click.js']).toString('base64')}`);
    assert.equal(exported.metadata.params.find((param: { id: string }) => param.id === 'intensity').default, 0.3);
    await page.getByRole('button', { name: 'Close' }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    if (process.env.STUDIO_TEST_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.STUDIO_TEST_SCREENSHOTS, 'sonicforge-mobile.png'), fullPage: true });
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server?.exitCode === null && !server.signalCode) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    await rm(temp, { recursive: true, force: true });
  }
});
