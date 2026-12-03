declare module 'web-audio-engine' {
  export const OfflineAudioContext: new (
    channels: number, length: number, sampleRate: number,
  ) => OfflineAudioContext;
}
