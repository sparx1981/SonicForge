import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, Archive, AudioLines, Download, FolderOpen, Gauge, Plus, Radio, Repeat2, RotateCw,
  Shuffle, Sparkles, Square, Upload, Volume2, Zap,
} from 'lucide-react';
import type { AutomationPoint, Patch } from '../../server/types.js';
import { analyze } from '../../server/analysis.js';
import { autoMatch, browserMode, comparePatch, listPatches, saveSettings, studioPatch } from './api.js';
import type { LibraryPatch, StudioPatch } from './api.js';
import { loadModule, readAudio, renderPreview, useAudition } from './audio.js';
import type { Source } from './audio.js';
import { ControlDeck, ExportDialog, ImportDialog, ProjectDialog } from './controls.js';
import { Diagnostics, Spectrum, Waveform } from './plots.js';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/manrope';
import './studio.css';

const sourceName = { reference: 'Reference', synth: 'Synth' };
const defaults = (patch: Patch) => Object.fromEntries(patch.metadata.params.map(param => [param.id, param.default]));
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

function Library({ patches, selected, select, onCreate, onImport, online }: {
  patches: LibraryPatch[];
  selected: string;
  select: (id: string) => void;
  onCreate: () => void;
  onImport: () => void;
  online: boolean;
}) {
  return <aside className="library">
    <div className="library-top"><h2><FolderOpen /> Patch library</h2><span className="mono quiet">{patches.length}</span></div>
    <button className="button new-sound" onClick={onCreate}><Plus /> New sound</button>
    <button className="button project-import" onClick={onImport}><Archive /> Import project</button>
    <nav className="patch-list" aria-label="Sound patches">
      {patches.map(patch => <button className="patch-item" key={patch.id} aria-current={selected === patch.id ? 'true' : undefined}
        onClick={() => select(patch.id)}>
        <span className="patch-icon">{patch.mode === 'one-shot' ? <Zap /> : <Gauge />}</span>
        <span className="patch-label"><strong>{patch.name}</strong><small>{patch.mode === 'one-shot' ? 'One-shot' : 'Parametric'}</small></span>
        {patch.score !== null && <span className="patch-score mono" aria-label={`Match score ${patch.score}`}>{patch.score}</span>}
      </button>)}
    </nav>
    <div className="library-footer"><span className={online ? 'connected-dot' : 'offline-dot'} />{browserMode ? 'Saved on this device' : online ? 'Watching patch files' : 'Connecting to patch watcher'}</div>
  </aside>;
}

