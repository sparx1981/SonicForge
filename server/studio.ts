import { basename, relative, sep } from 'node:path';
import { Router } from 'express';
import { watch } from 'chokidar';
import { bundle, exportAsset, patches, studioAudio, studioPatch } from './engine.js';
import { patchId, target } from './schemas.js';

export function studioRoutes() {
  const router = Router();
  const listeners = new Set<(id: string, file: string) => void>();
  const watcher = watch(patches, {
    depth: 2, ignoreInitial: true,
    ignored: path => /\.(?:tmp|swp)$/.test(path),
  });
  watcher.on('all', (event, path) => {
    if (event === 'addDir' || event === 'unlinkDir') return;
    const [id, file] = relative(patches, path).split(sep);
    if (patchId.safeParse(id).success && file && /\.(?:wav|ts|json)$/.test(file)) {
      listeners.forEach(listener => listener(id, file));
    }
  });
  watcher.on('error', error => console.error('Patch watcher:', error));

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store, no-transform');
    next();
  });
  router.get('/events', (_req, res) => {
    res.set('Content-Type', 'text/event-stream').set('Connection', 'keep-alive').flushHeaders();
    res.write('retry: 1500\n\n');
    const listener = (id: string, file: string) => res.write(`data: ${JSON.stringify({ id, file })}\n\n`);
    listeners.add(listener);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
    res.on('close', () => {
      listeners.delete(listener);
      clearInterval(heartbeat);
    });
  });
  router.get('/patches/:id/studio', async (req, res) => {
    res.json(await studioPatch(patchId.parse(req.params.id)));
  });
  router.get('/patches/:id/module.js', async (req, res) => {
    res.type('application/javascript').send(await bundle(patchId.parse(req.params.id)));
  });
  router.get('/patches/:id/audio/:source', async (req, res) => {
    const source = req.params.source;
    if (source !== 'reference' && source !== 'preview') {
      res.sendStatus(404);
      return;
    }
    const file = await studioAudio(patchId.parse(req.params.id), source);
    if (file) res.sendFile(file);
    else res.sendStatus(404);
  });
  router.get('/patches/:id/download/:target/:run/:file', (req, res) => {
    const file = exportAsset(patchId.parse(req.params.id), target.parse(req.params.target), req.params.run, req.params.file);
    res.download(file, basename(file));
  });
  return router;
}
