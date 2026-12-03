# SonicForge

SonicForge is a local sound-design engine for building zero-dependency Web Audio patches from reference audio. This checkout implements the engine and the stdio MCP server, with Ball Kick and V8 Engine as starter patches. The studio UI and browser audition are the next phase.

## Run locally

Install Node.js 22 or later and FFmpeg with the Vorbis encoder enabled. From the repository root, run:

```sh
npm ci
npm run check
npm test
npm run server
```

The HTTP API listens on `http://127.0.0.1:3000`. It accepts WAV, MP3, and Ogg references up to 30 seconds and 32 MiB, normalizes the peak, and stores a 44.1 kHz WAV. Use WAV for loop exports when exact frame boundaries matter. Run SonicForge with trusted local patch source, since rendering executes that code in Node.js.

## Connect an assistant

Open or reload this repository as a trusted project in Codex or Claude Code after running `npm ci`. The project config registers the `sonicforge` stdio server. Codex reads `.codex/config.toml` and `AGENTS.md`. Claude Code reads `.mcp.json` and `CLAUDE.md`. Keep the two guides identical. The MCP server runs independently of the HTTP API.

1. Call `list_patches` and check for `kick-ball` and `engine-loop`.
2. Call `ingest_reference` with `patchId`, `mode`, and `source`, using a local path or public HTTP(S) URL.
3. Call `get_reference_analysis` with `patchId`. For a new ID, add `patches/<id>/patch.ts` using a starter as a template.
4. Call `render_and_compare` with `patchId`. For parametric sweeps, supply optional `automation` points such as `{"time": 0.75, "id": "rpm", "value": 3000}`. Points use seconds from the start of the render.
5. Call `export_patch` with `patchId` and `target` set to `web`, `android-oneshot`, or `android-parametric`. One-shot exports accept an optional `variations` count.

The comparison includes the weighted score, component scores, signed deltas, diagnostics, and the local preview WAV path. Read the deltas alongside the score and audition exports on their target player. The bundled offline renderer and native browser engines can produce slightly different audio.

## HTTP API

| Method and path | Input |
| --- | --- |
| `GET /api/patches` | Lists availability and current match scores |
| `GET /api/patches/:id/analysis` | Returns the reference fingerprint |
| `POST /api/patches/:id/reference` | Multipart `file` and `mode`, or JSON `url` and `mode` |
| `POST /api/patches/:id/compare` | Optional JSON `automation` |
| `POST /api/patches/:id/export` | JSON `target` and optional `variations` |

Generated reference, analysis, comparison, preview, and export files are ignored by Git. The tests use synthesized fixtures so they can run without licensed samples or network access. To judge the scoring against real sounds, use a small set of references you have permission to use and record listening notes alongside scores.
