// Model registry: every checkpoint, how it was made, how it was judged, and which one is the champion.
// Rules: checkpoints are content-addressed and never overwritten or deleted; the champion changes only through a recorded gate
// decision that accepted a candidate on game results; a rejected candidate keeps its record and the reason.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateModel, type EvalModel } from '../mini/model.ts';
import { sha256Hex } from './rng.ts';

export type ModelStatus = 'candidate' | 'champion' | 'former_champion' | 'rejected';
export interface Decision { at: string; candidate: string; champion: string | null; accepted: boolean; verdict: string; reason: string; report: string | null }
export interface ModelEntry {
  id: string; file: string; sha256: string; kind: string; status: ModelStatus; createdAt: string;
  parent: string | null;
  dataset: { dir: string; version: string } | null;
  train: unknown; metrics: unknown; note: string;
}
export interface Registry { format: 'ucrn-model-registry-1'; champion: string | null; models: ModelEntry[]; decisions: Decision[] }

export class ModelRegistry {
  constructor(readonly dir: string) { mkdirSync(join(dir, 'models'), { recursive: true }); }
  private get path() { return join(this.dir, 'registry.json'); }

  read(): Registry {
    if (!existsSync(this.path)) return { format: 'ucrn-model-registry-1', champion: null, models: [], decisions: [] };
    return JSON.parse(readFileSync(this.path, 'utf8')) as Registry;
  }
  private write(r: Registry) {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(r, null, 2)}\n`);
    renameSync(tmp, this.path); // atomic on one filesystem: a crash leaves the old or the new registry, never half of one
  }

  /** Stores a checkpoint by content hash. Adding the same model twice returns the existing entry. */
  add(model: EvalModel, meta: Omit<ModelEntry, 'id' | 'file' | 'sha256' | 'kind' | 'status' | 'createdAt'>): ModelEntry {
    const text = `${JSON.stringify(validateModel(model))}\n`;
    const sha256 = sha256Hex(text);
    const id = `m-${sha256.slice(0, 12)}`;
    const r = this.read();
    const have = r.models.find(m => m.id === id);
    if (have) return have;
    const file = join('models', `${id}.json`);
    if (!existsSync(join(this.dir, file))) writeFileSync(join(this.dir, file), text);
    const entry: ModelEntry = { id, file, sha256, kind: model.kind, status: 'candidate', createdAt: new Date().toISOString(), ...meta };
    r.models.push(entry);
    this.write(r);
    return entry;
  }

  /** The path of a checkpoint, after checking its bytes against the registry. */
  pathOf(id: string): string {
    const e = this.read().models.find(m => m.id === id);
    if (!e) throw new Error(`No model ${id} in the registry.`);
    const path = join(this.dir, e.file);
    if (sha256Hex(readFileSync(path)) !== e.sha256) throw new Error(`${path} does not match its registered hash.`);
    return path;
  }

  /** Sets the first champion. Refused once there is one: after that only a gate decision can change it. */
  seedChampion(id: string, reason: string) {
    const r = this.read();
    if (r.champion) throw new Error(`There is already a champion (${r.champion}); only a gate decision can replace it.`);
    const e = r.models.find(m => m.id === id);
    if (!e) throw new Error(`No model ${id}.`);
    e.status = 'champion'; r.champion = id;
    r.decisions.push({ at: new Date().toISOString(), candidate: id, champion: null, accepted: true, verdict: 'seed', reason, report: null });
    this.write(r);
  }

  record(d: Omit<Decision, 'at'>) {
    const r = this.read();
    if (d.champion !== r.champion) throw new Error(`The champion changed during the gate (was ${d.champion}, now ${r.champion}); run the gate again.`);
    const cand = r.models.find(m => m.id === d.candidate);
    if (!cand) throw new Error(`No model ${d.candidate}.`);
    if (d.accepted) {
      const old = r.models.find(m => m.id === r.champion);
      if (old) old.status = 'former_champion';
      cand.status = 'champion'; r.champion = cand.id;
    } else if (cand.status === 'candidate') cand.status = 'rejected';
    r.decisions.push({ at: new Date().toISOString(), ...d });
    this.write(r);
  }
}
