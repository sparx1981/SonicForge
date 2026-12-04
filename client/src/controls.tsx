import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, PointerEvent, ReactNode } from 'react';
import { Circle, Download, FileAudio, Link2, SlidersHorizontal, Square, X } from 'lucide-react';
import type { ParamDef, SoundMode } from '../../server/types.js';
import { createPreset, exportPatch, ingest, request } from './api.js';
import type { Preset, StudioPatch, Target } from './api.js';

type Values = Record<string, number>;
const displayValue = (param: ParamDef, value: number) => `${Number(value.toFixed(2))}${param.unit ? ` ${param.unit}` : ''}`;
const stepFor = (param: ParamDef) => param.step ?? ((param.max - param.min) >= 100 ? 1 : (param.max - param.min) / 100);
function align(param: ParamDef, fraction: number) {
  const step = stepFor(param);
  const value = param.min + Math.round(fraction * (param.max - param.min) / step) * step;
  return Math.min(param.max, Math.max(param.min, Number(value.toFixed(6))));
}

function Range({ param, value, onValue }: { param: ParamDef; value: number; onValue: (value: number) => void }) {
  const id = useId();
  return <div className="parameter">
    <div className="parameter-label"><label htmlFor={id}>{param.label}</label><output className="mono">{displayValue(param, value)}</output></div>
    <input id={id} type="range" min={param.min} max={param.max} step={stepFor(param)} value={value}
      onChange={event => onValue(event.currentTarget.valueAsNumber)} />
  </div>;
}

function XYPad({ x, y, values, onChange }: {
  x: ParamDef; y: ParamDef; values: Values; onChange: (value: Values) => void;
}) {
  const xValue = values[x.id] ?? x.default;
  const yValue = values[y.id] ?? y.default;
  function move(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    onChange({ [x.id]: align(x, (event.clientX - rect.left) / rect.width), [y.id]: align(y, 1 - (event.clientY - rect.top) / rect.height) });
  }
  return <div className="xy-control">
    <div className="xy-pad" aria-hidden="true" onPointerDown={event => {
      event.currentTarget.setPointerCapture(event.pointerId);
      move(event);
    }} onPointerMove={event => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
    }}>
      <div className="xy-vertical" style={{ left: `${100 * (xValue - x.min) / (x.max - x.min)}%` }} />
      <div className="xy-horizontal" style={{ bottom: `${100 * (yValue - y.min) / (y.max - y.min)}%` }} />
      <span className="xy-dot" style={{
        left: `${100 * (xValue - x.min) / (x.max - x.min)}%`,
        bottom: `${100 * (yValue - y.min) / (y.max - y.min)}%`,
      }} />
    </div>
    <div className="xy-ranges">
      <Range param={x} value={xValue} onValue={value => onChange({ [x.id]: value })} />
      <Range param={y} value={yValue} onValue={value => onChange({ [y.id]: value })} />
    </div>
  </div>;
}

export function ControlDeck({ metadata, values, onChange, record, recording, points, playSweep }: {
  metadata: StudioPatch['metadata'] | undefined;
  values: Values;
  onChange: (values: Values) => void;
  record: () => void;
  recording: boolean;
  points: number;
  playSweep?: () => void;
}) {
  const params = metadata?.params ?? [];
  const x = params.find(param => param.control === 'xy-x');
  const y = params.find(param => param.control === 'xy-y');
  const hasXY = x && y && x.min < x.max && y.min < y.max;
  return <section className="panel controls" aria-labelledby="controls-title">
    <div className="panel-heading">
      <h2 id="controls-title"><SlidersHorizontal /> Patch controls</h2>
    </div>
    {params.length ? <div className="controls-body">
      {hasXY && <XYPad x={x} y={y} values={values} onChange={onChange} />}
      {params.filter(param => !hasXY || (param !== x && param !== y)).map(param => {
        const value = values[param.id] ?? param.default;
        return param.control === 'toggle'
          ? <label className="toggle" key={param.id}>{param.label}
            <input type="checkbox" role="switch" checked={value === param.max}
              onChange={event => onChange({ [param.id]: event.currentTarget.checked ? param.max : param.min })} />
          </label>
          : <Range key={param.id} param={param} value={value} onValue={value => onChange({ [param.id]: value })} />;
      })}
      {metadata?.mode === 'parametric' && <div className="sweep-row">
        <button className={`button ${recording ? 'recording' : ''}`} onClick={record}>
          {recording ? <Square /> : <Circle />}{recording ? 'Finish sweep' : 'Record sweep'}
        </button>
        {playSweep && <button className="button" onClick={playSweep}>Play render</button>}
        {points > 0 && <span className="quiet mono">{points} points</span>}
      </div>}
    </div> : <p className="controls-empty">Controls appear when a patch declares parameters.</p>}
  </section>;
}

