import type { analyze, compare } from '../../server/analysis.js';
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
export const patchApi = (id: string) => `/api/patches/${encodeURIComponent(id)}`;

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  if (response.status === 401) window.location.assign('/api/login');
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error ?? `Request failed (${response.status}).`);
  }
  return response.json();
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const ingest = (id: string, mode: SoundMode, source: File | string) => {
  if (typeof source === 'string') return request(`${patchApi(id)}/reference`, json({ mode, url: source }));
  const form = new FormData();
  form.set('mode', mode);
  form.set('file', source);
  return request(`${patchApi(id)}/reference`, { method: 'POST', body: form });
};

export const comparePatch = (id: string, automation?: AutomationPoint[], initialParams?: Record<string, number>) =>
  request<Comparison>(`${patchApi(id)}/compare`, json({ automation, initialParams }));

export const exportPatch = (id: string, target: Target, variations?: number) =>
  request<{ downloads: { name: string; url: string }[] }>(`${patchApi(id)}/export`, json({ target, variations }));

export type Preset = { id: string; name: string; mode: SoundMode };
export const createPreset = (id: string, preset: string) =>
  request<{ id: string }>('/api/patches', json({ id, preset }));
export const saveSettings = (id: string, values: Record<string, number>) =>
  request<Record<string, number>>(`${patchApi(id)}/settings`, { ...json(values), method: 'PUT' });
