import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { presets, presetSource } from './server/presets.js';

export default defineConfig(({ mode }) => ({
  root: fileURLToPath(new URL('./client/', import.meta.url)),
  plugins: [
    react(), tailwind(),
    {
      name: 'sonicforge-browser-presets',
      resolveId(id) {
        if (id === 'virtual:sonicforge-presets') return '\0' + id;
      },
      async load(id) {
        if (id !== '\0virtual:sonicforge-presets') return;
        const entries = await Promise.all(presets.map(async preset => {
          const path = 'starter' in preset ? `./patches/${preset.starter}/patch.ts` : './server/templates/one-shot.txt';
          const url = new URL(path, import.meta.url);
          this.addWatchFile(fileURLToPath(url));
          const template = await readFile(url, 'utf8');
          const { code } = await transform(presetSource(preset, preset.id, template), { loader: 'ts', format: 'esm' });
          return [preset.id, { template, script: code }];
        }));
        return `export default ${JSON.stringify(Object.fromEntries(entries))}`;
      },
      transformIndexHtml() {
        if (mode !== 'browser') return;
        return [{
          tag: 'meta', injectTo: 'head-prepend',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: "default-src 'self'; connect-src 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src blob:; object-src 'none'; form-action 'none'; base-uri 'none'",
          },
        }];
      },
    },
  ],
}));
