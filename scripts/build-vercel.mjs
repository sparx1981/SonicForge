import { build } from 'vite';

await build({
  mode: process.env.SONICFORGE_BACKEND_URL ? 'production' : 'browser',
  build: { outDir: 'vercel-dist' },
});
