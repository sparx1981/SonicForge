import { useEffect, useRef } from 'react';
import { Activity, AudioLines, ChartNoAxesColumnIncreasing } from 'lucide-react';
import type { Analysis, Comparison } from './api.js';
import type { useAudition } from './audio.js';

const bands = [
  ['subBass', 'Sub', '20–60 Hz'],
  ['bass', 'Bass', '60–250 Hz'],
  ['lowMid', 'Low-mid', '250–500 Hz'],
  ['mid', 'Mid', '0.5–2 kHz'],
  ['highMid', 'High-mid', '2–6 kHz'],
  ['air', 'Air', '6–20 kHz'],
];

function drawWave(ctx: CanvasRenderingContext2D, audio: AudioBuffer, duration: number, width: number, height: number, color: string) {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const center = height / 2;
  const columns = Math.min(width, Math.ceil(audio.duration / duration * width));
  ctx.fillStyle = color;
  for (let x = 0; x < columns; x++) {
    const start = Math.floor(x * audio.sampleRate * duration / width);
    const end = Math.min(Math.max(start + 1, Math.floor((x + 1) * audio.sampleRate * duration / width)), audio.length);
    let bottom = 0, top = 0;
    for (const samples of channels) {
      for (let sample = start; sample < end; sample++) {
        bottom = Math.min(bottom, samples[sample]);
        top = Math.max(top, samples[sample]);
      }
    }
    ctx.fillRect(x, center - top * center, 1, Math.max(1, (top - bottom) * center));
  }
}

export function Waveform({ reference, synthesis, audition, onSeek }: {
  reference: AudioBuffer | null;
  synthesis: AudioBuffer | null;
  audition: ReturnType<typeof useAudition>;
  onSeek: (seconds: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const { playing, context, analyser } = audition;
  const duration = Math.max(reference?.duration ?? 0, synthesis?.duration ?? 0, 0.01);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const draw = () => {
      const ctx = node.getContext('2d');
      if (!ctx) return;
      const width = Math.max(1, Math.floor(node.clientWidth));
      const height = Math.max(1, Math.floor(node.clientHeight));
      const scale = window.devicePixelRatio || 1;
      node.width = Math.round(width * scale);
      node.height = Math.round(height * scale);
      ctx.scale(scale, scale);
      for (let i = 1; i < 8; i++) {
        ctx.fillStyle = i === 4 ? '#303844' : '#202630';
        ctx.fillRect(0, Math.round(i * height / 8), width, 1);
      }
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = '#202630';
        ctx.fillRect(Math.round(i * width / 8), 0, 1, height);
      }
      if (reference) drawWave(ctx, reference, duration, width, height, 'rgba(121, 158, 231, 0.77)');
      if (synthesis) drawWave(ctx, synthesis, duration, width, height, 'rgba(198, 239, 120, 0.86)');
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(node);
    return () => observer.disconnect();
  }, [reference, synthesis, duration]);

  useEffect(() => {
    let frame: number;
    const samples = new Uint8Array(512);
    const tick = () => {
      const active = playing.current;
      const elapsed = active && context.current ? context.current.currentTime - active.started : 0;
      const position = active?.loop ? elapsed % active.duration : elapsed;
      if (playhead.current) playhead.current.style.left = `${Math.min(100, Math.max(0, position / duration * 100))}%`;
      if (time.current) time.current.textContent = `${Math.max(position, 0).toFixed(2)} s`;
      let intensity = 0;
      if (active && analyser.current) {
        analyser.current.getByteTimeDomainData(samples);
        for (const sample of samples) intensity = Math.max(intensity, Math.abs(sample - 128) / 128);
      }
      if (meter.current) meter.current.style.transform = `scaleX(${Math.min(1, Math.sqrt(intensity))})`;
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [playing, context, analyser, duration]);

  return <section className="panel waveform" aria-labelledby="waveform-title">
    <div className="panel-heading">
      <h2 id="waveform-title"><Activity /> Waveform</h2>
      <div className="legend"><span className="ref-key">Reference</span><span className="synth-key">Synthesis</span></div>
    </div>
    <div className="signal">
      <div className="amplitude" aria-hidden="true"><span>+1.0</span><span>0</span><span>−1.0</span></div>
      <div className="plot" onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        onSeek((event.clientX - bounds.left) / bounds.width * duration);
      }}>
        <canvas ref={canvas} role="img" aria-label="Overlaid reference and synthesis amplitude over time" />
        <div className="playhead" ref={playhead} aria-hidden="true" />
        {!reference && !synthesis && <div className="plot-empty"><AudioLines /> Add a reference or a patch to view its waveform.</div>}
      </div>
      <div className="timeline mono" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => <span key={i}>{(duration * i / 4).toFixed(2)} s</span>)}
      </div>
    </div>
    <div className="signal-footer mono">
      <span ref={time}>0.00 s</span><span className="signal-divider">/</span><span>{duration.toFixed(2)} s</span>
      <div className="meter" title="Live output level"><div ref={meter} /></div>
    </div>
  </section>;
}

