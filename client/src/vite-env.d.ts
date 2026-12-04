/// <reference types="vite/client" />

declare module 'virtual:sonicforge-presets' {
  const assets: Record<string, { template: string; script: string }>;
  export default assets;
}
