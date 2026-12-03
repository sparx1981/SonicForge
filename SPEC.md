# SonicForge specification

## 1. Project Overview

Build SonicForge, a local web application and Model Context Protocol (MCP) server that enables Claude Code to reverse-engineer reference audio samples into programmatic, zero-dependency sound effects for Web and Android games.

Core Workflow:

The user uploads an audio file (.wav, .mp3, .ogg) or provides a URL.

SonicForge decodes the audio and extracts a detailed acoustic fingerprint (envelopes, transients, frequency bands, spectral centroid, pitch contour).

Claude Code reads the fingerprint, writes a programmatic synthesis patch using the Web Audio API, and calls SonicForge's headless renderer to compare its synthesized output numerically against the reference sample.

Claude iterates on the patch until the similarity score is high, while the user auditions the sound live in the browser—complete with A/B switching and auto-generated controls for parametric sounds (e.g., engine RPM, throttle, wind speed).

The user exports the final sound as a standalone Web Audio TS/JS module (for web games) or as .wav/.ogg assets + parameter manifests (for Android games).

## 2. Tech Stack & Architecture

Monorepo Structure: npm workspaces (or clean single-repo layout with client/, server/, mcp/, patches/).

Frontend (client/): Vite + React + TypeScript + Tailwind CSS. Uses native browser AudioContext for real-time playback, Web Audio AnalyserNode for live visualization, and WebSocket/SSE for instant hot-reload when Claude edits a patch file.

Backend (server/): Node.js + Express + TypeScript. Handles URL downloading (bypassing browser CORS), file uploads, filesystem watching (chokidar), headless audio rendering, DSP analysis, and .wav/.ogg encoding.

Headless Audio Engine: Use web-audio-engine for its pure JavaScript OfflineAudioContext. Run the same patch source in the browser and in Node.js. Use listening tests to check for differences between renderers.

Assistant integration (mcp/): Register the local stdio MCP server in .mcp.json for Claude Code and .codex/config.toml for Codex. Both entry points use the same engine and filesystem.

## 3. Core Data Model: Sound Patches

Every sound lives in its own folder under patches/<patch-id>/ so Claude Code can edit files directly and version-control them cleanly.

```text
patches/
└── car-engine-v8/
    ├── reference.wav       # Normalized mono/stereo 44.1kHz reference audio
    ├── analysis.json       # Cached acoustic fingerprint of the reference
    ├── patch.ts            # Pure Web Audio API synthesis module
    └── meta.json           # Patch identity and mode
```

### Patch Contract (patch.ts)

Every patch.ts must export a metadata object and a createSound function that works with both AudioContext (live) and OfflineAudioContext (headless rendering):

```ts
export type SoundMode = 'one-shot' | 'parametric';

export interface ParamDef {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step?: number;
  unit?: string; // e.g., "RPM", "Hz", "%"
  control?: 'slider' | 'xy-x' | 'xy-y' | 'toggle';
}

export interface PatchMetadata {
  id: string;
  name: string;
  mode: SoundMode;
  durationSec: number; // Render length for one-shots or parameter sweeps
  params: ParamDef[];
}

export interface SoundInstance {
  start(time?: number): void;
  stop(time?: number): void;
  setParam(id: string, value: number, rampSec?: number): void;
}

export function createSound(
  ctx: BaseAudioContext,
  destination: AudioNode,
  initialParams?: Record<string, number>
): SoundInstance;
```

One-Shot Sounds (e.g., ball kick, wall impact, UI click): Trigger once via start(), self-terminate after durationSec. May still expose optional parameters (e.g., intensity, pitchVariation) for dynamic game playback.

Parametric Sounds (e.g., vehicle engine, siren, footsteps on gravel): Run continuously after start() until stop(), responding smoothly to setParam() calls via AudioParam.setTargetAtTime or linearRampToValueAtTime.

## 4. Audio Analysis & Comparison Engine ("Claude's Ears")

The backend translates raw PCM (Float32Array) into structured metrics for Codex and Claude Code.

Acoustic Fingerprint (analysis.json)

Computed for both the reference sample and any rendered synthesis:

Duration & Silence Trimming: Active duration (ms), peak amplitude (dBFS), RMS loudness (dBFS), crest factor (peak-to-RMS ratio, critical for distinguishing punchy impacts from sustained drones).

Amplitude Envelope: Normalized RMS values sampled in 20–50 time buckets (e.g., every 10–25ms), plus detected Attack time (ms to peak), Decay time (ms to -20dB), and Transient peaks (timestamps + strengths).

Frequency Band Energy (6-Band Spectrum): Relative energy (%) across:

Sub-bass (20–60 Hz)

Bass (60–250 Hz)

Low-Mid (250–500 Hz)

Mid (500–2000 Hz)

High-Mid (2000–6000 Hz)

Brilliance/Air (6000–20000 Hz)

Spectral Features (Over Time):

Spectral Centroid (brightness in Hz: start, peak, average, end).

Zero-Crossing Rate (noisiness vs. tonality indicator).

Dominant Fundamental / Pitch Contour (estimated F0 at key time slices using autocorrelation/YIN, vital for kicks, engines, and tonal SFX).

Comparison & Diff Output

When comparing synthesized vs. reference, return:

Overall Match Score (0–100): Weighted composite of Envelope Correlation (35%), 6-Band Spectral Similarity (35%), Spectral Centroid Trajectory (15%), and Crest/Transient Match (15%).

Per-Metric Delta Table: Exact numeric differences (e.g., subBass: -14%, attackMs: +18ms, centroidHz: +850Hz).

