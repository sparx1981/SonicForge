import { deploymentEnv, routes, type VercelConfig } from '@vercel/config/v1';

const backend = process.env.SONICFORGE_BACKEND_URL;
const origin = backend ? new URL(backend) : undefined;
if (origin && (origin.protocol !== 'https:' || origin.href !== origin.origin + '/')) {
  throw new Error('Set SONICFORGE_BACKEND_URL to the container backend HTTPS origin.');
}

export const config: VercelConfig = {
  framework: 'vite',
  buildCommand: origin ? 'npm run build' : 'npm run build:browser',
  outputDirectory: origin ? 'client/dist' : 'client/browser-dist',
  routes: origin ? [
    routes.rewrite('/api/(.*)', `${origin.origin}/api/$1`, {
      requestHeaders: {
        'x-sonicforge-proxy-key': deploymentEnv('SONICFORGE_PROXY_KEY'),
      },
    }),
  ] : [],
};
