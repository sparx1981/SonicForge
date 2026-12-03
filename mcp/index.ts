import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { exportPatch, getReferenceAnalysis, ingestReference, listPatches, renderAndCompare } from '../server/engine.js';
import { automation, mode, patchId, target, variations } from '../server/schemas.js';

const server = new McpServer({ name: 'sonicforge', version: '0.1.0' });
const readOnly = { readOnlyHint: true };
const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

server.registerTool('list_patches', {
  description: 'List sound patches, their modes, and their latest comparison scores.',
  annotations: readOnly,
}, async () => result(await listPatches()));

server.registerTool('ingest_reference', {
  description: 'Decode and analyze a local WAV, MP3, or Ogg file or public HTTP(S) URL.',
  inputSchema: { patchId, mode, source: z.string().min(1) },
}, async input => result(await ingestReference(input.patchId, input.mode, input.source)));

server.registerTool('get_reference_analysis', {
  description: 'Read the acoustic fingerprint for a patch reference.',
  inputSchema: { patchId }, annotations: readOnly,
}, async input => result(await getReferenceAnalysis(input.patchId)));

server.registerTool('render_and_compare', {
  description: 'Render trusted local patch code, apply optional automation in seconds, and compare it with the reference.',
  inputSchema: { patchId, automation },
}, async input => result(await renderAndCompare(input.patchId, input.automation)));

server.registerTool('export_patch', {
  description: 'Export standalone web modules, Android one-shot assets, or Android parametric stems.',
  inputSchema: { patchId, target, variations },
}, async input => result(await exportPatch(input.patchId, input.target, input.variations)));

await server.connect(new StdioServerTransport());