type Update = { id: string; file: string };
function Studio() {
  const [patches, setPatches] = useState<LibraryPatch[]>([]);
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get('patch') ?? '');
  const [online, setOnline] = useState(false);
  const [update, setUpdate] = useState<{ id: string; file: string; revision: number }>();
  const [dialog, setDialog] = useState<'new' | 'replace' | 'export' | 'preset' | 'project' | 'import'>();
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const sequence = useRef(0);
  const next = useRef(0);
  const activeId = useRef(selected);
  useEffect(() => { activeId.current = selected; }, [selected]);

  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const library = await listPatches();
      if (version !== sequence.current) return;
      setPatches(library);
      setSelected(id => library.some(patch => patch.id === id)
        ? id : library.find(patch => patch.id === 'kick-ball')?.id ?? library[0]?.id ?? '');
      setError('');
    } catch (cause) {
      if (version === sequence.current) setError(message(cause));
    } finally {
      if (version === sequence.current) setLoaded(true);
    }
  }, []);

  const select = useCallback((id: string) => {
    setSelected(id);
    const url = new URL(location.href);
    url.searchParams.set('patch', id);
    history.replaceState(null, '', url);
  }, []);

  useEffect(() => {
    void refresh();
    if (browserMode) return;
    const listener = new EventSource('/api/events');
    let timeout: ReturnType<typeof setTimeout>;
    let changes = new Map<string, Update>();
    listener.onopen = () => {
      setOnline(true);
      if (activeId.current) setUpdate({ id: activeId.current, file: 'patch.ts', revision: ++next.current });
      void refresh();
    };
    listener.onerror = () => setOnline(false);
    listener.onmessage = event => {
      const change: Update = JSON.parse(event.data);
      const previous = changes.get(change.id);
      if (!previous?.file.endsWith('.ts') || change.file.endsWith('.ts')) changes.set(change.id, change);
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        // Refresh the active project if several files arrive in the same edit window.
        const active = changes.get(activeId.current);
        if (active) setUpdate({ ...active, revision: ++next.current });
        changes = new Map();
        void refresh();
      }, 100);
    };
    return () => { listener.close(); clearTimeout(timeout); };
  }, [refresh]);

  const current = patches.find(patch => patch.id === selected);

  const [workspaceKey, setWorkspaceKey] = useState(0);
  function imported(id: string, replaced = false) {
    setDialog(undefined);
    // Reload the library before selecting a newly created patch.
    void refresh().then(() => {
      select(id);
      if (replaced) setWorkspaceKey(key => key + 1);
      setUpdate({ id, file: 'reference.wav', revision: ++next.current });
    });
  }

  return <>
    <header className="brandbar">
      <a className="brand" href="/" aria-label="SonicForge Studio home"><span className="brand-mark"><AudioLines /></span><strong>SonicForge</strong></a>
      <span className="brand-slash" aria-hidden="true">/</span><span className="brand-location">Studio</span>
      <div className="brand-status"><Radio /> {browserMode ? 'Browser workspace' : 'Local workspace'}</div>
    </header>
    <div className="shell">
      <Library patches={patches} selected={selected} select={select} onCreate={() => setDialog('new')} onImport={() => setDialog('import')} online={online} />
      <main id="studio" className="workspace">
        {error && <div role="alert" className="error workspace-error">{error} <button className="button" onClick={() => void refresh()}>Retry</button></div>}
        {current ? <Workspace key={`${current.id}:${workspaceKey}`} current={current} update={update?.id === current.id ? update : undefined}
          onReplace={() => setDialog('replace')} onExport={() => setDialog('export')}
          onPreset={() => setDialog('preset')} onMatched={imported} onProject={() => setDialog('project')} onCompare={() => void refresh()} />
          : <div className="empty-workspace"><AudioLines /><h1>{loaded ? 'Patch workspace' : 'Loading studio…'}</h1>
            {loaded && browserMode && <p>Start from a preset or import a project ZIP. Your work stays in this browser.</p>}
            {loaded && !error && <button className="button primary" onClick={() => setDialog('new')}><Plus /> New sound</button>}</div>}
      </main>
    </div>
    {(dialog === 'new' || ((dialog === 'replace' || dialog === 'preset') && current)) &&
      <ImportDialog existing={dialog === 'new' ? undefined : current} presetOnly={dialog === 'preset'} onClose={() => setDialog(undefined)} onSaved={id => imported(id, dialog === 'preset')} />}
    {(dialog === 'import' || (dialog === 'project' && current)) &&
      <ProjectDialog project={dialog === 'project' ? current : undefined} onClose={() => setDialog(undefined)} onImported={imported} />}
    {dialog === 'export' && current && <ExportDialog id={current.id} mode={current.mode} onClose={() => setDialog(undefined)} />}
  </>;
}

