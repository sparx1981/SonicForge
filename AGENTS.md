# SonicForge Sound Design & Engineering Guide

You are working inside **SonicForge**, a programmatic sound effect studio. Your job is to reverse-engineer reference audio samples into clean, zero-dependency **Web Audio API** synthesis modules (`patches/<id>/patch.ts`) that use the same patch source in both the browser (`AudioContext`) and headless Node.js (`OfflineAudioContext`).

---

## 1. Strict Patch Engineering Rules

Every sound patch lives at `patches/<patch-id>/patch.ts` and must obey these constraints:

1. **Zero Runtime Dependencies:** Use only standard Web Audio API nodes (`OscillatorNode`, `AudioBufferSourceNode`, `BiquadFilterNode`, `GainNode`, `WaveShaperNode`, `DynamicsCompressorNode`, `DelayNode`, `StereoPannerNode`).
2. **Headless Compatibility:** Never reference `window`, `document`, `Audio`, or browser-only globals inside `patch.ts`. Always accept `ctx: BaseAudioContext` and `destination: AudioNode`.
3. **Deterministic Noise:** When generating noise buffers for one-shots, use a simple seeded PRNG (e.g., Mulberry32) so `render_and_compare` produces consistent scores across runs.
4. **No Clicks or Errors:**
   * Never pass `0` to `exponentialRampToValueAtTime()` — always ramp to `0.0001`, then set to `0` or stop the node.
   * Always apply a minimum `2–5ms` attack/release ramp on gain envelopes to prevent DC clicks.
   * Keep peak output below `0 dBFS` using a master `GainNode` (or soft-clipper `WaveShaperNode`).
5. **Smooth Parametric Control:** Inside `setParam(id, value, rampSec = 0.03)`, always use `param.setTargetAtTime(value, ctx.currentTime, rampSec / 3)` or `linearRampToValueAtTime` to avoid zipper noise.

---

## 2. The MCP Iteration Loop

Follow this exact loop whenever creating or refining a sound:

1. **Inspect:** Call `get_reference_analysis` for the target `patchId` (or `ingest_reference` if starting from a new file/URL).
2. **Deconstruct:** Read the acoustic fingerprint before writing any code. Identify the layers needed (e.g., *transient click + pitched body + filtered noise tail*).
3. **Synthesize:** Write or update `patches/<id>/patch.ts` implementing `metadata` and `createSound`.
4. **Evaluate:** Call `render_and_compare` to render your patch headlessly and get the Match Score (`0–100`), 6-band spectral deltas, envelope deltas, and diagnostics.
5. **Iterate:** Make targeted adjustments based on the deltas (see Section 3).
   * Aim for a **Match Score ≥ 85** (or ≥ 80 for complex organic/noisy sounds).
   * After **5–6 iterations** or once improvements plateau, pause and ask the user to audition the sound in the browser UI via A/B toggle for subjective feedback.
6. **Export:** When the user approves the sound, call `export_patch` for their target platform (`web`, `android-oneshot`, or `android-parametric`).

---

## 3. Translating Acoustic Fingerprints to DSP

Use the `analysis.json` metrics and `render_and_compare` deltas to guide your edits:

| Metric / Delta | What It Means | DSP Adjustment |
| :--- | :--- | :--- |
| **Attack too slow (`+ms`)** | Missing initial snap/punch | Shorten gain attack to `0.002–0.005s`; add a 5–15ms high-passed noise burst or fast sine pitch-drop. |
| **Crest factor too low** | Sound is too flat/squashed | Increase transient layer gain relative to body/tail; shorten decay curve (`exponentialRamp`). |
| **Sub-bass / Bass deficit** | Sound feels thin | Add a `sine` or `triangle` oscillator sweeping down into `50–150 Hz`. |
| **High-Mid / Air excess** | Sound is too harsh or metallic | Lower `BiquadFilterNode` (`lowpass`) cutoff frequency or reduce filter `Q`. |
| **Spectral Centroid drops over time** | Reference gets darker as it decays | Automate a `lowpass` filter cutoff sweeping downward alongside the amplitude envelope. |
| **High Zero-Crossing Rate (ZCR)** | Reference is predominantly noisy | Rely more on filtered noise buffers than pitched oscillators. |
| **Clear F0 Pitch Contour** | Reference has a tonal/pitched core | Match the starting and ending frequencies with an oscillator `frequency.exponentialRampToValueAtTime`. |

---

## 4. Web Audio API Sound Design Cookbook

### A. Impacts & One-Shots (Kicks, Wall Hits, Collisions)
Never use a single oscillator for an impact. Build in **3 layers** summed into a master gain/soft-clipper:
1. **Transient (0–15ms):** Short burst of bandpass/highpass noise (`1.5–5 kHz`) or a very fast triangle pitch-drop (`800 Hz → 150 Hz` in `10ms`) for the physical "contact" click.
2. **Body (10–150ms):** `sine` or `triangle` oscillator with a fast downward pitch envelope (e.g., `180 Hz → 55 Hz` over `60ms`). Controls the perceived weight/size of the object.
3. **Tail / Texture (20–300ms):** Filtered noise (`lowpass` or `bandpass`) representing surface resonance, scrape, or room thud.

### B. Parametric Sounds (Engines, Motors, Wind, Sirens)
Continuous sounds must respond smoothly to `setParam()` without restarting nodes:
* **Engines / Motors:**
  * Use 2–3 slightly detuned `sawtooth` oscillators (representing cylinder firing harmonics) routed through a `WaveShaperNode` (subtle tanh saturation) and a `lowpass` filter.
  * Map `rpm` parameter to:
    * Oscillator fundamental frequency (`rpm / 60 * cylinders / 2`).
    * Filter cutoff frequency (opens up as RPM and `throttle`/`load` increase).
    * Subtle LFO amplitude modulation (chug/idle roughness at low RPM).
  * Layer filtered noise (`bandpass` sweeping with RPM) for mechanical/intake air hiss.
* **Wind / Whooshes:**
  * Looping pink/brown noise buffer routed through two parallel `bandpass` filters with moderate `Q` (`2–6`).
  * Map `speed`/`intensity` to both filter center frequencies and master gain.

### C. UI & Tonal SFX (Clicks, Confirmations, Alerts)
* **Tactile Clicks:** `2–8ms` high-passed noise + a single `sine` cycle (`1000–2500 Hz`) with a `5–10ms` exponential decay.
* **Chimes / Collectibles:** 2–3 `sine` or `triangle` oscillators tuned to harmonic intervals (e.g., root + fifth + octave) with staggered `start()` times (`0ms`, `40ms`, `80ms`) and clean `150–400ms` exponential decays.

### D. Noise Shaping & Saturation Helpers
* **Noise Colors:**
  * *White:* Uniform random `[-1, 1]` (crisp impacts, hi-hats, steam).
  * *Pink:* `-3 dB/octave` roll-off (natural wind, rain, explosions, gravel).
  * *Brown:* `-6 dB/octave` roll-off (deep rumble, thunder, heavy machinery).
* **Soft Clipping (`WaveShaperNode`):** Use a `Math.tanh(x * drive)` curve to add warmth, grit, and glue layers together without harsh digital clipping.

## Repository workflow

Keep this guide identical in `AGENTS.md` and `CLAUDE.md`. See `README.md` for setup and `SPEC.md` for the implementation phases. Run `npm run check` and `npm test` before handing off changes. Browser and offline rendering can differ slightly, so evaluate scores on the offline renderer and audition in the browser when available.
