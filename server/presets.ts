export const presets = [
  { id: 'ui-click', name: 'UI Click', mode: 'one-shot' },
  { id: 'pickup', name: 'Pickup Chime', mode: 'one-shot' },
  { id: 'impact', name: 'Ball Kick', mode: 'one-shot', starter: 'kick-ball' },
  { id: 'whoosh', name: 'Whoosh', mode: 'one-shot' },
  { id: 'engine', name: 'V8 Engine', mode: 'parametric', starter: 'engine-loop' },
] as const;

export type PresetDefinition = typeof presets[number];

export function presetSource(preset: PresetDefinition, id: string, template: string) {
  if ('starter' in preset) {
    return template.replace(/id: '[^']+', name: '[^']+'/, `id: ${JSON.stringify(id)}, name: ${JSON.stringify(preset.name)}`);
  }
  const duration = { 'ui-click': 0.06, pickup: 0.36, whoosh: 0.48 }[preset.id];
  return template.replace('__ID__', JSON.stringify(id)).replace('__NAME__', JSON.stringify(preset.name))
    .replace('__DURATION__', String(duration)).replace('__KIND__', JSON.stringify(preset.id));
}
