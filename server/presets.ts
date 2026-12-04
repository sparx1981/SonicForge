export const presets = [
  { id: 'ui-click', name: 'UI Click', mode: 'one-shot' },
  { id: 'pickup', name: 'Pickup Chime', mode: 'one-shot' },
  { id: 'impact', name: 'Ball Kick', mode: 'one-shot', starter: 'kick-ball' },
  { id: 'whoosh', name: 'Whoosh', mode: 'one-shot' },
  { id: 'engine', name: 'V8 Engine', mode: 'parametric', starter: 'engine-loop' },
] as const;