function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return <dialog className="dialog" ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-head"><h2 id={id}>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X /></button></div>
    {children}
  </dialog>;
}

export function ImportDialog({ existing, onClose, onSaved }: {
  existing?: { id: string; mode: SoundMode };
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [id, setId] = useState(existing?.id ?? '');
  const [mode, setMode] = useState<SoundMode>(existing?.mode ?? 'one-shot');
  const [kind, setKind] = useState<'preset' | 'file' | 'url'>(existing ? 'file' : 'preset');
  const [presets, setPresets] = useState<Preset[]>([]);
  const [preset, setPreset] = useState('');
  useEffect(() => {
    if (existing) return;
    const controller = new AbortController();
    void request<Preset[]>('/api/presets', { signal: controller.signal }).then(items => {
      setPresets(items);
      setPreset(items[0]?.id ?? '');
    }).catch(cause => { if (!controller.signal.aborted) setError(String(cause)); });
    return () => controller.abort();
  }, [existing]);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    const source = kind === 'preset' ? preset : kind === 'file' ? file : url.trim();
    if (!source) return;
    setBusy(true);
    setError('');
    try {
      if (kind === 'preset') await createPreset(id.trim(), preset);
      else await ingest(id.trim(), mode, source);
      onSaved(id.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title={existing ? 'Replace reference' : 'New sound'} onClose={onClose}>
    <form onSubmit={submit} className="dialog-form">
      {!existing && <>
        <label>Patch ID<input value={id} pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80}
          onChange={event => setId(event.target.value)} placeholder="e.g. door-latch" required /></label>
        {kind !== 'preset' && <label>Mode<select value={mode} onChange={event => setMode(event.target.value as SoundMode)}>
          <option value="one-shot">One-shot</option><option value="parametric">Parametric</option>
        </select></label>}
      </>}
      <div className="segment" aria-label="Sound source">
        {!existing && <button type="button" aria-pressed={kind === 'preset'} onClick={() => setKind('preset')}><SlidersHorizontal /> Preset</button>}
        <button type="button" aria-pressed={kind === 'file'} onClick={() => setKind('file')}><FileAudio /> Audio file</button>
        <button type="button" aria-pressed={kind === 'url'} onClick={() => setKind('url')}><Link2 /> URL</button>
      </div>
      {kind === 'preset' ? <label>Sound preset<select value={preset} onChange={event => setPreset(event.target.value)}>
        {presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label> : kind === 'file' ? <label>Reference audio<input type="file" accept=".wav,.mp3,.ogg,audio/wav,audio/mpeg,audio/ogg"
        onChange={event => setFile(event.target.files?.[0] ?? null)} /></label>
        : <label>Public audio URL<input type="url" value={url} placeholder="https://example.com/sound.wav"
          onChange={event => setUrl(event.target.value)} required /></label>}
      {kind !== 'preset' && <p className="quiet">WAV, MP3, or Ogg. Up to 30 seconds and 32 MiB.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={busy || !(kind === 'preset' ? preset : kind === 'file' ? file : url.trim())}>
          {busy ? 'Working…' : kind === 'preset' ? 'Create sound' : 'Analyze reference'}
        </button>
      </div>
    </form>
  </Dialog>;
}

export function ExportDialog({ id, mode, onClose }: { id: string; mode: SoundMode; onClose: () => void }) {
  const [target, setTarget] = useState<Target>('web');
  const [variations, setVariations] = useState(1);
  const [downloads, setDownloads] = useState<{ name: string; url: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setDownloads([]);
    setError('');
    try {
      setDownloads((await exportPatch(id, target, target === 'android-oneshot' ? variations : undefined)).downloads);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title="Export patch" onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <label>Target<select value={target} onChange={event => { setTarget(event.target.value as Target); setDownloads([]); }}>
        <option value="web">Web · JavaScript & TypeScript</option>
        {mode === 'one-shot'
          ? <option value="android-oneshot">Android · WAV & Ogg one-shots</option>
          : <option value="android-parametric">Android · Loop stems & manifest</option>}
      </select></label>
      {target === 'android-oneshot' && <label>Variations<input min={1} max={16} type="number" required
        value={variations} onChange={event => setVariations(Number(event.target.value))} /></label>}
      {error && <p role="alert" className="error">{error}</p>}
      {downloads.length > 0 && <ul className="download-list" aria-label="Export files">
        {downloads.map(file => <li key={file.url}><a className={file.name.endsWith('.zip') ? 'button primary bundle-download' : undefined} href={file.url} download><Download /> {file.name.endsWith('.zip') ? 'Download bundle (.zip)' : file.name}</a></li>)}
      </ul>}
      <div className="dialog-actions"><button className="button primary" disabled={busy}>{busy ? 'Rendering…' : 'Prepare export'}</button></div>
    </form>
  </Dialog>;
}
