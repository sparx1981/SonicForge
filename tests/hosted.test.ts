import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('hosted mode gates the API and preserves patch settings across restart', { timeout: 20000 }, async () => {
  const data = await mkdtemp(join(tmpdir(), 'sonicforge-hosted-'));
  const origin = 'https://studio.example.com';
  const access = randomBytes(32).toString('hex');
  const proxy = randomBytes(32).toString('hex');
  const headers = { 'x-sonicforge-proxy-key': proxy };
  const env = {
    ...process.env,
    PORT: '0',
    SONICFORGE_HOSTED: '1',
    SONICFORGE_PUBLIC_URL: origin,
    SONICFORGE_ACCESS_KEY: access,
    SONICFORGE_PROXY_KEY: proxy,
    SONICFORGE_PATCHES: join(data, 'patches'),
    SONICFORGE_EXPORTS: join(data, 'exports'),
  };
  let child: ReturnType<typeof spawn> | undefined;
  async function start() {
    child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    for await (const line of child.stdout!) {
      const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) return url;
    }
    throw new Error('Hosted backend stopped before startup.');
  }
  async function stop() {
    if (child?.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
  try {
    let url = await start();
    assert.equal((await fetch(url + '/healthz')).status, 200);
    assert.equal((await fetch(url + '/api/patches')).status, 404);
    assert.equal((await fetch(url + '/api/patches', { headers })).status, 401);

    const signIn = (key: string, from: string) => fetch(url + '/api/login', {
      method: 'POST', headers: { ...headers, origin: from }, body: new URLSearchParams({ key }), redirect: 'manual',
    });
    assert.equal((await signIn(access, 'https://other.example.com')).status, 403);
    assert.equal((await signIn('invalid', origin)).status, 401);
    const response = await signIn(access, origin);
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie');
    assert.ok(cookie);
    assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
    const auth = { ...headers, cookie: cookie.split(';')[0] };
    const patches = await (await fetch(url + '/api/patches', { headers: auth })).json();
    assert.equal(patches.length, 2);

    const settings = await fetch(url + '/api/patches/kick-ball/settings', {
      method: 'PUT', headers: { ...auth, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ intensity: 0.4 }),
    });
    assert.equal(settings.status, 200);

    const exported = await fetch(url + '/api/patches/kick-ball/export', {
      method: 'POST', headers: { ...auth, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'android-oneshot' }),
    });
    assert.equal(exported.status, 200);
    const { downloads } = await exported.json();
    const archive = downloads.find(({ name }: { name: string }) => name.endsWith('.zip'));
    assert.equal((await fetch(url + archive.url, { headers })).status, 401);
    const download = await fetch(url + archive.url, { headers: auth });
    assert.equal(download.status, 200);
    assert.ok((await download.arrayBuffer()).byteLength > 0);

    await stop();
    url = await start();
    const patch = await (await fetch(url + '/api/patches/kick-ball/studio', { headers: auth })).json();
    assert.equal(patch.settings.intensity, 0.4);
  } finally {
    await stop();
    await rm(data, { recursive: true, force: true });
  }
});
