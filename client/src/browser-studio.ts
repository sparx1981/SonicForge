import synthTemplate from '../../shared/match-synth.js?raw';
import { matchId, matchedSource, matchReference } from '../../shared/auto-match.js';
import presetsAssets from 'virtual:sonicforge-presets';
import { strToU8, zipSync } from 'fflate';
import { analyze, compare } from '../../server/analysis.js';
import { presets, presetSource } from '../../server/presets.js';
import type { AutomationPoint, Patch, SoundMode } from '../../server/types.js';
import type { ReferenceSegment } from '../../shared/pcm.js';
import { maxDurationSec, maxInputBytes, normalize, wavBytes } from '../../shared/pcm.js';
import { packProject, patchMetadataSchema, projectId, projectLimit, unpackProject } from '../../shared/project.js';
import { settingsFor } from '../../shared/parameters.js';
import { getProject, projectIds, projectSummaries, updateProject } from './browser-store.js';
import type { StoredProject } from './browser-store.js';
import { decodeBrowserAudio, renderBrowser, toPCM } from './browser-render.js';
import type { Target } from './api.js';

export const listPresets = () => Promise.resolve(presets.map(({ id, name, mode }) => ({ id, name, mode })));

async function get(id: string) {
  const project = await getProject(projectId.parse(id));
  if (!project) throw new Error('This patch is missing from browser storage.');
  return project;
}

function requireProject(project: StoredProject | undefined): StoredProject {
  if (!project) throw new Error('This patch is missing from browser storage.');
  return project;
}

export async function listPatches() {
  return projectSummaries(project => ({
    id: project.id, name: project.manifest.name, mode: project.manifest.mode,
    score: project.comparison?.score ?? null, hasPatch: Boolean(project.script), hasReference: Boolean(project.reference),
  }));
}

