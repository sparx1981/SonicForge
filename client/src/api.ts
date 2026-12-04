import type { analyze, compare } from '../../server/analysis.js';
import type { ReferenceSegment } from '../../shared/pcm.js';
import type { AutomationPoint, PatchMetadata, SoundMode } from '../../server/types.js';

export type Analysis = ReturnType<typeof analyze>;
export type Comparison = ReturnType<typeof compare> & { synthesis: Analysis; automationCount?: number };
export type LibraryPatch = Pick<PatchMetadata, 'id' | 'name' | 'mode'> & {
  score: number | null;
  hasPatch: boolean;
  hasReference: boolean;
};
export type StudioPatch = {
  metadata: Pick<PatchMetadata, 'id' | 'name' | 'mode'> & Partial<Pick<PatchMetadata, 'durationSec' | 'params'>>;
  reference: Analysis | null;
  comparison: Comparison | null;
  hasPatch: boolean;
  demo: boolean;
  patchError?: string;
  settings: Record<string, number>;
};
export type Target = 'web' | 'android-oneshot' | 'android-parametric';
export type Preset = { id: string; name: string; mode: SoundMode };
export const browserMode = import.meta.env.MODE === 'browser';
export const browserStudio = () => import('./browser-studio.js');
export const patchApi = (id: string) => `/api/patches/${encodeURIComponent(id)}`;

async function checked(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  if (response.status === 401) window.location.assign('/api/login');
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error ?? `Request failed (${response.status}).`);
  }
  return response;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  return (await checked(url, options)).json();
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const listPatches = async (): Promise<LibraryPatch[]> => browserMode
  ? (await browserStudio()).listPatches() : request('/api/patches');

export const listPresets = async (signal?: AbortSignal): Promise<Preset[]> => browserMode
  ? (await browserStudio()).listPresets() : request('/api/presets', { signal });

export const studioPatch = async (id: string, signal: AbortSignal): Promise<StudioPatch> => browserMode
  ? (await browserStudio()).studioPatch(id) : request(`${patchApi(id)}/studio`, { signal });

export async function ingest(id: string, mode: SoundMode, source: File | string, segment?: ReferenceSegment) {
  if (browserMode) return (await browserStudio()).ingest(id, mode, source, segment);
  if (typeof source === 'string') return request(`${patchApi(id)}/reference`, json({ mode, url: source, ...segment }));
  const form = new FormData();
  form.set('mode', mode);
  form.set('file', source);
  if (segment) {
    form.set('start', String(segment.start));
    form.set('length', String(segment.length));
  }
  return request(`${patchApi(id)}/reference`, { method: 'POST', body: form });
}

export const comparePatch = async (id: string, automation?: AutomationPoint[], initialParams?: Record<string, number>): Promise<Comparison> => browserMode
  ? (await browserStudio()).comparePatch(id, automation, initialParams)
  : request(`${patchApi(id)}/compare`, json({ automation, initialParams }));

export const exportPatch = async (id: string, target: Target, variations?: number): Promise<{ downloads: { name: string; url: string }[] }> => browserMode
  ? (await browserStudio()).exportPatch(id, target, variations)
  : request(`${patchApi(id)}/export`, json({ target, variations }));

export const createPreset = async (id: string, preset: string): Promise<{ id: string }> => browserMode
  ? (await browserStudio()).createPreset(id, preset)
  : request('/api/patches', json({ id, preset }));

export const saveSettings = async (id: string, values: Record<string, number>): Promise<Record<string, number>> => browserMode
  ? (await browserStudio()).saveSettings(id, values)
  : request(`${patchApi(id)}/settings`, { ...json(values), method: 'PUT' });

export async function importProject(file: File, trusted: boolean, replace: boolean): Promise<{ id: string }> {
  if (browserMode) {
    if (!trusted) throw new Error('Confirm that you trust the patch code in this project.');
    return (await browserStudio()).importProject(file, replace);
  }
  const data = new FormData();
  data.set('file', file);
  data.set('trusted', String(trusted));
  return request('/api/projects/import', { method: 'POST', body: data });
}

export async function projectDownload(id: string, includeReference: boolean) {
  const blob = browserMode
    ? new Blob([await (await browserStudio()).exportProject(id, includeReference)], { type: 'application/zip' })
    : await (await checked(`${patchApi(id)}/project?reference=${Number(includeReference)}`)).blob();
  return URL.createObjectURL(blob);
}

export const autoMatch = async (
  id: string, progress: (completed: number, total: number) => void, signal: AbortSignal,
): Promise<{ id: string }> => browserMode
  ? (await browserStudio()).autoMatch(id, progress, signal)
  : request(`${patchApi(id)}/match`, { method: 'POST', signal });