Plain-English Diagnostics: Automated hints generated from the deltas, e.g.:

"Synthesized attack is 18ms too slow—tighten oscillator/noise envelope attack."

"Missing low-end punch: Bass (60–250Hz) is 16% lower than reference."

"Too bright/noisy: Spectral centroid is 1.2kHz higher; lower low-pass filter cutoff."

## 5. Claude Code Interaction Layer (Dual Mode)

Mode A: File-Based + Hot Reload

Claude Code can directly create or edit patches/<id>/patch.ts.

The backend watches patches/ with chokidar. On save, it broadcasts a WebSocket event to the React UI, which immediately reloads the patch module so the user can press Play or A/B test without refreshing.

Mode B: Local MCP Server (mcp/index.ts)

Provide a .mcp.json file in the project root so Claude Code auto-discovers the server. Set MCP tool annotations (readOnlyHint: true on read/analysis tools) to minimize unnecessary permission prompts.

Required MCP Tools:

list_patches (read-only): Lists all patches, their mode (one-shot | parametric), and latest similarity score.

ingest_reference: Accepts a local file path or URL + patchId + mode. Downloads/converts audio to normalized 44.1kHz WAV, saves it to patches/<id>/reference.wav, and runs initial analysis.

get_reference_analysis (read-only): Returns the full acoustic fingerprint JSON for patches/<id>/reference.wav.

render_and_compare: Headlessly renders patches/<id>/patch.ts using OfflineAudioContext (for parametric sounds, accepts an optional parameter automation curve to match a reference sweep), computes the acoustic fingerprint, compares it against reference.wav, saves the rendered preview WAV, and returns the Match Score, deltas, and diagnostics.

export_patch: Triggers the export pipeline for a target platform (web, android-oneshot, android-parametric) and returns the output file paths.

## 6. Web Application UI

Design a clean, dark-mode studio interface (similar to a DAW/synth inspector):

Sidebar (Patch Library):

List of all patches in patches/ with mode badge (ONE-SHOT / PARAMETRIC) and current Match Score badge.

"New Sound" button: Modal to upload a local audio file or paste a URL, pick mode, and initialize a patch folder.

Main Stage — Visual Comparison:

Overlay Waveform Display: Reference waveform (muted blue) overlaid with Synthesized waveform (bright amber/green).

6-Band Frequency Bar Comparison: Side-by-side reference vs. synth spectrum bars.

A/B Audition Bar: Big Play Reference [R], Play Synth [Space], and A/B Toggle [Tab] buttons, plus loop toggle.

Dynamic Parametric Control Deck:

Automatically reads metadata.params from patch.ts and renders interactive controls:

slider → Precision range slider with live numeric readout and unit.

xy-x / xy-y → 2D interactive XY pad (e.g., RPM on X, Throttle/Load on Y).

toggle → On/off switch.

Includes a Record Sweep button to test how parameter changes sound in real time.

Diagnostics & Match Score Drawer:

Displays the exact same numeric breakdown and diagnostic hints that Claude Code sees via MCP, so the user can give targeted feedback (e.g., "Claude, the match score is 84 but it still sounds too metallic").

Export Modal:

One-click export options for Web and Android targets.

## 7. Cross-Platform Export Pipeline (Web + Android)

Because target games include both Web and Android, the export system must support:

Web Game Export (.ts / .js):

Bundles patch.ts into a standalone, zero-dependency ES module that takes any browser AudioContext and plays the sound directly.

Android One-Shot Export (.wav + .ogg):

Renders clean 44.1kHz 16-bit PCM .wav and Vorbis .ogg files ready for Android SoundPool, Unity, Godot, or LibGDX.

Variation Batching: Optional setting to export N subtle variations (e.g., kick_01.ogg to kick_05.ogg) by slightly randomizing patch parameters so repeated game impacts don't sound robotic.

Android Parametric Export (Stems + Manifest):

For continuous sounds like engines, renders seamless looping .wav/.ogg stems at key parameter checkpoints (e.g., Idle, Mid-RPM, Redline) plus a manifest.json defining the pitch-shift and crossfade curves between stems—ready to drop into Android Oboe, SoundPool, or game engines.

## 8. Implementation Phases

Build and verify in this exact order:

Phase 1 — Core Engine & Analysis (server/): Set up the Node/TypeScript backend, reference audio ingestion (file + URL), WAV decoding, web-audio-engine headless OfflineAudioContext rendering, and the DSP acoustic fingerprint + comparison scorer. Include 2 starter patches (kick-ball one-shot and engine-loop parametric) to validate the pipeline.

Phase 2 — MCP Server (mcp/): Build the stdio MCP server wrapping the Phase 1 engine, create .mcp.json and .codex/config.toml, and verify all 5 tools work end-to-end.

Phase 3 — Studio Frontend (client/): Build the Vite + React UI with patch hot-reloading, waveform/spectrum comparison, A/B playback, and auto-generated parametric controls.

Phase 4 — Export Pipeline: Implement the standalone Web TS/JS bundler, Android .wav/.ogg variation renderer, and parametric stem + manifest exporter.

## Implementation checkpoint

Implement Phase 1 and Phase 2 first. Verify the engine and all five MCP tools with the two starter patches, then pause for the user's MCP connection test before starting the studio UI. The export tool needs working outputs for the Phase 2 smoke test. Phase 4 adds target-player verification and validates loop quality on real references.

See README.md for setup and verification commands. The original Word specification is retained alongside this Markdown edition.