async function moduleFor(project: StoredProject): Promise<Patch> {
  if (!project.script) throw new Error('Choose a starting preset for this reference.');
  const url = URL.createObjectURL(new Blob([project.script], { type: 'text/javascript' }));
  try {
    const patch: Patch = await import(/* @vite-ignore */ url);
    if (typeof patch.createSound !== 'function') throw new Error('Patch module has no createSound function.');
    const metadata = patchMetadataSchema.parse({ ...patch.metadata, id: project.id });
    if (metadata.mode !== project.manifest.mode) throw new Error('The patch mode does not match the project.');
    return { metadata, createSound: patch.createSound };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const loadModule = async (id: string) => moduleFor(await get(id));

export async function studioPatch(id: string) {
  const project = await get(id);
  const { name, mode, settings } = project.manifest;
  let metadata: { id: string; name: string; mode: SoundMode } = { id, name, mode };
  let patchError: string | undefined;
  if (project.script) {
    try {
      metadata = (await moduleFor(project)).metadata;
    } catch (cause) {
      patchError = cause instanceof Error ? cause.message : String(cause);
    }
  }
  return {
    metadata, settings, patchError, demo: false, hasPatch: Boolean(project.script),
    reference: project.analysis ?? null, comparison: project.comparison ?? null,
  };
}

export async function createPreset(id: string, presetId: string) {
  projectId.parse(id);
  const preset = presets.find(item => item.id === presetId);
  if (!preset) throw new Error('Unknown sound preset.');
  const { template, script } = presetsAssets[preset.id];
  const source = presetSource(preset, id, template);
  await updateProject(id, previous => {
    if (previous && (previous.script || previous.manifest.mode !== preset.mode)) throw new Error('A patch with this ID already exists.');
    return {
      ...previous, id, manifest: { version: 1, id, name: preset.name, mode: preset.mode, settings: {} },
      source, script, revision: (previous?.revision ?? 0) + 1,
    };
  });
  return { id };
}

export async function ingest(id: string, mode: SoundMode, file: File | string, segment?: ReferenceSegment) {
  projectId.parse(id);
  if (typeof file === 'string') throw new Error('Choose an audio file from this device.');
  if (file.size > maxInputBytes) throw new Error('Reference file exceeds 32 MiB.');
  let decoded: AudioBuffer;
  try {
    decoded = await decodeBrowserAudio(await file.arrayBuffer());
  } catch {
    throw new Error('This browser could not decode an audio track from the file. Try a WAV reference or import the clip in desktop SonicForge.');
  }
  const decodedPCM = toPCM(decoded);
  const start = Math.floor((segment?.start ?? 0) * decodedPCM.sampleRate);
  const frames = segment ? Math.floor(segment.length * decodedPCM.sampleRate) : decoded.length;
  const end = Math.min(decoded.length, start + frames);
  if (end <= start || (end - start) / decodedPCM.sampleRate > maxDurationSec) {
    throw new Error('Choose a reference segment within the file and no longer than 30 seconds.');
  }
  const pcm = normalize({ ...decodedPCM, channels: decodedPCM.channels.map(channel => channel.subarray(start, end)) });
  const analysis = analyze(pcm);
  const reference = wavBytes(pcm);
  await updateProject(id, previous => {
    if (previous && previous.manifest.mode !== mode) throw new Error(`Patch already uses mode ${previous.manifest.mode}.`);
    return {
      ...previous, id, manifest: previous?.manifest ?? { version: 1, id, name: id, mode, settings: {} },
      revision: (previous?.revision ?? 0) + 1, reference, analysis, comparison: undefined, preview: undefined,
    };
  });
}

export async function readAudio(id: string, kind: 'reference' | 'preview') {
  const bytes = (await get(id))[kind];
  if (!bytes) throw new Error(`Could not load ${kind} audio.`);
  return decodeBrowserAudio(bytes.slice().buffer);
}

export async function saveSettings(id: string, input: Record<string, number>) {
  const current = await get(id);
  const patch = await moduleFor(current);
  const settings = settingsFor(patch.metadata, input);
  await updateProject(id, row => {
    const previous = requireProject(row);
    if (previous.revision !== current.revision) throw new Error('The patch changed while saving. Reopen it and retry.');
    if (JSON.stringify(settingsFor(patch.metadata, previous.manifest.settings)) === JSON.stringify(settings) &&
      Object.keys(previous.manifest.settings).length) return previous;
    const changed = JSON.stringify(settingsFor(patch.metadata, previous.manifest.settings)) !== JSON.stringify(settings);
    return {
      ...previous, revision: previous.revision + Number(changed),
      manifest: { ...previous.manifest, settings },
      comparison: changed ? undefined : previous.comparison,
      preview: changed ? undefined : previous.preview,
    };
  });
  return settings;
}

export async function comparePatch(id: string, automation?: AutomationPoint[], initial?: Record<string, number>) {
  const project = await get(id);
  if (!project.analysis) throw new Error('Add a reference audio file first.');
  const patch = await moduleFor(project);
  const pcm = toPCM(await renderBrowser(patch, { ...project.manifest.settings, ...initial }, automation));
  const synthesis = analyze(pcm);
  const comparison = { ...compare(project.analysis, synthesis), synthesis, automationCount: automation?.length ?? 0 };
  const preview = wavBytes(pcm);
  await updateProject(id, row => {
    const previous = requireProject(row);
    if (previous.revision !== project.revision) throw new Error('The reference or settings changed while rendering. Compare again.');
    return { ...previous, preview, comparison };
  });
  return comparison;
}

export async function autoMatch(id: string, progress: (completed: number, total: number) => void, signal: AbortSignal) {
  const source = await get(id);
  if (!source.reference) throw new Error('Add a reference before matching.');
  const audio = await decodeBrowserAudio(source.reference.slice().buffer);
  signal.throwIfAborted();
  const analysis = analyze(toPCM(audio));
  const result = await matchReference(analysis, source.manifest.mode, async patch => {
    await new Promise(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    return toPCM(await renderBrowser(patch));
  }, progress);
  signal.throwIfAborted();
  const ids = new Set(await projectIds());
  const nextId = matchId(id, candidate => ids.has(candidate));
  const metadata = { ...result.metadata, id: nextId, name: `${source.manifest.name.slice(0, 140)} · Match` };
  const script = matchedSource(metadata, synthTemplate);
  await updateProject(nextId, previous => {
    signal.throwIfAborted();
    if (previous) throw new Error('Another match used this ID. Try again.');
    return {
      id: nextId, revision: 1, script, source: '// @ts-nocheck\n' + script,
      manifest: { version: 1, id: nextId, name: metadata.name, mode: metadata.mode, settings: {} },
      reference: source.reference, analysis,
      comparison: result.comparison, preview: wavBytes(result.pcm),
    };
  });
  return { id: nextId };
}

export async function exportProject(id: string, includeReference: boolean) {
  const project = await get(id);
  if (!project.script && !includeReference) throw new Error('Include the reference for a project without a patch.');
  return packProject({ ...project, reference: includeReference ? project.reference : undefined });
}

export async function importProject(file: File, replace: boolean) {
  if (file.size > projectLimit) throw new Error('Project ZIP exceeds 32 MiB.');
  const project = unpackProject(new Uint8Array(await file.arrayBuffer()));
  const id = project.manifest.id;
  const analysis = project.reference ? analyze(toPCM(await decodeBrowserAudio(project.reference.slice().buffer))) : undefined;
  const incoming: StoredProject = { ...project, id, analysis, revision: 0 };
  if (project.script) await moduleFor(incoming);
  await updateProject(id, previous => {
    if (previous && !replace) throw new Error('This project already exists. Select Replace existing project to import it.');
    return { ...incoming, revision: (previous?.revision ?? 0) + 1 };
  });
  return { id };
}

export async function exportPatch(id: string, target: Target, variations = 1) {
  const project = await get(id);
  const patch = await moduleFor(project);
  const settings = settingsFor(patch.metadata, project.manifest.settings);
  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  if (target === 'web') {
    files[`${id}-source.js`] = strToU8(project.script!);
    files[`${id}.js`] = strToU8(`import * as patch from './${id}-source.js';
const defaults = ${JSON.stringify(settings)};
export const metadata = ${JSON.stringify({ ...patch.metadata, params: patch.metadata.params.map(param => ({ ...param, default: settings[param.id] })) })};
export function createSound(context, destination, initial = {}) {
  return patch.createSound(context, destination, { ...defaults, ...initial });
}
`);
    files['README.md'] = strToU8(`# ${id}\n\nKeep both JavaScript files together. Import createSound from ./${id}.js. Create an instance with your AudioContext and destination, then call start(). Create a fresh instance for each one-shot.\n`);
  } else if (target === 'android-oneshot' && patch.metadata.mode === 'one-shot') {
    for (let index = 0; index < Math.max(1, Math.min(16, variations)); index++) {
      const values = Object.fromEntries(patch.metadata.params.map((param, position) => [
        param.id, settings[param.id] + (variations === 1 || param.control === 'toggle' ? 0 :
          Math.sin((index + 1) * (position + 1) * 2.39996) * (param.max - param.min) * 0.04),
      ]));
      files[`${id.replaceAll('-', '_')}_${String(index + 1).padStart(2, '0')}.wav`] = wavBytes(toPCM(await renderBrowser(patch, values)));
    }
    files['README.md'] = strToU8('Copy the WAV files into app/src/main/res/raw/. Rename any filename that starts with a digit. Load and play them with Android SoundPool after its load-complete callback.\n');
  } else {
    throw new Error('Use the desktop edition to render Android loop stems.');
  }
  const archive = zipSync(files, { level: 0 });
  return { downloads: [{ name: `${id}-${target}.zip`, url: URL.createObjectURL(new Blob([archive], { type: 'application/zip' })) }] };
}
