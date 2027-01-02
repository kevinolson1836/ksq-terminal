/** Short notes that are kept between sessions, all in one file. */
import { invoke } from './backend';

export interface Note { id: string; text: string; at: number; /** The panel it was written at, as far as that was known. */ name: string; instance: string; label: string }
type Place = Pick<Note, 'name' | 'instance' | 'label'>;

/** Newest first. Every tab shows this same list. */
export const notes: Note[] = [];

export async function loadNotes(): Promise<string[]> {
  const r = await invoke<{ notes: unknown; notices: string[] }>('load_notes');
  notes.push(...readNotes(r.notes));
  return r.notices;
}
export const readNotes = (v: unknown): Note[] => (Array.isArray(v) ? v as Partial<Note>[] : []).filter((n) => n && typeof n.id === 'string' && typeof n.text === 'string')
  .map((n) => ({ name: '', instance: '', label: '', at: 0, ...n, id: n.id!, text: n.text! }));

let waiting: ReturnType<typeof setTimeout> | undefined;
// One write after the other, so that an older one can't land last.
let last: Promise<unknown> = Promise.resolve();
const write = () => { clearTimeout(waiting); waiting = undefined; const now = JSON.parse(JSON.stringify(notes)) as Note[]; return (last = last.catch(() => {}).then(() => invoke('save_notes', { value: now }))); };
export function keepNotes(failed: (e: unknown) => void) {
  clearTimeout(waiting);
  waiting = setTimeout(() => void write().catch(failed), 250);
}
/** Writes whatever is still waiting, before the window closes. */
export const flushNotes = () => (waiting ? write() : last).catch(() => {});

/** Instance numbers repeat from site to site, so a known name has to match too. */
export const isHere = (n: Place, p: Place) => (n.instance && p.instance
  ? n.instance === p.instance && (!n.name || !p.name || n.name.toLowerCase() === p.name.toLowerCase())
  : !!n.label && n.label === p.label);
export const placeName = (n: Place) => [n.name || n.label, n.instance].filter(Boolean).join(' · ');
