import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { maxDurationSec, maxInputBytes, sampleRate } from './pcm.js';

export const projectId = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits, and hyphens for the patch ID.');
const settings = z.record(z.string().max(80), z.number());
const manifestSchema = z.object({
  version: z.literal(1),
  id: projectId,
  name: z.string().min(1).max(160),
  mode: z.enum(['one-shot', 'parametric']),
  settings,
});
export const patchMetadataSchema = z.object({
  id: projectId, name: z.string().min(1).max(160), mode: manifestSchema.shape.mode,
  durationSec: z.number().min(0.02).max(maxDurationSec),
  params: z.array(z.object({
    id: z.string().min(1).max(80), label: z.string().min(1), min: z.number(), max: z.number(), default: z.number(),
    step: z.number().positive().optional(), unit: z.string().optional(),
    control: z.enum(['slider', 'xy-x', 'xy-y', 'toggle']).optional(),
  }).refine(param => param.max >= param.min && param.default >= param.min && param.default <= param.max)).max(100)
    .refine(params => new Set(params.map(param => param.id)).size === params.length),
});

export type ProjectManifest = z.infer<typeof manifestSchema>;
export type Project = {
  manifest: ProjectManifest;
  source?: string;
  script?: string;
  reference?: Uint8Array<ArrayBuffer>;
};
const codeLimit = 1024 * 1024;
export const projectLimit = maxInputBytes;
const limits = new Map([
  ['project.json', 64 * 1024], ['patch.ts', codeLimit], ['patch.js', codeLimit],
  ['reference.wav', sampleRate * maxDurationSec * 4 + 44],
]);

export function packProject(project: Project) {
  const manifest = manifestSchema.parse(project.manifest);
  return zipSync({
    'project.json': strToU8(JSON.stringify(manifest, null, 2)),
    ...(project.source ? { 'patch.ts': strToU8(project.source) } : {}),
    ...(project.script ? { 'patch.js': strToU8(project.script) } : {}),
    ...(project.reference ? { 'reference.wav': project.reference } : {}),
  }, { level: 0 });
}

export function unpackProject(bytes: Uint8Array): Project {
  if (bytes.byteLength > projectLimit) throw new Error('Project ZIP exceeds 32 MiB.');
  const seen = new Set<string>();
  const files = unzipSync(bytes, { filter: file => {
    const limit = limits.get(file.name);
    if (!limit || seen.has(file.name) || file.originalSize > limit) throw new Error('Invalid project archive entry.');
    seen.add(file.name);
    return true;
  } });
  if (!files['project.json']) throw new Error('This ZIP is missing its SonicForge project manifest.');
  const source = files['patch.ts'] && strFromU8(files['patch.ts']);
  const script = files['patch.js'] && strFromU8(files['patch.js']);
  const reference = files['reference.wav'];
  if (Boolean(source) !== Boolean(script) || (!source && !reference)) {
    throw new Error('The project needs patch source and its renderable module, or a WAV reference.');
  }
  if (reference && (strFromU8(reference.slice(0, 4)) !== 'RIFF' || strFromU8(reference.slice(8, 12)) !== 'WAVE')) {
    throw new Error('The project reference must be a WAV file.');
  }
  return {
    manifest: manifestSchema.parse(JSON.parse(strFromU8(files['project.json']))), source, script, reference: reference?.slice(),
  };
}