function Workspace({ current, update, onReplace, onExport, onPreset, onMatched, onProject, onCompare }: {
  current: LibraryPatch;
  update?: Update & { revision: number };
  onReplace: () => void;
  onExport: () => void;
  onPreset: () => void;
  onMatched: (id: string) => void;
  onProject: () => void;
  onCompare: () => void;
}) {
  const { id } = current;
  const [studio, setStudio] = useState<StudioPatch>();
  const [patch, setPatch] = useState<Patch | null>(null);
  const [reference, setReference] = useState<AudioBuffer | null>(null);
  const [preview, setPreview] = useState<AudioBuffer | null>(null);
  const [rendered, setRendered] = useState<AudioBuffer | null>(null);
  const [previewAnalysis, setPreviewAnalysis] = useState<ReturnType<typeof analyze> | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const editVersion = useRef(0);
  const [values, setValues] = useState<Record<string, number>>({});
  const [active, setActive] = useState<Source>('synth');
  const [loop, setLoop] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [sweep, setSweep] = useState<AutomationPoint[]>();
  const recordingRef = useRef<{ start: number; points: AutomationPoint[]; timer: ReturnType<typeof setTimeout> }>(null);
  const compareBusy = useRef(false);
  const audition = useAudition();
  const { stop, play, source, setParam } = audition;
  const loadVersion = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  const reload = useCallback(async (file?: string) => {
    const version = ++loadVersion.current;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    try {
      const status = await studioPatch(id, controller.signal);
      if (version !== loadVersion.current || controller.signal.aborted) return;
      setStudio(status);
      setError(status.patchError ?? '');

      if (status.reference && (!referenceRef.current || !file || ['reference.wav', 'demo.wav', 'analysis.json'].includes(file))) {
        void readAudio(id, 'reference', controller.signal).then(buffer => {
          if (!controller.signal.aborted) {
            referenceRef.current = buffer;
            setReference(buffer);
          }
        }).catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
      } else if (!status.reference) {
        referenceRef.current = null;
        setReference(null);
      }

      if (status.comparison) {
        void readAudio(id, 'preview', controller.signal).then(buffer => {
          if (!controller.signal.aborted) setRendered(buffer);
        }).catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
      } else {
        setRendered(null);
      }

      if (!status.hasPatch || status.patchError) {
        loadedModule.current = false;
        stop();
        setPatch(null);
        setPreview(null);
        setPreviewAnalysis(null);
      } else if (!loadedModule.current || !file || file.endsWith('.ts')) {
        const module = await loadModule(id, performance.timeOrigin + performance.now());
        if (controller.signal.aborted) return;
        loadedModule.current = true;
        stop();
        setPatch(module);
        setValues(previous => Object.fromEntries(module.metadata.params.map(param => [
          param.id, Math.min(param.max, Math.max(param.min, previous[param.id] ?? status.settings[param.id] ?? param.default)),
        ])));
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(message(cause));
    }
  }, [id, stop]);

  const referenceRef = useRef<AudioBuffer | null>(null);
  const loadedModule = useRef(false);
  const revision = update?.revision;
  const changedFile = update?.file;
  useEffect(() => {
    void reload(changedFile);
    return () => loadAbort.current?.abort();
  }, [reload, revision, changedFile]);

  useEffect(() => {
    if (!patch) return;
    let stale = false;
    const debounce = setTimeout(() => {
      void renderPreview(patch, values).then(buffer => {
        if (stale) return;
        setPreview(buffer);
        setPreviewAnalysis(analyze({
          sampleRate: buffer.sampleRate,
          channels: Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel)),
        }));
      }).catch(cause => { if (!stale) setError(message(cause)); });
    }, 155);
    return () => { stale = true; clearTimeout(debounce); };
  }, [patch, values]);

  const [matching, setMatching] = useState(false);
  const [matchProgress, setMatchProgress] = useState<{ completed: number; total: number }>();
  const matchRequest = useRef<AbortController | null>(null);
  useEffect(() => () => matchRequest.current?.abort(), []);
  async function runMatch() {
    if (matchRequest.current) return;
    const controller = new AbortController();
    matchRequest.current = controller;
    setMatching(true);
    setMatchProgress(undefined);
    setError('');
    try {
      const { id: matchedId } = await autoMatch(id, (completed, total) => {
        if (!controller.signal.aborted) setMatchProgress({ completed, total });
      }, controller.signal);
      if (!controller.signal.aborted) onMatched(matchedId);
    } catch (cause) {
      if (!controller.signal.aborted) setError(message(cause));
    } finally {
      matchRequest.current = null;
      setMatching(false);
    }
  }

  const runComparison = useCallback(async (automation?: AutomationPoint[]) => {
    if (compareBusy.current) return;
    compareBusy.current = true;
    setBusy(true);
    setError('');
    try {
      await comparePatch(id, automation, values);
      await reload('comparison.json');
      onCompare();
    } catch (cause) {
      setError(message(cause));
    } finally {
      compareBusy.current = false;
      setBusy(false);
    }
  }, [id, onCompare, reload, values]);

  async function persist() {
    if (!patch) return false;
    const version = editVersion.current;
    setSaving(true);
    try {
      await saveSettings(id, values);
      if (version === editVersion.current) setDirty(false);
      if (browserMode) { await reload('settings.json'); onCompare(); }
      return true;
    } catch (cause) {
      setError(message(cause));
      return false;
    } finally {
      setSaving(false);
    }
  }

  function change(next: Record<string, number>) {
    editVersion.current++;
    setDirty(true);
    setValues(previous => ({ ...previous, ...next }));
    for (const [param, value] of Object.entries(next)) {
      setParam(param, value);
      const currentRecording = recordingRef.current;
      if (currentRecording && currentRecording.points.length < 500) {
        const previous = currentRecording.points.findLast(point => point.id === param);
        const time = (performance.now() - currentRecording.start) / 1000;
        if (time < (patch?.metadata.durationSec ?? 0) && (!previous || time - previous.time >= 0.02)) {
          currentRecording.points.push({ time, id: param, value });
        }
      }
    }
  }

  const launch = useCallback((next: Source, at = 0, useRender = false, game?: 'rapid' | 'sweep') => {
    setActive(next);
    return play(next, reference, patch, values, loop, useRender ? rendered : null, at, game)
      .catch(cause => setError(message(cause)));
  }, [loop, patch, play, reference, rendered, values]);

  const finishSweep = useCallback(() => {
    const capture = recordingRef.current;
    if (!capture) return;
    capture.points.sort((a, b) => a.time - b.time);
    clearTimeout(capture.timer);
    recordingRef.current = null;
    setRecording(false);
    setSweep(capture.points);
    stop();
    if (reference) void runComparison(capture.points);
  }, [reference, runComparison, stop]);

  function record() {
    if (!patch || busy) return;
    if (recordingRef.current) {
      finishSweep();
      return;
    }
    const points = patch.metadata.params.map(param => ({ time: 0, id: param.id, value: values[param.id] ?? param.default }));
    setSweep(undefined);
    setRecording(true);
    const timer = setTimeout(finishSweep, patch.metadata.durationSec * 1000);
    recordingRef.current = { start: performance.now(), points, timer };
    void launch('synth');
  }

  useEffect(() => () => {
    if (recordingRef.current) clearTimeout(recordingRef.current.timer);
  }, []);

  const playbackRef = audition.playing;
  const audioContext = audition.context;
  const toggle = useCallback(() => {
    const next = active === 'reference' ? 'synth' : 'reference';
    const playback = playbackRef.current;
    const elapsed = playback && audioContext.current
      ? Math.max(0, audioContext.current.currentTime - playback.started)
      : 0;
    const position = playback?.loop ? elapsed % playback.duration : elapsed;
    void launch(next, position, next === 'synth' && Boolean(rendered));
  }, [active, audioContext, launch, playbackRef, rendered]);

  const changeLoop = () => {
    setLoop(!loop);
    if (source) stop();
  };

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (recording || document.querySelector('dialog[open]') || !(event.target instanceof HTMLElement) ||
        event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (event.code === 'Space' && patch && !event.target.closest('button, a, summary')) {
        event.preventDefault();
        if (source === 'synth') stop();
        else void launch('synth');
      } else if (event.key.toLowerCase() === 'r' && reference) {
        event.preventDefault();
        if (source === 'reference') stop();
        else void launch('reference');
      } else if ((event.key.toLowerCase() === 'a' || (event.key === 'Tab' && !event.shiftKey && event.target === document.body)) && reference && patch) {
        if (event.key !== 'Tab') event.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [launch, patch, recording, reference, source, stop, toggle]);

  const comparison = studio?.comparison ?? null;
  const canCompare = !!reference && !!patch && !recording;
  return <>
    <div className="workspace-header">
      <div>
        <div className="patch-path"><FolderOpen /> <span>Patch library</span><span>/</span><span className="mono">{id}</span></div>
        <div className="patch-title"><h1>{studio?.metadata.name ?? current.name}</h1>
          <span className="mode">{(studio?.metadata.mode ?? current.mode) === 'one-shot' ? 'One-shot' : 'Parametric'}</span></div>
      </div>
      <div className="workspace-actions">
        <button className="button" onClick={onReplace}><Upload /> {current.hasReference ? 'Replace reference' : 'Add reference'}</button>
        <button className="button" disabled={saving || (!current.hasReference && !patch)} onClick={() => {
          if (patch) void persist().then(saved => { if (saved) onProject(); });
          else onProject();
        }}><Archive /> Project ZIP</button>
        <button className="button" disabled={!patch || saving} onClick={() => { void persist().then(saved => { if (saved) onExport(); }); }}><Download /> Export</button>
        {current.hasReference && <button className={`button ${patch ? '' : 'primary'}`} disabled={matching || busy || recording}
          onClick={() => void runMatch()}><Sparkles /> {matching ? 'Matching…' : 'Match sound'}</button>}
        <button className="button primary" disabled={!canCompare || busy || matching} onClick={() => void runComparison(sweep)}>
          <RotateCw className={busy ? 'spin' : undefined} /> {busy ? 'Comparing…' : 'Compare'}
        </button>
      </div>
    </div>
    {matching && <div className="notice">
      <span role="status">{matchProgress ? `Compared ${matchProgress.completed} of ${matchProgress.total} candidates.` : 'Rendering and comparing candidates…'}</span>
      {browserMode && <button className="button" onClick={() => matchRequest.current?.abort()}>Cancel match</button>}
    </div>}
    {error && <p className="error workspace-error" role="alert">{error}</p>}
    {studio && !studio.hasPatch && <div className="notice">
      Reference ready. Choose Match sound to generate a layered patch.
      {browserMode && <> <button className="button" onClick={onPreset}>Choose starting preset</button></>}
    </div>}
    <div className="workspace-grid">
      <div className="main-column">
        <Waveform reference={reference} synthesis={comparison && rendered ? rendered : preview} audition={audition}
          onSeek={seconds => {
            if (!recording && active === 'reference' && reference) void launch('reference', seconds);
            if (!recording && active === 'synth' && rendered) void launch('synth', seconds, true);
          }} />
        <section className="transport panel" aria-label="Audition transport">
          <div className="transport-actions">
            {(['reference', 'synth'] as const).map(kind => <button className={`button audition ${kind}`} key={kind}
              title={`Play ${sourceName[kind]}`} disabled={recording || !(kind === 'reference' ? reference : patch)} aria-pressed={source === kind}
              onClick={() => source === kind ? stop() : void launch(kind)}>
              {source === kind ? <Square /> : <Volume2 />}<span>{source === kind ? 'Stop' : 'Play'} {sourceName[kind]}</span>
              <kbd>{kind === 'reference' ? 'R' : 'Space'}</kbd>
            </button>)}
            <button className="button" disabled={recording || !reference || !patch} onClick={toggle} title="Switch between reference and synth (A)">
              <Shuffle /> A/B <kbd>A</kbd>
            </button>
            <button className="button loop" aria-pressed={loop} disabled={recording} onClick={changeLoop} title="Toggle loop playback">
              <Repeat2 /> Loop
            </button>
          </div>
          {studio?.demo && <span className="sample-tag"><Activity /> Demo reference</span>}
        </section>
        {patch && <section className="panel game-audition" aria-label="Game audition">
          <div><strong>Game audition</strong><p className="quiet">{patch.metadata.mode === 'one-shot' ? 'Hear a burst of six varied triggers.' : 'Hear the main parameter rise and fall.'}</p></div>
          <button className="button" disabled={recording} onClick={() => void launch('synth', 0, false, patch.metadata.mode === 'one-shot' ? 'rapid' : 'sweep')}>
            {patch.metadata.mode === 'one-shot' ? 'Rapid fire' : 'Sweep'}
          </button>
        </section>}
        <Spectrum reference={studio?.reference ?? null} synthesis={comparison?.synthesis ?? previewAnalysis} />
      </div>
      <div className="side-column">
        <Diagnostics comparison={comparison} />
        <ControlDeck metadata={patch?.metadata} values={values} onChange={change}
          record={record} recording={recording} points={sweep?.length ?? 0}
          playSweep={comparison?.automationCount && rendered ? () => void launch('synth', 0, true) : undefined} />
        {patch && (patch.metadata.params.length > 0) && <div className="settings-actions">
          <button className="button" disabled={saving} onClick={() => change(defaults(patch))}>Reset to preset</button>
          <button className="button primary" disabled={!dirty || saving} onClick={() => void persist()}>
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>}
      </div>
    </div>
  </>;
}

createRoot(document.getElementById('root')!).render(<Studio />);
