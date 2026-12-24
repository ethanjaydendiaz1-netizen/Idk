// "Your engines", on the Play and Engines pages.
import { useState } from 'react';
import { EngineIcon } from '../engine-icon.tsx';
import { addMyEngine, MAX_ENGINE_BYTES, removeMyEngine } from './my-engines.ts';
import type { OpponentSpec } from './opponents.ts';

/** Engines the visitor adds from their own computer: checked here, kept in this browser, never uploaded. */
export function MyEngines({ list, onChange, open }: { list: OpponentSpec[]; onChange: () => void; open?: boolean }) {
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  const [added, setAdded] = useState('');
  const mine = list.filter(o => o.own);
  return (
    <details className="my-engines" open={open || mine.length > 0 || !!error || !!step}>
      <summary>Your engines{mine.length ? ` (${mine.length})` : ''}</summary>
      <p className="muted">Play an engine of your own. It is checked and run in this browser and saved here, so it is still here next time. It is never uploaded: nobody else can see or play it. The file must be a UCI engine built as WebAssembly for WASI (wasm32-wasi, with or without wasi-threads), as a <code>.wasm</code> or gzipped <code>.wasm.gz</code> file of at most {MAX_ENGINE_BYTES / 1024 / 1024} MB. An engine built with threads searches with several of them here. It can only read the moves it is sent and print its answer: it gets no network, files or access to this page.</p>
      {mine.length > 0 && <ul className="my-engine-list">{mine.map(o => <li key={o.id}>
        <EngineIcon name={o.name} size={26} /><span><b>{o.name}</b> <small className="muted">{o.own!.fileName}, {(o.own!.sizeBytes / 1024 / 1024).toFixed(1)} MB{o.own!.chess960 ? ', plays Chess960' : ''}</small></span>
        <button type="button" onClick={async () => { if (!confirm(`Remove ${o.name} from this browser?`)) return; await removeMyEngine(o.own!.id); onChange(); }}>Remove</button>
      </li>)}</ul>}
      <label className="button file-button">
        <input type="file" accept=".wasm,.gz,application/wasm" aria-label="Add your engine" disabled={!!step} onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setError(''); setAdded('');
          try { const m = await addMyEngine(file, setStep); setAdded(`${m.name} passed the checks and is saved in this browser.`); onChange(); }
          catch (x) { setError((x as Error).message); }
          setStep('');
        }} />
        {step ? 'Checking…' : 'Add your engine'}
      </label>
      {step && <span role="status" className="muted"> {step}…</span>}
      {added && <p className="notice good" role="status">{added}</p>}
      {error && <p className="notice bad" role="alert">That file was not added. {error}</p>}
    </details>
  );
}