export function Spectrum({ reference, synthesis }: { reference: Analysis | null; synthesis: Analysis | null }) {
  const peak = Math.max(25, Math.ceil(Math.max(
    ...Object.values(reference?.bands ?? {}), ...Object.values(synthesis?.bands ?? {}), 0,
  ) / 25) * 25);
  return <section className="panel spectrum" aria-labelledby="spectrum-title">
    <div className="panel-heading">
      <h2 id="spectrum-title"><ChartNoAxesColumnIncreasing /> Spectrum</h2>
      <span className="quiet">Relative band energy</span>
    </div>
    <div className="spectrum-body">
      <div className="spectrum-axis mono" aria-hidden="true"><span>{peak}%</span><span>{peak / 2}%</span><span>0%</span></div>
      <div className="bands">
        {bands.map(([id, label, hz]) => {
          const ref = reference?.bands[id];
          const synth = synthesis?.bands[id];
          const title = `${label} (${hz}) · Reference ${ref?.toFixed(1) ?? '—'}% · Synthesis ${synth?.toFixed(1) ?? '—'}%`;
          return <div key={id} className="band" title={title} aria-label={title}>
            <div className="band-bars" aria-hidden="true">
              <div className="bar ref-bar" style={{ height: `${(ref ?? 0) / peak * 100}%` }} />
              <div className="bar synth-bar" style={{ height: `${(synth ?? 0) / peak * 100}%` }} />
            </div>
            <span>{label}</span>
            <small>{hz}</small>
          </div>;
        })}
      </div>
    </div>
  </section>;
}

const metricLabels: Record<string, string> = {
  envelope: 'Amplitude envelope', spectrum: 'Band energy', centroid: 'Spectral centroid', crestTransient: 'Crest & transients',
};
const deltaLabels = [
  ['attackMs', 'Attack', 'ms'], ['decayMs', 'Decay', 'ms'], ['activeDurationMs', 'Active duration', 'ms'],
  ['centroidHz', 'Spectral centroid', 'Hz'], ['crestDb', 'Crest factor', 'dB'], ['rmsDbfs', 'RMS level', 'dBFS'],
] as const;

export function Diagnostics({ comparison }: { comparison: Comparison | null }) {
  return <section className="panel diagnostics" aria-labelledby="diagnostics-title">
    <div className="panel-heading"><h2 id="diagnostics-title"><Activity /> Match diagnostics</h2></div>
    {comparison ? <>
      <div className="score-summary">
        <div className="score mono">{comparison.score}<span> / 100</span></div>
        <div className="score-track" role="meter" aria-label="Match score" aria-valuenow={comparison.score} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${comparison.score}%` }} />
        </div>
      </div>
      <div className="metrics">
        {Object.entries(comparison.components).map(([key, value]) => <div className="metric" key={key}>
          <span>{metricLabels[key]}</span><b className="mono">{Math.round(value * 100)}%</b>
        </div>)}
      </div>
      <details className="deltas">
        <summary>Metric deltas</summary>
        <dl>
          {deltaLabels.map(([key, label, unit]) => <div key={key}><dt>{label}</dt><dd>{signed(comparison.deltas[key])} {unit}</dd></div>)}
          {bands.map(([id, label]) => <div key={id}><dt>{label}</dt><dd>{signed(comparison.deltas.bands[id])} pp</dd></div>)}
        </dl>
      </details>
      <div className="diagnostic-notes">{comparison.diagnostics.length
        ? <ul>{comparison.diagnostics.map(note => <li key={note}>{note}</li>)}</ul>
        : <p>No adjustments flagged by the comparison.</p>}
      </div>
    </> : <div className="diagnostic-empty"><p>Run a comparison to see the match score, metric deltas, and DSP feedback.</p></div>}
  </section>;
}

function signed(value: number) {
  return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(1)}`;
}
