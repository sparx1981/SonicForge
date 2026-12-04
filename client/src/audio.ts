import { useCallback, useEffect, useRef, useState } from 'react';
import type { Patch, SoundInstance } from '../../server/types.js';
import { patchApi } from './api.js';

export type Source = 'reference' | 'synth';
const sampleRate = 44100;

export async function readAudio(id: string, source: 'reference' | 'preview', signal: AbortSignal) {
  const response = await fetch(`${patchApi(id)}/audio/${source}`, { signal });
  if (!response.ok) throw new Error(`Could not load ${source} audio.`);
  return new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(await response.arrayBuffer());
}

export async function loadModule(id: string, revision: number): Promise<Patch> {
  const url = `${patchApi(id)}/module.js?v=${revision}`;
  return import(/* @vite-ignore */ url);
}

export async function renderPreview(patch: Patch, values: Record<string, number> = {}) {
  const { durationSec, mode } = patch.metadata;
  const context = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);
  const sound = patch.createSound(context, context.destination, values);
  sound.start(0);
  if (mode === 'parametric') sound.stop(durationSec - 0.015);
  return context.startRendering();
}

type Playing = { stop: () => void; started: number; duration: number; loop: boolean; source: Source };

export function useAudition() {
  const context = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const playing = useRef<Playing | null>(null);
  const live = useRef<SoundInstance | null>(null);
  const liveValues = useRef<Record<string, number>>({});
  const generation = useRef(0);
  const [source, setSource] = useState<Source | null>(null);

  const stop = useCallback(() => {
    generation.current++;
    const previous = playing.current;
    playing.current = null;
    previous?.stop();
    live.current = null;
    setSource(null);
  }, []);

  const play = useCallback(async (
    next: Source, reference: AudioBuffer | null, patch: Patch | null,
    values: Record<string, number>, loop: boolean, rendered?: AudioBuffer | null, offset = 0, game?: 'rapid' | 'sweep',
  ) => {
    stop();
    const startedGeneration = generation.current;
    const ctx = context.current ??= new AudioContext();
    if (!analyser.current) {
      analyser.current = ctx.createAnalyser();
      analyser.current.fftSize = 512;
      analyser.current.connect(ctx.destination);
    }
    await ctx.resume();
    if (generation.current !== startedGeneration) return;
    const buffer = next === 'reference' ? reference : rendered;
    const started = ctx.currentTime;
    const complete = () => {
      if (generation.current === startedGeneration) stop();
    };
    let duration: number;
    let stopPlayback: () => void;
    let repeating = loop;
    if (buffer) {
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.loop = loop;
      node.connect(analyser.current);
      duration = buffer.duration;
      offset = Math.max(0, Math.min(offset, duration - 0.001));
      node.onended = complete;
      node.start(started, offset);
      stopPlayback = () => {
        node.onended = null;
        node.stop();
        node.disconnect();
      };
    } else if (next === 'synth' && patch) {
      const output = ctx.createGain();
      output.connect(analyser.current);
      duration = patch.metadata.durationSec;
      liveValues.current = { ...values };
      const startVoice = () => {
        const sound = patch.createSound(ctx, output, liveValues.current);
        live.current = sound;
        sound.start(ctx.currentTime);
      };
      let timer: ReturnType<typeof setInterval> | ReturnType<typeof setTimeout> | undefined;
      const voices: SoundInstance[] = [];
      repeating = !game && (loop || patch.metadata.mode === 'parametric');
      if (game === 'rapid') {
        const interval = 0.13;
        let seed = 47;
        for (let i = 0; i < 6; i++) {
          const varied = { ...values };
          for (const param of patch.metadata.params) {
            if (param.control === 'toggle') continue;
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            const value = (values[param.id] ?? param.default) + (seed / 2147483648 - 1) * (param.max - param.min) * 0.07;
            varied[param.id] = Math.min(param.max, Math.max(param.min, value));
          }
          const voice = patch.createSound(ctx, output, varied);
          voices.push(voice);
          voice.start(started + i * interval);
        }
        duration += interval * 5;
        timer = setTimeout(complete, duration * 1000 + 25);
      } else {
        startVoice();
        if (game === 'sweep') {
          const param = patch.metadata.params.find(item => item.control === 'xy-x')
            ?? patch.metadata.params.find(item => item.control !== 'toggle');
          duration = Math.max(1, duration);
          const sweepDuration = duration;
          timer = setInterval(() => {
            const phase = (ctx.currentTime - started) / sweepDuration;
            if (phase >= 1) complete();
            else if (param) live.current?.setParam(param.id, param.min + (param.max - param.min) * Math.sin(Math.PI * phase));
          }, 25);
          if (param) live.current?.setParam(param.id, param.min);
        } else if (patch.metadata.mode === 'one-shot') {
          timer = loop ? setInterval(startVoice, duration * 1000) : setTimeout(complete, duration * 1000 + 20);
        }
      }
      stopPlayback = () => {
        clearInterval(timer);
        live.current?.stop(ctx.currentTime);
        voices.forEach(voice => voice.stop(ctx.currentTime));
        output.gain.setTargetAtTime(0, ctx.currentTime, 0.002);
        setTimeout(() => output.disconnect(), 30);
      };
    } else {
      throw new Error(`Load a ${next === 'synth' ? 'synthesis patch' : 'reference'} before playing.`);
    }
    playing.current = { stop: stopPlayback, started: started - (buffer ? offset : 0), duration, loop: repeating, source: next };
    setSource(next);
  }, [stop]);

  const setParam = useCallback((id: string, value: number) => {
    liveValues.current[id] = value;
    live.current?.setParam(id, value);
  }, []);

  useEffect(() => () => {
    stop();
    if (context.current && context.current.state !== 'closed') void context.current.close();
    context.current = null;
    analyser.current = null;
  }, [stop]);
  return { source, analyser, playing, context, play, stop, setParam };
}
