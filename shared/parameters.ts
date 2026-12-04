import type { PatchMetadata } from '../server/types.js';

export function settingsFor(metadata: PatchMetadata, proposed: Record<string, number>) {
  return Object.fromEntries(metadata.params.map(param => {
    const value = proposed[param.id];
    return [param.id, Number.isFinite(value) ? Math.max(param.min, Math.min(param.max, value)) : param.default];
  }));
}
