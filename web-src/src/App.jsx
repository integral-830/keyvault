import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import Lenis from 'lenis';
import anime from 'animejs';
import { createScene } from './scene/index.js';
import { Cursor, Magnetic, Preloader, Scramble, reducedMotion, useReveal } from './ui.jsx';
import { fileSize, runOperation, suggestedName } from './vault.js';

const MODES = {
  encrypt: {
    title: 'Seal a file.', action: 'Seal file', busy: 'Sealing',
    desc: 'Wrap any file in a passphrase-protected .enc vault. Argon2id derives the key; AES-256-GCM seals it in 64 KiB records.',
    steps: ['Drop any file', 'Choose a strong passphrase', 'Download the sealed .enc'],
  },
  decrypt: {
    title: 'Open a vault.', action: 'Open vault', busy: 'Opening',
    desc: 'Recover the original from a keyvault .enc file. Every record is authenticated before a single byte is released.',
    steps: ['Drop a .enc vault', 'Enter its passphrase', 'Download the original'],
  },
};
const STATIONS = ['Vault', 'Seal', 'Stream', 'Key'];

function logReducer(state, action) {
  switch (action.type) {
    case 'reset': return { entries: [], chunks: 0, bytes: 0, status: 'Idle' };
    case 'status': return { ...state, status: action.status };
    case 'entry': {
      const entries = [...state.entries, { id: state.entries.length, ...action.entry }];
      // Drop the oldest chunk rows so a huge file can't grow the log unbounded.
      while (entries.length > 60) {
        const i = entries.findIndex((e) => e.kind === 'chunk');
        if (i === -1) break;
        entries.splice(i, 1);
      }
      return { ...state, entries, chunks: action.entry.chunks ?? state.chunks, bytes: action.entry.bytes ?? state.bytes };
    }
    default: return state;
  }
}

export default function App() {
  const [mode, setMode] = useState('encrypt');
  const [file, setFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [ready, setReady] = useState(false);
  const [station, setStation] = useState(0);
  const [log, dispatch] = useReducer(logReducer, { entries: [], chunks: 0, bytes: 0, status: 'Idle' });

  const canvasRef = useRef(null);
  const sceneRef = useRef(null);
  const lenisRef = useRef(null);
  const passRef = useRef(null);
  const confirmRef = useRef(null);
  const controllerRef = useRef(null);
  const resultUrlRef = useRef(null);

  useEffect(() => {
    const scene = createScene(canvasRef.current, { onStation: setStation });
    sceneRef.current = scene;
    return () => { scene.dispose(); sceneRef.current = null; };
  }, []);

  useEffect(() => { sceneRef.current?.setMode(mode); }, [mode]);

  useEffect(() => {
    if (reducedMotion()) return;
    const lenis = new Lenis({ lerp: 0.075, wheelMultiplier: 0.85, smoothWheel: true });
    lenisRef.current = lenis;
    let raf;
    const loop = (t) => { lenis.raf(t); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); lenis.destroy(); lenisRef.current = null; };
  }, []);

  const onLoaded = useCallback(() => {
    setReady(true);
    sceneRef.current?.startIntro();
  }, []);

  const goTo = useCallback((index) => {
    const el = document.querySelectorAll('[data-station]')[index];
    if (!el) return;
    if (lenisRef.current) lenisRef.current.scrollTo(el, { duration: 1.8 });
    else el.scrollIntoView();
  }, []);

  const resetOutput = useCallback(() => {
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    resultUrlRef.current = null;
    setResult(null);
    setError('');
  }, []);

  const selectFile = useCallback((f) => {
    setFile(f);
    resetOutput();
    dispatch({ type: 'reset' });
    if (f) sceneRef.current?.flash('key');
  }, [resetOutput]);

  const changeMode = useCallback((m) => {
    setMode(m);
    resetOutput();
    dispatch({ type: 'reset' });
    if (passRef.current) passRef.current.value = '';
    if (confirmRef.current) confirmRef.current.value = '';
  }, [resetOutput]);

  const onSubmit = useCallback(async (e) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (!file) { setError('Choose an input file first.'); return; }
    const passphrase = passRef.current.value;
    if (!passphrase) { setError('Enter a passphrase.'); return; }
    if (mode === 'encrypt' && passphrase !== confirmRef.current.value) { setError('The passphrases do not match.'); return; }

    const name = suggestedName(mode, file.name);
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    resetOutput();
    dispatch({ type: 'reset' });
    dispatch({ type: 'status', status: 'Running' });
    dispatch({ type: 'entry', entry: { kind: 'stage', title: 'Receiving file', detail: `Sending ${fileSize(file.size)} to the local vault.` } });

    try {
      const blob = await runOperation({
        mode, file, passphrase, signal: controller.signal,
        onEvent: (ev) => {
          if (ev.kind === 'ready') {
            dispatch({ type: 'status', status: 'Transferring' });
            dispatch({ type: 'entry', entry: { kind: 'final', title: 'Output finalized', detail: 'Receiving the completed file.' } });
            return;
          }
          if (ev.kind === 'chunk' || ev.kind === 'final') sceneRef.current?.pulse();
          dispatch({ type: 'entry', entry: ev });
        },
      });
      if (controller.signal.aborted) return;
      dispatch({ type: 'status', status: 'Complete' });
      dispatch({ type: 'entry', entry: { kind: 'final', title: 'Ready to download', detail: `${fileSize(blob.size)} received.` } });
      const url = URL.createObjectURL(blob);
      resultUrlRef.current = url;
      setResult({ url, name, size: blob.size });
      sceneRef.current?.flash('ok');
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err?.message || 'Could not complete the transfer. Check that keyvault is running.';
      dispatch({ type: 'status', status: 'Failed' });
      dispatch({ type: 'entry', entry: { kind: 'failure', title: 'Operation stopped', detail: message } });
      setError(message);
      sceneRef.current?.flash('fail');
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
        passRef.current.value = '';
        if (confirmRef.current) confirmRef.current.value = '';
        setReveal(false);
      }
    }
  }, [busy, file, mode, resetOutput]);

  useEffect(() => () => {
    controllerRef.current?.abort();
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
  }, []);

  return (
    <>
      <canvas className="webgl" ref={canvasRef} aria-hidden="true" />
      <Preloader onDone={onLoaded} />
      <Cursor />
      <Hud station={station} goTo={goTo} ready={ready} />

      <main>
        <Hero ready={ready} goTo={goTo} />
        <Seal
          mode={mode} changeMode={changeMode} file={file} selectFile={selectFile}
          dragging={dragging} setDragging={setDragging} reveal={reveal} setReveal={setReveal}
          busy={busy} error={error} result={result} chunks={log.chunks}
          passRef={passRef} confirmRef={confirmRef} onSubmit={onSubmit}
        />
        <Stream log={log} mode={mode} total={file?.size ?? 0} />
        <KeySection goTo={goTo} />
      </main>
    </>
  );
}

