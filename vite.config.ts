import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig({
  root: fileURLToPath(new URL('./client/', import.meta.url)),
  plugins: [react(), tailwind()],
});
