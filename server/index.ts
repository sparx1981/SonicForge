import express from 'express';
import multer from 'multer';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { maxInputBytes } from './audio.js';
import { exportPatch, getReferenceAnalysis, ingestReference, listPatches, renderAndCompare } from './engine.js';
import { automation, mode, patchId, target, variations } from './schemas.js';

const app = express();
const port = Number(process.env.PORT ?? 3000);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxInputBytes, files: 1, fields: 5 } });

app.use((req, res, next) => {
  const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  const origin = req.get('origin');
  if (!hosts.has(req.get('host') ?? '') || (origin && !hosts.has(new URL(origin).host))) {
    res.status(403).json({ error: 'SonicForge API accepts local requests only.' });
    return;
  }
  next();
});
app.use(express.json({ limit: '64kb' }));

app.get('/api/patches', async (_req, res) => { res.json(await listPatches()); });
app.get('/api/patches/:id/analysis', async (req, res) => {
  res.json(await getReferenceAnalysis(patchId.parse(req.params.id)));
});
app.post('/api/patches/:id/reference', upload.single('file'), async (req, res) => {
  const id = patchId.parse(req.params.id);
  const input = z.object({ mode, url: z.url({ protocol: /^https?$/ }).optional() }).parse(req.body);
  if (Boolean(input.url) === Boolean(req.file)) {
    res.status(400).json({ error: 'Supply either a file or a URL.' });
    return;
  }
  if (input.url) {
    res.json(await ingestReference(id, input.mode, input.url));
    return;
  }
  const folder = await mkdtemp(join(tmpdir(), 'sonicforge-upload-'));
  try {
    const file = join(folder, 'upload');
    await writeFile(file, req.file!.buffer);
    res.json(await ingestReference(id, input.mode, file, req.file!.originalname));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
app.post('/api/patches/:id/compare', async (req, res) => {
  const input = z.object({ automation }).parse(req.body ?? {});
  res.json(await renderAndCompare(patchId.parse(req.params.id), input.automation));
});
app.post('/api/patches/:id/export', async (req, res) => {
  const input = z.object({ target, variations }).parse(req.body);
  res.json(await exportPatch(patchId.parse(req.params.id), input.target, input.variations));
});
const handleError: express.ErrorRequestHandler = (error, _req, res, _next) => {
  const status = error.code === 'ENOENT' ? 404 : error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
  res.status(status).json({ error: error.message });
};
app.use(handleError);
app.listen(port, '127.0.0.1', () => console.log(`SonicForge API listening on http://127.0.0.1:${port}`));