function Hud({ station, goTo, ready }) {
  return (
    <div className={`hud${ready ? ' on' : ''}`}>
      <button type="button" className="hud-tl brand" onClick={() => goTo(0)} data-cursor="Top">
        <span className="brand-mark" aria-hidden="true" />KEYVAULT<em>v0.1</em>
      </button>
      <nav className="hud-tr" aria-label="Sections">
        {STATIONS.map((s, i) => (
          <button key={s} type="button" className={station === i ? 'on' : ''} onClick={() => goTo(i)} data-cursor="Go">
            <span>{String(i).padStart(2, '0')}</span>{s}
          </button>
        ))}
      </nav>
      <div className="hud-bl">
        <span className="live-dot" aria-hidden="true" />Local session · 127.0.0.1 · nothing leaves this machine
      </div>
      <div className="hud-br" aria-hidden="true">
        <span className="hud-count">{String(station + 1).padStart(2, '0')}</span>
        <span className="hud-track"><span style={{ transform: `scaleX(${(station + 1) / STATIONS.length})` }} /></span>
        <span className="hud-total">{String(STATIONS.length).padStart(2, '0')}</span>
      </div>
    </div>
  );
}

function Hero({ ready, goTo }) {
  return (
    <section className="st st-hero" data-station>
      <div className="hero-copy">
        <p className="eyebrow"><Scramble text="Offline file encryption" play={ready} duration={700} /></p>
        <h1 className="hero-title">
          <Scramble className="line" text="Lock any file." play={ready} delay={150} duration={1100} />
          <Scramble className="line iris" text="Keep the key." play={ready} delay={420} duration={1100} />
        </h1>
      </div>
      <div className="hero-side">
        <p>Argon2id + AES-256-GCM, streamed through the keyhole in 64&nbsp;KiB records. Plaintext flows in. Ciphertext flows out. Your passphrase never leaves this machine.</p>
        <button type="button" className="scroll-cue" onClick={() => goTo(1)} data-cursor="Seal">
          <span className="cue-line" aria-hidden="true" />Scroll to seal
        </button>
      </div>
    </section>
  );
}

