# SonicForge

SonicForge is a local sound-design engine for building zero-dependency Web Audio patches from reference audio. The studio, audio engine, and stdio MCP server share a local patch library. Ball Kick and V8 Engine include synthesized demo references for trying the comparison workflow.

## Run locally

Install Node.js 22 or later and FFmpeg with the Vorbis encoder enabled. From the repository root, run:

```sh
npm ci
npm run check
npm test
npm run build
npm run server
```

Open the studio at `http://127.0.0.1:3000`. It accepts WAV, MP3, and Ogg references up to 30 seconds and 32 MiB, normalizes the peak, and stores a 44.1 kHz WAV. Use WAV for loop exports when exact frame boundaries matter. Run SonicForge with trusted local patch source, since rendering executes that code in Node.js.

Use `npm run dev` to develop the studio without a separate build. The app and API share the same port. Use `npx playwright install chromium` and `npm run test:studio` to run the browser workflow test, or point `CHROMIUM_PATH` at an existing Chromium binary.

## Studio workflow

1. Choose **New sound** and select a preset, upload audio, or import a public URL. Presets create an editable patch immediately. For a reference-only sound, add `patches/<id>/patch.ts`. The studio reloads local patch changes automatically.
2. Use **Play Reference**, **Play Synth**, and **A/B** to audition both sounds. The **R**, **Space**, and **A** shortcuts work outside form controls.
3. Move a slider or an XY pad to tune the live patch. **Compare** renders the current values offline and updates the waveform, spectrum, and diagnostics. **Record sweep** captures parameter changes from a live audition and compares the recorded curve when a reference is available.
4. Use **Rapid fire** or **Sweep** to hear the patch under game-like conditions. **Save settings** stores the values in `patches/<id>/settings.json`. Use **Reset to preset** to restore the source defaults.
5. Choose **Export** to save the current settings and prepare a ZIP with the assets and integration instructions. Individual files are available alongside the ZIP.

## Browser-only studio

```sh
npm ci
npm run build:browser
npm run preview:browser
```

The preview command prints a local address. For Vercel, import this repository and leave `SONICFORGE_BACKEND_URL` unset. The deployment builds and serves `client/browser-dist` as static files. The browser edition starts with an empty library and the five built-in presets available under **New sound**.

- Import an audio file or a video clip whose audio your browser can decode. Use **Use a segment** to set the start and length. Choose **Match sound** on the resulting reference to generate a patch, or choose a preset if you prefer to tune one by hand.
- **Match sound** renders and scores several pitched, metallic, and filtered noise candidates, then opens the best candidate as a new editable patch. The source patch stays in the library. Use a segment of 10 seconds or less, then audition and tune the layers by ear. Desktop SonicForge can also match imported files and direct media URLs. YouTube watch-page URLs are unsupported.
- Save settings to the current browser's IndexedDB. Project data stays with that browser profile and site origin. Clearing site data removes the library, so keep a project ZIP for work you want to retain.
- **Export** bundles Web Audio JavaScript or Android one-shot WAV files. For Ogg and Android loop stems, transfer the project to the desktop edition.
- **Project ZIP** includes the patch and saved settings. Check **Include reference audio** if you want the reference to travel with the project. Use **Import project** in the desktop studio to add it to the library that MCP reads. Only import project ZIPs with code you trust.
- After local edits or MCP-assisted refinement, export a fresh project ZIP in the desktop studio and import it on the original device. The browser import dialog lets you explicitly replace an existing project. Desktop imports require an unused ID to protect local patch files.

Run `npm run test:browser` with Playwright's Chromium or set `CHROMIUM_PATH` to your browser binary. The test covers transfer from the static browser build to the desktop MCP server and back, while blocking all API requests from the browser-only page.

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
| `POST /api/patches/:id/compare` | Optional JSON `automation` and `initialParams` |
| `POST /api/patches/:id/export` | JSON `target` and optional `variations` |

Generated reference, analysis, comparison, preview, and export files are ignored by Git. The tests use synthesized fixtures so they can run without licensed samples or network access. To judge the scoring against real sounds, use a small set of references you have permission to use and record listening notes alongside scores.

## Hosted studio

The optional split deployment uses Vercel for the static UI and a single Docker backend with FFmpeg and a persistent disk. The included [Render Blueprint](render.yaml) uses a paid Starter service and mounts a 1 GB disk at `/data`. The Dockerfile also works with other container hosts that support persistent volumes. Keep the backend at one replica so all requests and file-watch events use the same data.

1. Create a Vercel project from this repository and choose its canonical HTTPS domain. Use Node.js 24 and keep the repository root as the project root. The first Vercel deployment needs the backend URL.
2. Deploy the Render Blueprint from the same Git branch. Set `SONICFORGE_PUBLIC_URL` to the canonical Vercel origin, with no path. Generate a random `SONICFORGE_PROXY_KEY` of at least 32 characters. Render generates a separate `SONICFORGE_ACCESS_KEY`, which you use to sign in to SonicForge.
3. In the Vercel project, set `SONICFORGE_BACKEND_URL` to the Render HTTPS origin and `SONICFORGE_PROXY_KEY` to the same secret set on Render. Deploy to the canonical domain. The Vercel rewrite keeps the UI and API on the same browser origin and adds the proxy key server-side. Never prefix either secret with `VITE_`.
4. Open the Vercel URL and sign in using the Render dashboard’s `SONICFORGE_ACCESS_KEY`. Try a preset and export a ZIP to check the hosted workflow. The backend's `/healthz` endpoint is available for health checks without a key.

The hosted workspace is single-user. It seeds the two original demo patches on first boot and keeps edits, uploads, settings, and exports on the attached disk. Each Vercel domain that needs independent testing requires a matching backend origin configuration. No repository or deployment secret is required for local development.
