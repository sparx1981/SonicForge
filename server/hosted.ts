import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { cp, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Express } from 'express';

const cookieName = '__Host-sonicforge';
const lifetime = 8 * 60 * 60;
const digest = (value: string) => createHash('sha256').update(value).digest();
const matches = (value: string, expected: string) => timingSafeEqual(digest(value), digest(expected));

export function hostedConfig() {
  if (process.env.SONICFORGE_HOSTED !== '1') return;
  const { SONICFORGE_PUBLIC_URL: url, SONICFORGE_ACCESS_KEY: key, SONICFORGE_PROXY_KEY: proxyKey,
    SONICFORGE_PATCHES: patches, SONICFORGE_EXPORTS: exports } = process.env;
  if (!url || !key || !proxyKey || key.length < 32 || proxyKey.length < 32 || matches(key, proxyKey) ||
    !patches || !exports || !isAbsolute(patches) || !isAbsolute(exports)) {
    throw new Error('Hosted mode requires a public URL, distinct access and proxy keys of at least 32 characters, and absolute data paths.');
  }
  const publicUrl = new URL(url);
  if (publicUrl.protocol !== 'https:' || publicUrl.href !== publicUrl.origin + '/') {
    throw new Error('SONICFORGE_PUBLIC_URL must be a plain HTTPS origin.');
  }
  const source = fileURLToPath(new URL('../patches/', import.meta.url));
  const inside = (parent: string, path: string) => {
    const location = relative(parent, path);
    return location === '' || (location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location));
  };
  if (inside(source, patches) || inside(patches, source) || inside(source, exports) || inside(exports, source) ||
    inside(patches, exports) || inside(exports, patches)) {
    throw new Error('Hosted patch and export directories must be separate from each other and the shipped patches.');
  }
  return { publicOrigin: publicUrl.origin, key, proxyKey, patches, exports, source };
}

export async function initializeHostedData(config: NonNullable<ReturnType<typeof hostedConfig>>) {
  await mkdir(dirname(config.patches), { recursive: true });
  await mkdir(config.exports, { recursive: true });
  await cp(config.source, config.patches, {
    recursive: true, force: false, errorOnExist: false,
    filter: path => relative(config.source, path) === '' ||
      ['kick-ball', 'engine-loop'].includes(relative(config.source, path).split(sep)[0]) &&
      !['settings.json', 'comparison.json', 'preview.wav', 'reference.wav', 'analysis.json'].includes(path.split('/').at(-1)!),
  });
}

export function installHostedAccess(app: Express, config: NonNullable<ReturnType<typeof hostedConfig>>) {
  const sign = (expires: number) => createHmac('sha256', config.proxyKey).update(`${config.key}:${expires}`).digest('base64url');
  const options = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/' };
  const login = (error = false) => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>SonicForge sign in</title>
<style>body{background:#0b0b0d;color:#f4f4f5;font:1rem system-ui;margin:12vh auto;padding:0 1.25rem;max-width:26rem}
form{display:grid;gap:.8rem}input,button{font:inherit;padding:.75rem;border-radius:6px}input{background:#16171a;color:inherit;border:1px solid #3a3b43}button{background:#d6fb79;color:#111113;border:0;font-weight:700}p{color:#ffafa8}</style>
<h1>SonicForge</h1><form action="/api/login" method="post">
<label for="key">Studio access key</label><input id="key" name="key" type="password" maxlength="256" required autofocus>
${error ? '<p role="alert">That access key didn’t match.</p>' : ''}
<button>Sign in</button></form></html>`;

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store, no-transform');
    if (!matches(req.get('x-sonicforge-proxy-key') ?? '', config.proxyKey)) {
      res.sendStatus(404);
      return;
    }
    const origin = req.get('origin');
    if ((origin && origin !== config.publicOrigin) ||
      (!['GET', 'HEAD'].includes(req.method) && origin !== config.publicOrigin)) {
      res.status(403).json({ error: 'The request must come from the configured studio URL.' });
      return;
    }
    next();
  });

  app.get('/api/login', (_req, res) => { res.type('html').send(login()); });
  app.post('/api/login', express.urlencoded({ extended: false, limit: '1kb' }), (req, res) => {
    const key = req.body?.key;
    if (typeof key !== 'string' || !matches(key, config.key)) {
      res.status(401).type('html').send(login(true));
      return;
    }
    const expires = Math.floor(Date.now() / 1000) + lifetime;
    res.cookie(cookieName, `${expires}.${sign(expires)}`, { ...options, maxAge: lifetime * 1000 });
    res.redirect(303, '/');
  });

  app.use('/api', (req, res, next) => {
    const cookie = req.get('cookie')?.split(';').map(part => part.trim())
      .find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    const [expiration, signature] = cookie?.split('.') ?? [];
    const expires = Number(expiration);
    if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000) ||
      !signature || !matches(signature, sign(expires))) {
      res.status(401).json({ error: 'Studio sign-in is required.' });
      return;
    }
    next();
  });
}