function Seal(props) {
  const { mode, changeMode, file, selectFile, dragging, setDragging, reveal, setReveal, busy, error, result, chunks, passRef, confirmRef, onSubmit } = props;
  const panel = useReveal();
  const m = MODES[mode];

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    if (e.dataTransfer.files.length === 1) selectFile(e.dataTransfer.files[0]);
  };

  return (
    <section className="st st-seal" data-station id="seal">
      <form className="panel split" ref={panel} onSubmit={onSubmit}>
        <div className="col col-info">
          <div className="panel-head" data-reveal><span className="idx">01</span><span className="tag">Seal</span></div>
          <div data-reveal><Scramble as="h2" className="panel-title" text={m.title} key={mode} /></div>
          <p className="panel-desc" data-reveal>{m.desc}</p>
          {/* Steps tick off as the user goes: file chosen, then output ready. */}
          <ol className="steps" data-reveal>
            {m.steps.map((s, i) => {
              const done = i === 0 ? !!file : !!result;
              return <li key={s} className={done ? 'done' : ''}><span>{done ? '✓' : String(i + 1).padStart(2, '0')}</span>{s}</li>;
            })}
          </ol>

          <div className="modes" role="radiogroup" aria-label="Operation" data-reveal>
            <span className="modes-pill" style={{ transform: `translateX(${mode === 'decrypt' ? '100%' : '0'})` }} aria-hidden="true" />
            {['encrypt', 'decrypt'].map((k) => (
              <button key={k} type="button" role="radio" aria-checked={mode === k} className={mode === k ? 'on' : ''} onClick={() => changeMode(k)} disabled={busy} data-cursor={k === 'encrypt' ? 'Lock' : 'Unlock'}>
                {k === 'encrypt' ? 'Encrypt' : 'Decrypt'}
              </button>
            ))}
          </div>
        </div>

        <div className="col col-form">
          <label
            className={`drop${file ? ' has-file' : ''}${dragging ? ' dragging' : ''}`}
            data-reveal data-cursor={file ? 'Swap' : 'Drop'}
            onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <input type="file" disabled={busy} onChange={(e) => selectFile(e.target.files[0] ?? null)} />
            <span className="drop-ico" aria-hidden="true">{file ? '◆' : '+'}</span>
            <span className="drop-copy">
              <strong>{file ? file.name : 'Drop a file here'}</strong>
              <small>{file ? `${fileSize(file.size)} · click to swap` : 'or click to browse · never leaves this machine'}</small>
            </span>
          </label>

          <div className="fields" data-reveal>
            <div className="field">
              <label htmlFor="pass">Passphrase</label>
              <div className="pass-wrap">
                <input id="pass" ref={passRef} type={reveal ? 'text' : 'password'} autoComplete="off" spellCheck="false" disabled={busy} required placeholder="••••••••••" />
                <button type="button" className="reveal" onClick={() => setReveal((v) => !v)} disabled={busy} data-cursor={reveal ? 'Hide' : 'Show'}>{reveal ? 'Hide' : 'Show'}</button>
              </div>
            </div>
            {mode === 'encrypt' && (
              <div className="field">
                <label htmlFor="confirm">Confirm</label>
                <input id="confirm" ref={confirmRef} type="password" autoComplete="off" spellCheck="false" disabled={busy} required placeholder="••••••••••" />
              </div>
            )}
          </div>

          {error && <p className="error" role="alert">{error}</p>}

          <div className="submit-row" data-reveal>
            <Magnetic>
              <button className="submit" type="submit" disabled={busy} data-cursor={busy ? 'Wait' : 'Go'}>
                <span>{busy ? `${m.busy} · ${chunks} chunk${chunks === 1 ? '' : 's'}` : m.action}</span>
                <span className="submit-ico" aria-hidden="true">{busy ? <i className="spin" /> : '→'}</span>
              </button>
            </Magnetic>
          </div>

          {result && <Result result={result} />}
        </div>
      </form>
    </section>
  );
}

function Result({ result }) {
  const ref = useRef(null);
  useEffect(() => {
    if (reducedMotion()) return;
    anime({ targets: ref.current, opacity: [0, 1], translateY: [16, 0], duration: 800, easing: 'cubicBezier(0.16, 1, 0.3, 1)' });
  }, []);
  return (
    <div className="result" ref={ref}>
      <span className="result-ico" aria-hidden="true">✓</span>
      <span className="result-copy"><strong>Ready</strong><small>{result.name} · {fileSize(result.size)}</small></span>
      <a className="download" href={result.url} download={result.name} data-cursor="Save">Download ↓</a>
    </div>
  );
}

