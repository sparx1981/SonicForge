export type SoundMode = 'one-shot' | 'parametric';

export interface ParamDef {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step?: number;
  unit?: string;
  control?: 'slider' | 'xy-x' | 'xy-y' | 'toggle';
}

export interface PatchMetadata {
  id: string;
  name: string;
  mode: SoundMode;
  durationSec: number;
  params: ParamDef[];
}

export interface SoundInstance {
  start(time?: number): void;
  stop(time?: number): void;
  setParam(id: string, value: number, rampSec?: number): void;
}

export interface Patch {
  metadata: PatchMetadata;
  createSound(ctx: BaseAudioContext, destination: AudioNode, initialParams?: Record<string, number>): SoundInstance;
}

export interface AutomationPoint {
  time: number;
  id: string;
  value: number;
}

export interface PCM {
  sampleRate: number;
  channels: Float32Array[];
}
