import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { ReferenceSegment } from '../shared/pcm.js';
import { matchId, matchedSource, matchReference } from '../shared/auto-match.js';
import { settingsFor } from '../shared/parameters.js';
import { packProject, unpackProject } from '../shared/project.js';
import { zipSync } from 'fflate';
import { presets, presetSource } from './presets.js';
import { exportGuide } from './export-guide.js';
import { build } from 'esbuild';
import { OfflineAudioContext } from 'web-audio-engine';
import { analyze, compare } from './analysis.js';
import { decode, download, ffmpeg, maxDurationSec, maxInputBytes, normalize, sampleRate, wav } from './audio.js';
import type { AutomationPoint, Patch, PCM, SoundMode } from './types.js';

const root = fileURLToPath(new URL('../', import.meta.url));
export const patches = resolve(process.env.SONICFORGE_PATCHES ?? join(root, 'patches'));
const exportsDir = resolve(process.env.SONICFORGE_EXPORTS ?? join(root, 'exports'));

function patchFolder(id: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 80) {
    throw new Error('Patch ID must contain lowercase words or digits separated by hyphens (up to 80 characters).');
  }
  return join(patches, id);
}

async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return false;
  }
}

async function atomicWrite(file: string, data: Buffer | string) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

const pending = new Map<string, Promise<unknown>>();
function serialize<T>(id: string, operation: () => Promise<T>) {
  const task = Promise.resolve(pending.get(id)).catch(() => {}).then(operation);
  pending.set(id, task);
  return task.finally(() => {
    if (pending.get(id) === task) pending.delete(id);
  });
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

export function createFromPreset(id: string, presetId: string) {
  return serialize(id, async () => {
    const preset = presets.find(item => item.id === presetId);
    if (!preset) throw new Error('Unknown sound preset.');
    const folder = patchFolder(id);
    await mkdir(patches, { recursive: true });
    if (await exists(folder)) throw new Error('A patch with this ID already exists.');
    const temporary = await mkdtemp(join(patches, '.preset-'));
    try {
      const path = 'starter' in preset
        ? join(root, 'patches', preset.starter, 'patch.ts')
        : join(root, 'server', 'templates', 'one-shot.txt');
      const source = presetSource(preset, id, await readFile(path, 'utf8'));
      await writeFile(join(temporary, 'patch.ts'), source);
      await writeFile(join(temporary, 'meta.json'), json({ id, name: preset.name, mode: preset.mode }));
      await rename(temporary, folder);
      return { id };
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
}

async function savedSettings(folder: string): Promise<Record<string, number>> {
  const file = join(folder, 'settings.json');
  return await exists(file) ? readJson(file) : {};
}

export function saveSettings(id: string, input: Record<string, number>) {
  return serialize(id, async () => {
    const folder = patchFolder(id);
    const patch = await loadPatch(id);
    const values = settingsFor(patch.metadata, input);
    const previous = settingsFor(patch.metadata, await savedSettings(folder));
    if (JSON.stringify(values) !== JSON.stringify(previous)) {
      await atomicWrite(join(folder, 'settings.json'), json(values));
    }
    return values;
  });
}

export async function bundle(id: string) {
  const result = await build({
    entryPoints: [join(patchFolder(id), 'patch.ts')], bundle: true, write: false,
    format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

async function loadPatch(id: string): Promise<Patch> {
  const code = await bundle(id);
  const patch: Patch = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const { metadata } = patch;
  if (!metadata || metadata.id !== id || typeof patch.createSound !== 'function' ||
    !['one-shot', 'parametric'].includes(metadata.mode) || !Number.isFinite(metadata.durationSec) ||
    metadata.durationSec < 0.02 || metadata.durationSec > maxDurationSec || !Array.isArray(metadata.params)) {
    throw new Error('Invalid patch contract. Check metadata, durationSec, and createSound.');
  }
  return patch;
}

async function referenceFile(folder: string) {
  const uploaded = join(folder, 'reference.wav');
  if (await exists(uploaded)) return uploaded;
  const demo = join(folder, 'demo.wav');
  return (await exists(demo)) ? demo : undefined;
}

async function readReference(folder: string): Promise<ReturnType<typeof analyze>> {
  const path = await referenceFile(folder);
  if (!path) throw Object.assign(new Error('Add a reference audio file first.'), { code: 'ENOENT' });
  const cache = join(folder, 'analysis.json');
  return path.endsWith('reference.wav') && await exists(cache)
    ? readJson(cache)
    : analyze(await decode(path));
}

export async function studioPatch(id: string) {
  return serialize(id, async () => {
    const folder = patchFolder(id);
    const reference = await referenceFile(folder);
    const metaFile = join(folder, 'meta.json');
    const patchFile = join(folder, 'patch.ts');
    const comparison = join(folder, 'comparison.json');
    const hasPatch = await exists(patchFile);
    let error: string | undefined;
    let metadata = await exists(metaFile) ? await readJson(metaFile) : { id, name: id, mode: 'one-shot' };
    if (hasPatch) {
      try {
        metadata = (await loadPatch(id)).metadata;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
    }
    if (!hasPatch && !reference && !await exists(metaFile)) {
      throw Object.assign(new Error('Patch was not found.'), { code: 'ENOENT' });
    }
    return {
      metadata, hasPatch, patchError: error, settings: await savedSettings(folder),
      demo: reference?.endsWith('demo.wav') ?? false,
      reference: reference ? await readReference(folder) : null,
      comparison: await isComparisonCurrent(comparison, patchFile) ? await readJson(comparison) : null,
    };
  });
}

export async function exportProject(id: string, includeReference: boolean) {
  return serialize(id, async () => {
    const folder = patchFolder(id);
    const patchFile = join(folder, 'patch.ts');
    const hasPatch = await exists(patchFile);
    const referencePath = includeReference ? await referenceFile(folder) : undefined;
    if (!hasPatch && !referencePath) throw new Error('Include the reference for a project without a patch.');
    const identity = hasPatch ? (await loadPatch(id)).metadata : await readJson(join(folder, 'meta.json'));
    return packProject({
      manifest: { version: 1, id, name: identity.name, mode: identity.mode, settings: await savedSettings(folder) },
      source: hasPatch ? await readFile(patchFile, 'utf8') : undefined,
      script: hasPatch ? await bundle(id) : undefined,
      reference: referencePath ? await readFile(referencePath) : undefined,
    });
  });
}

export function importProject(bytes: Uint8Array, trusted: boolean) {
  const project = unpackProject(bytes);
  const { id, name, mode, settings } = project.manifest;
  if (project.source && !trusted) throw new Error('Confirm that you trust the patch code in this project.');
  return serialize(id, async () => {
    const folder = patchFolder(id);
    await mkdir(patches, { recursive: true });
    if (await exists(folder)) throw new Error('A project with this ID already exists in the desktop library.');
    const staging = await mkdtemp(join(patches, '.project-'));
    try {
      await writeFile(join(staging, 'meta.json'), json({ id, name, mode }));
      if (project.source) {
        const source = join(staging, 'patch.ts');
        await writeFile(source, project.source);
        // Resolve local imports before publishing a portable project in the library.
        try {
          await build({ entryPoints: [source], bundle: true, platform: 'browser', write: false, logLevel: 'silent' });
        } catch {
          // A project can be exported from a patch with local helpers. Preserve the original for editing.
          await writeFile(join(staging, 'original-patch.ts.txt'), project.source);
          await writeFile(source, project.script!);
        }
        await writeFile(join(staging, 'settings.json'), json(settings));
      }
      if (project.reference) {
        const reference = join(staging, 'reference.wav');
        await writeFile(reference, project.reference);
        const pcm = await decode(reference);
        await writeFile(join(staging, 'analysis.json'), json(analyze(pcm)));
      }
      await rename(staging, folder);
      return { id };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

export function studioAudio(id: string, source: 'reference' | 'preview') {
  return serialize(id, async () => {
    const folder = patchFolder(id);
    if (source === 'reference') return referenceFile(folder);
    const preview = join(folder, 'preview.wav');
    return (await exists(preview)) ? preview : undefined;
  });
}

export function exportAsset(id: string, target: ExportTarget, run: string, file: string) {
  if (!/^export-[a-zA-Z0-9]+$/.test(run) || !/^[a-zA-Z0-9_-]+\.(?:wav|ogg|ts|js|json|zip|md)$/.test(file)) {
    throw Object.assign(new Error('Export file was not found.'), { code: 'ENOENT' });
  }
  patchFolder(id);
  return join(exportsDir, id, target, run, file);
}

async function isComparisonCurrent(comparison: string, patch: string) {
  if (!await exists(comparison) || !await exists(patch)) return false;
  const settings = join(resolve(patch, '..'), 'settings.json');
  const savedAt = await stat(settings).then(info => info.mtimeMs, error => {
    if (error.code === 'ENOENT') return 0;
    throw error;
  });
  return (await stat(comparison)).mtimeMs >= Math.max((await stat(patch)).mtimeMs, savedAt);
}

export async function listPatches() {
  await mkdir(patches, { recursive: true });
  const entries = await readdir(patches, { withFileTypes: true });
  const library = await Promise.all(entries.filter(entry => entry.isDirectory() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name) && entry.name.length <= 80).map(async ({ name: id }) => {
    const folder = patchFolder(id);
    const metaFile = join(folder, 'meta.json');
    const comparison = join(folder, 'comparison.json');
    const patchFile = join(folder, 'patch.ts');
    const hasPatch = await exists(patchFile);
    if (!hasPatch && !await exists(metaFile)) return null;
    const meta = await exists(metaFile) ? await readJson(metaFile) :
      await loadPatch(id).then(patch => patch.metadata, () => ({ name: id, mode: 'one-shot' }));
    return {
      ...meta, id, score: await isComparisonCurrent(comparison, patchFile) ? (await readJson(comparison)).score : null,
      hasReference: Boolean(await referenceFile(folder)), hasPatch,
    };
  }));
  return library.filter(patch => patch !== null);
}

export function ingestReference(id: string, mode: SoundMode, source: string, segment?: ReferenceSegment) {
  const folder = patchFolder(id);
  return serialize(id, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'sonicforge-'));
    try {
      const metaFile = join(folder, 'meta.json');
      const previous = await exists(metaFile) ? await readJson(metaFile) : undefined;
      const patchFile = join(folder, 'patch.ts');
      const patchMode = await exists(patchFile) ? (await loadPatch(id)).metadata.mode : previous?.mode;
      if (patchMode && patchMode !== mode) throw new Error(`Patch already uses mode ${patchMode}.`);
      let input = resolve(source);
      if (/^https?:\/\//i.test(source)) {
        input = join(temp, 'download');
        await download(source, input);
      }
      const info = await stat(input);
      if (!info.isFile() || info.size > maxInputBytes) throw new Error('Provide an audio file no larger than 32 MiB.');
      const pcm = normalize(await decode(input, segment));
      const reference = join(folder, 'reference.wav');
      const analysis = analyze(pcm);
      await mkdir(folder, { recursive: true });
      await atomicWrite(metaFile, json({ id, name: previous?.name ?? id, mode }));
      await atomicWrite(reference, wav(pcm));
      await rm(join(folder, 'comparison.json'), { force: true });
      await rm(join(folder, 'preview.wav'), { force: true });
      await atomicWrite(join(folder, 'analysis.json'), json(analysis));
      return { id, reference, analysis };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
}

export async function getReferenceAnalysis(id: string) {
  return serialize(id, async () => readReference(patchFolder(id)));
}

export async function render(patch: Patch, initial: Record<string, number> = {}, automation: AutomationPoint[] = []): Promise<PCM> {
  const { durationSec, mode, params } = patch.metadata;
  const context = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);
  const values = settingsFor(patch.metadata, initial);
  const blocks = new Map<number, AutomationPoint[]>();
  for (const point of [...automation].sort((a, b) => a.time - b.time)) {
    const param = params.find(item => item.id === point.id);
    if (!param || point.time < 0 || point.time >= durationSec) throw new Error(`Invalid automation point for ${point.id}.`);
    const time = Math.ceil(point.time * sampleRate / 128) * 128 / sampleRate;
    const clamped = Math.max(param.min, Math.min(param.max, point.value));
    if (time === 0) values[point.id] = clamped;
    else if (time < durationSec) {
      const points = blocks.get(time) ?? [];
      points.push({ ...point, value: clamped });
      blocks.set(time, points);
    }
  }
  const sound = patch.createSound(context, context.destination, values);
  sound.start(0);
  if (mode === 'parametric') sound.stop(durationSec - 0.015);
  const renderPromise = context.startRendering();
  await Promise.all([renderPromise, (async () => {
    for (const [time, points] of blocks) {
      await context.suspend(time);
      try {
        for (const point of points) sound.setParam(point.id, point.value);
      } finally {
        await context.resume();
      }
    }
  })()]);
  const buffer = await renderPromise;
  return { sampleRate, channels: [buffer.getChannelData(0), buffer.getChannelData(1)] };
}

export function renderAndCompare(id: string, automation?: AutomationPoint[], initial?: Record<string, number>) {
  return serialize(id, async () => {
    const folder = patchFolder(id);
    const reference = await readReference(folder);
    const pcm = await render(await loadPatch(id), { ...await savedSettings(folder), ...initial }, automation);
    const synthesis = analyze(pcm);
    const preview = join(folder, 'preview.wav');
    const result = { ...compare(reference, synthesis), preview, synthesis, automationCount: automation?.length ?? 0 };
    await atomicWrite(preview, wav(pcm));
    await atomicWrite(join(folder, 'comparison.json'), json(result));
    return result;
  });
}

export function autoMatch(id: string) {
  return serialize(id, async () => {
    const folder = patchFolder(id);
    const reference = await referenceFile(folder);
    if (!reference) throw new Error('Add a reference before matching.');
    const analysis = analyze(await decode(reference));
    const metaFile = join(folder, 'meta.json');
    const info = await exists(metaFile) ? await readJson(metaFile) : (await loadPatch(id)).metadata;
    const result = await matchReference(analysis, info.mode, render);
    const ids = new Set(await readdir(patches));
    const nextId = matchId(id, candidate => ids.has(candidate));
    const metadata = { ...result.metadata, id: nextId, name: `${String(info.name).slice(0, 140)} · Match` };
    const template = await readFile(join(root, 'shared', 'match-synth.js'), 'utf8');
    const target = patchFolder(nextId);
    const staging = await mkdtemp(join(patches, '.match-'));
    try {
      await writeFile(join(staging, 'patch.ts'), '// @ts-nocheck\n' + matchedSource(metadata, template));
      await writeFile(join(staging, 'meta.json'), json({ id: nextId, name: metadata.name, mode: metadata.mode }));
      await writeFile(join(staging, 'reference.wav'), await readFile(reference));
      await writeFile(join(staging, 'analysis.json'), json(analysis));
      await writeFile(join(staging, 'preview.wav'), wav(result.pcm));
      await writeFile(join(staging, 'comparison.json'), json(result.comparison));
      await rename(staging, target);
      return { id: nextId };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

export type ExportTarget = 'web' | 'android-oneshot' | 'android-parametric';

function makeLoop(pcm: PCM): PCM {
  const overlap = Math.floor(sampleRate * 0.02);
  return {
    ...pcm,
    channels: pcm.channels.map(channel => {
      const end = channel.length - overlap;
      const loop = channel.slice(overlap * 2, end);
      if (loop.length < overlap) throw new Error('Loop is too short to crossfade.');
      const seam = loop.length - overlap;
      for (let i = 0; i < overlap; i++) {
        const mix = i / (overlap - 1);
        loop[seam + i] = loop[seam + i] * (1 - mix) + channel[overlap + i] * mix;
      }
      return loop;
    }),
  };
}

async function exportAudio(folder: string, name: string, pcm: PCM) {
  const wave = join(folder, `${name}.wav`);
  const ogg = join(folder, `${name}.ogg`);
  await writeFile(wave, wav(pcm));
  await ffmpeg(['-i', wave, '-c:a', 'libvorbis', '-q:a', '5', ogg]);
  return [wave, ogg];
}

export function exportPatch(id: string, target: ExportTarget, variations = 1, overrides?: Record<string, number>) {
  return serialize(id, async () => {
    const patch = await loadPatch(id);
    const values = settingsFor(patch.metadata, { ...await savedSettings(patchFolder(id)), ...overrides });
    const destination = join(exportsDir, id, target);
    await mkdir(destination, { recursive: true });
    const folder = await mkdtemp(join(destination, 'export-'));
    try {
      const files: string[] = [];
      if (target === 'web') {
        const paths = [join(folder, `${id}.js`), join(folder, `${id}.ts`)];
        const source = await build({
          stdin: { resolveDir: patchFolder(id), contents: `
            import * as patch from './patch.ts';
            const defaults = ${JSON.stringify(values)};
            export const metadata = { ...patch.metadata, params: patch.metadata.params.map(param =>
              ({ ...param, default: defaults[param.id] ?? param.default })) };
            export function createSound(context, destination, initial = {}) {
              return patch.createSound(context, destination, { ...defaults, ...initial });
            }
          ` },
          bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
        });
        await Promise.all(paths.map(path => writeFile(path, source.outputFiles[0].text)));
        files.push(...paths);
      } else if (target === 'android-oneshot') {
        if (patch.metadata.mode !== 'one-shot') throw new Error('Select a one-shot patch for this export.');
        for (let i = 0; i < variations; i++) {
          const initial = Object.fromEntries(patch.metadata.params.map((param, index) => [
            param.id, param.control === 'toggle' || variations === 1 ? values[param.id] :
              values[param.id] + Math.sin((i + 1) * (index + 1) * 2.39996) * (param.max - param.min) * 0.04,
          ]));
          files.push(...await exportAudio(folder, `${id}_${String(i + 1).padStart(2, '0')}`, await render(patch, initial)));
        }
      } else {
        if (patch.metadata.mode !== 'parametric') throw new Error('Select a parametric patch for this export.');
        const param = patch.metadata.params.find(item => item.control === 'xy-x') ?? patch.metadata.params.find(item => item.control !== 'toggle');
        if (!param) throw new Error('Parametric export requires a continuous parameter.');
        const stems = [];
        const checkpoints = [...new Set([param.min, values[param.id], param.max])].sort((a, b) => a - b);
        for (const [i, value] of checkpoints.entries()) {
          const pcm = makeLoop(await render(patch, { ...values, [param.id]: value }));
          const paths = await exportAudio(folder, `stem-${i + 1}`, pcm);
          files.push(...paths);
          stems.push({ value, wav: basename(paths[0]), ogg: basename(paths[1]), loopStartFrame: 0, loopEndFrame: pcm.channels[0].length });
        }
        const manifest = join(folder, 'manifest.json');
        await writeFile(manifest, json({
          id, sampleRate, parameter: { ...param, default: values[param.id] }, params: patch.metadata.params.map(item => ({ ...item, default: values[item.id] })), stems,
          crossfade: { interpolation: 'equal-power', between: 'adjacent stems' },
          pitch: param.id === 'rpm' && param.min > 0 ? { mode: 'parameter-ratio', formula: 'requestedValue / stem.value' } : { mode: 'fixed', ratio: 1 },
        }));
        files.push(manifest);
      }
      const guide = join(folder, 'README.md');
      await writeFile(guide, exportGuide(id, target));
      const archive = join(folder, `${id}-${target}.zip`);
      const entries = await Promise.all([...files, guide].map(async path => [basename(path), await readFile(path)] as const));
      await writeFile(archive, zipSync(Object.fromEntries(entries), { level: 0 }));
      return { id, target, directory: folder, files, archive, guide };
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  });
}