function Stream({ log, mode, total }) {
  const panel = useReveal();
  const listRef = useRef(null);
  const prev = useRef(0);

  useEffect(() => {
    const list = listRef.current;
    if (!list) { prev.current = 0; return; }
    const added = log.entries.length - prev.current;
    prev.current = log.entries.length;
    if (added > 0 && !reducedMotion()) {
      anime({
        targets: [...list.children].slice(-added),
        opacity: [0, 1], translateX: [-14, 0],
        duration: 520, delay: anime.stagger(35), easing: 'cubicBezier(0.16, 1, 0.3, 1)',
      });
    }
    list.parentElement.scrollTop = list.parentElement.scrollHeight;
  }, [log.entries.length]);

  const state = log.status.toLowerCase();
  // bytes counts processed plaintext; a decrypt ends just under the .enc size,
  // so 100% is only shown once the vault reports the output is ready.
  const done = state === 'complete' || state === 'transferring';
  const pct = done ? 100 : total ? Math.min(99, Math.floor((log.bytes / total) * 100)) : 0;
  return (
    <section className="st st-stream" data-station id="stream">
      <div className="panel split" ref={panel}>
        <div className="col col-info">
          <div className="panel-head" data-reveal><span className="idx">02</span><span className="tag">Stream</span></div>
          <div data-reveal><Scramble as="h2" className="panel-title" text="Watch it stream." /></div>
          <p className="panel-desc" data-reveal>
            Every record the vault {mode === 'encrypt' ? 'seals' : 'authenticates'} sends a pulse down the spine. Nothing here shows your data — only counts and stages.
          </p>
          <div className={`progress s-${state}`} data-reveal>
            <p className="pct" aria-label={`${pct} percent processed`}>{pct}<span aria-hidden="true">%</span></p>
            <div className="bar" aria-hidden="true"><span style={{ transform: `scaleX(${pct / 100})` }} /></div>
          </div>
          <div className="metrics" data-reveal>
            <div><span>Status</span><strong className={`s-${state}`}><i aria-hidden="true" />{log.status}</strong></div>
            <div><span>Chunks</span><strong>{log.chunks.toLocaleString()}</strong></div>
            <div><span>Data</span><strong>{fileSize(log.bytes)}</strong></div>
          </div>
        </div>
        <div className="col col-log">
          <div className="console" data-reveal data-lenis-prevent tabIndex={0} role="log" aria-label="Operation activity">
            {log.entries.length === 0
              ? <p className="console-empty">&gt; awaiting operation<span className="caret" aria-hidden="true" /></p>
              : (
                <ol ref={listRef}>
                  {log.entries.map((e) => (
                    <li key={e.id} data-kind={e.kind}>
                      <span className="k" aria-hidden="true">{e.kind === 'failure' ? '×' : e.kind === 'final' ? '◆' : '›'}</span>
                      <span><strong>{e.title}</strong><small>{e.detail}</small></span>
                    </li>
                  ))}
                </ol>
              )}
          </div>
        </div>
      </div>
    </section>
  );
}

function KeySection({ goTo }) {
  const panel = useReveal();
  return (
    <section className="st st-key" data-station>
      <div className="panel key-panel" ref={panel}>
        <div className="panel-head" data-reveal><span className="idx">03</span><span className="tag">Key</span></div>
        <h2 className="key-title" data-reveal>
          <Scramble className="line" text="The passphrase" duration={1100} />
          <Scramble className="line iris" text="is the only key." delay={250} duration={1100} />
        </h2>
        <dl className="specs" data-reveal>
          <div><dt>KDF</dt><dd><b>Argon2id</b>v1.3 · 64 MiB · 3 passes · 4 lanes</dd></div>
          <div><dt>Cipher</dt><dd><b>AES-256</b>GCM · STREAM BE32 · 64 KiB records</dd></div>
          <div><dt>Format</dt><dd><b>v1</b>109-byte authenticated header</dd></div>
        </dl>
        <div className="key-foot" data-reveal>
          <Magnetic>
            <button type="button" className="ghost-btn" onClick={() => goTo(0)} data-cursor="Up">Back to the vault ↑</button>
          </Magnetic>
          <p className="fine">No recovery exists without the exact passphrase. Keep it strong, keep it unique, keep a backup.</p>
        </div>
      </div>
    </section>
  );
}
