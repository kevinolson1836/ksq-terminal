import { invoke } from './backend';
import { book, facts, fileName, keep, progress, remove, reset, saved, takeOut, start, title, wanted, WANTED, type Checkout, type Info } from './checkout';
import { dialog, h, icon, toast } from './dom';
import { parseList, statusColor, statusWords, type Check, type Override } from './panel';
import { isHere, keepNotes, notes, placeName, type Note } from './notes';
import { menu, menuOpen } from './menu';
import type { Session } from './session';

const clock = (at: number) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};
const points = (n: number) => `${n} point${n === 1 ? '' : 's'}`;
const fail = (e: unknown) => toast((e as Error).message ?? String(e), { bad: true });

const detail = (o: Override) => h('div', { class: 'what' }, h('span', { class: 'point' }, o.point), h('small', {}, `${o.value} · ${o.slot ? `priority ${o.slot} · ` : ''}${clock(o.at)}`));

const HOW = 'To release one, type P, O, R, then the point name, its priority and Y. It leaves this list when the panel confirms it.';

/** Reminds of points that are still overridden, before a disconnect. Releasing them is left to the person's own typing. */
export function leaveDialog(s: Session, anyway: string, go: () => void, done: () => void) {
  const p = s.panel!;
  let leave = false;
  const on = s.status === 'open';
  const stay = h('button', { class: 'primary', onclick: () => d.close() }, on ? 'Stay connected' : 'Keep it open');
  const d = dialog('sheet', 'Points still overridden', () => { done(); if (leave) go(); }, h('div', { class: 'sheet-in' },
    h('h2', {}, `${points(p.overrides.length)} still overridden on ${s.name}`),
    h('div', { class: 'over-list' }, ...p.overrides.map((o) => h('div', { class: 'item' }, detail(o)))),
    h('p', { class: 'note' }, on ? HOW : 'This session isn’t connected. Reconnect to release them.'),
    h('div', { class: 'buttons' }, h('button', { class: 'danger', onclick: () => { leave = true; d.close(); } }, anyway), h('span', { class: 'gap' }), stay)));
  stay.focus(); // so that a key meant for the terminal can't log off
}

const TALL = 32;
/** Where each value is on its graph, in percent across and pixels down. */
function spots(values: number[]): [number, number][] {
  const low = Math.min(...values);
  const span = Math.max(...values) - low;
  return values.map((v, i) => [(i / (values.length - 1)) * 100, span ? TALL - 3 - ((v - low) / span) * (TALL - 6) : TALL / 2]);
}

function spark(values: number[]): SVGSVGElement | null {
  if (values.length < 2) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 100 ${TALL}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `From ${Math.min(...values)} to ${Math.max(...values)}`);
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', spots(values).map(([x, y]) => `${x.toFixed(2)},${y.toFixed(1)}`).join(' '));
  svg.append(line);
  return svg;
}

/** A reading this old, in ms, no longer counts for a check. */
const RECENT = 60000;

type Page = 'overrides' | 'watch' | 'checkout' | 'panel' | 'notes';

/** Every saved checkout, to open or delete. */
export function checkoutsDialog(s: Session) {
  const list = h('div', { class: 'logs' });
  const draw = () => {
    const fits = (c: Checkout) => !!s.panel!.instance && c.instance === s.panel!.instance;
    const all = [...saved].sort((a, b) => Number(fits(b)) - Number(fits(a)) || b.updated - a.updated);
    list.replaceChildren(...all.map((c) => {
      const n = progress(c);
      return h('div', { class: `saved-row${c === s.checkout ? ' on' : ''}` },
        h('button', { class: 'saved', onclick: () => { s.work(c, true); d.close(); } }, h('span', { class: 'name' }, title(c)), h('small', {}, `${n.done} of ${n.all} checked${n.bad ? `, ${n.bad} failed` : ''} · ${clock(c.updated)}`)),
        h('button', { class: 'icon-button', title: 'Delete', 'aria-label': `Delete the checkout of ${title(c)}`, onclick: async () => {
          const here = s.checkout === c;
          if (here) s.work(undefined);
          const back = await remove(c);
          draw();
          toast(`Deleted the checkout of ${title(c)}`, { action: 'Undo', run: () => { back(); if (here) s.work(c, true); draw(); } });
        } }, icon('close')));
    }), ...(all.length ? [] : [h('p', { class: 'note' }, 'No saved checkouts yet.')]));
  };
  draw();
  const d = dialog('sheet', 'Saved checkouts', () => s.term.focus(), h('div', { class: 'sheet-in' }, h('h2', {}, 'Saved checkouts'), list,
    h('div', { class: 'buttons' }, h('button', { class: 'quiet', disabled: !s.checkout, onclick: () => { s.work(undefined); d.close(); } }, 'Start a new one'), h('span', { class: 'gap' }), h('button', { class: 'primary', onclick: () => d.close() }, 'Done'))));
}

export class Tools {
  readonly el = h('div', { class: 'tools-in' });
  private page: Page = 'overrides';
  private nav = h('div', { class: 'tools-nav', role: 'tablist' });
  private pages: Record<Page, HTMLElement>;
  private overrides = h('div', { class: 'list' });
  private watchList = h('div', { class: 'list' });
  private watchNote = h('p', { class: 'hint' });
  private checkBox = h('div', { class: 'check-page' });
  private panelBox = h('div', { class: 'list' });
  private noteList = h('div', { class: 'list' });
  private shown?: Checkout;
  private at = 0;
  /** The points that a right-click works on. The one being checked is always among them, unless Ctrl took it out. */
  private picked = new Set<Check>();
  /** Where a Shift selection starts. */
  private from?: Check;
  private now = h('div', { class: 'reading' });
  private clockTimer = 0;

  constructor(private s: Session, private shut: () => void) {
    this.pages = {
      overrides: this.overrides,
      watch: h('div', { class: 'col' }, this.watchNote, this.watchList),
      checkout: this.checkBox,
      panel: this.panelBox,
      notes: h('div', { class: 'col' }, this.noteForm(), this.noteList),
    };
    this.watchHover();
    this.el.append(this.nav, ...Object.values(this.pages));
    if (s.checkout && !this.p.overrides.length) this.page = 'checkout';
    this.open();
  }

  private get checks() { return this.s.checkout?.points ?? []; }
  /** Shows another checkout, at the first point that isn't done. */
  private open() {
    this.shown = this.s.checkout;
    this.at = Math.max(0, this.checks.findIndex((c) => !c.result));
    this.pickOnly(this.checks[this.at]);
    this.drawChecks();
  }
  private get p() { return this.s.panel!; }

  update() {
    const p = this.p;
    if (this.shown !== this.s.checkout) this.open();
    const left = this.checks.filter((c) => !c.result).length;
    const names: [Page, string][] = [['overrides', `Overrides${p.overrides.length ? ` ${p.overrides.length}` : ''}`], ['watch', 'Watch'], ['checkout', `Checkout${left ? ` ${left}` : ''}`], ['panel', 'Panel'], ['notes', 'Notes']];
    this.nav.replaceChildren(...names.map(([k, label]) => h('button', { role: 'tab', 'data-page': k, 'aria-selected': String(k === this.page), onclick: () => this.go(k) }, label)),
      h('button', { class: 'icon-button', title: 'Close the panel tools', 'aria-label': 'Close the panel tools', onclick: () => this.shut() }, icon('close')));
    for (const [k, e] of Object.entries(this.pages)) e.hidden = k !== this.page;
    if (this.page === 'overrides') this.drawOverrides();
    if (this.page === 'watch') this.drawWatch();
    else this.pointer = undefined;
    if (this.page === 'notes') this.drawNotes();
    this.fill();
    if (this.page === 'checkout') { this.drawTitle(); this.drawReading(); }
    if (this.page === 'panel') this.drawPanel();
  }

  go(page: Page) { this.page = page; if (page === 'checkout') this.drawChecks(); this.update(); }

  private drawOverrides() {
    const p = this.p;
    if (!p.overrides.length) {
      this.overrides.replaceChildren(h('p', { class: 'hint' }, 'Points you command in this session are listed here until they are released.'));
      return;
    }
    this.overrides.replaceChildren(h('p', { class: 'hint' }, HOW),
      ...p.overrides.map((o) => h('div', { class: 'item' }, detail(o),
        h('button', { class: 'quiet', title: 'Copies the point name, to paste at the panel’s prompt', onclick: () => void invoke('clip_write', { text: o.point }).then(() => toast('Point name copied'), fail) }, 'Copy name'),
        h('button', { class: 'icon-button', title: 'Take off this list without releasing', 'aria-label': `Take ${o.point} off the list`, onclick: () => p.forget(o) }, icon('close')))));
  }

  // ---------------------------------------------------------------- watch

  private drawWatch() {
    const p = this.p;
    this.watchNote.textContent = p.live ? 'Live from the point monitor'
      : p.watched.length ? `${p.monitoring ? 'No new readings' : 'The monitor stopped'}. Last values from ${clock(p.passAt)}.${p.monitoring ? '' : ' P, M, S starts it again.'}`
        : 'Type P, M, S to start the panel’s own point monitor, and its values show here with trends. P, M, A adds a point to it. Nothing here types to the panel.';
    this.watchNote.classList.toggle('live', p.live);
    this.watchList.classList.toggle('old', !p.live);
    this.watchList.replaceChildren(...p.watched.map((r) => h('div', { class: 'item watched' },
      h('div', { class: 'what' }, h('span', { class: 'point', title: r.description }, r.point),
        h('span', { class: `value${p.live && r.changed === p.passAt ? ' fresh' : ''}` }, r.value),
        h('small', {}, h('span', { class: statusColor(r.status) }, statusWords(r.status)), r.priority === 'NONE' ? '' : ` · ${r.priority}`)),
      r.history.length > 1 && h('div', { class: 'trace', 'data-point': r.point }, spark(r.history)))));
    this.drawTip();
  }

  /** Where the mouse is over the graphs. They are drawn again with every pass, so this is kept apart from them. */
  private pointer?: { x: number; y: number };
  private tip = h('div', { class: 'tip', role: 'status' });
  private dot = h('span', { class: 'dot' });
  private watchHover() {
    this.watchList.addEventListener('mousemove', (e) => { this.pointer = { x: e.clientX, y: e.clientY }; this.drawTip(); });
    for (const gone of ['mouseleave', 'scroll']) this.watchList.addEventListener(gone, () => { this.pointer = undefined; this.drawTip(); });
  }
  private drawTip() {
    const at = this.pointer;
    const trace = at && [...this.watchList.querySelectorAll<HTMLElement>('.trace')].find((t) => { const b = t.getBoundingClientRect(); return at.x >= b.left - 4 && at.x <= b.right + 4 && at.y >= b.top && at.y <= b.bottom; });
    const w = trace && this.p.watched.find((x) => x.point === trace.dataset.point);
    if (!at || !trace || !w) { this.tip.remove(); this.dot.remove(); return; }
    const box = trace.getBoundingClientRect();
    const i = Math.round(Math.max(0, Math.min(1, (at.x - box.left) / box.width)) * (w.history.length - 1));
    const [x, y] = spots(w.history)[i];
    this.dot.style.left = `${x}%`;
    this.dot.style.top = `${y}px`;
    this.tip.replaceChildren(h('strong', {}, w.readings[i].text), h('small', {}, new Date(w.readings[i].at).toLocaleTimeString()));
    trace.append(this.dot, this.tip);
  }

  // ---------------------------------------------------------------- checkout

  /** Adds types and addresses that the panel has printed since. */
  private fill() {
    let any = false;
    for (const c of this.checks) {
      const d = this.p.defined.get(c.point.toLowerCase());
      if (d && !c.own && (d.kind !== c.kind || d.address !== c.address)) { c.kind = d.kind; c.address = d.address; any = true; }
    }
    if (any) { this.s.keep(); this.drawChecks(); }
  }

  private top = h('div', { class: 'line which' });
  private drawTitle() {
    const c = this.s.checkout;
    this.top.replaceChildren(h('strong', { class: 'name', title: c ? title(c) : '' }, c ? title(c) : 'No checkout open'), h('span', { class: 'gap' }),
      saved.length ? h('button', { class: 'link', onclick: () => checkoutsDialog(this.s) }, c ? 'Switch' : `Saved (${saved.length})`) : '');
  }

  private drawChecks() {
    const list = this.checks;
    this.drawTitle();
    if (!list.length) {
      this.checkBox.replaceChildren(this.top, h('p', { class: 'hint' }, 'Work down a list of points and mark each one. It is saved as you go, and opens again when you log on to the same panel. At the end, save it as an Excel file.'),
        h('button', { class: 'primary', onclick: () => this.load() }, 'Add points'));
      return;
    }
    this.at = Math.max(0, Math.min(this.at, list.length - 1));
    for (const x of this.picked) if (!list.includes(x)) this.picked.delete(x);
    if (!this.picked.size) this.pickOnly(list[this.at]);
    const many = this.picked.size > 1;
    const focused = this.checkBox.contains(document.activeElement) && !!document.activeElement?.closest('.pick');
    const scrolled = this.checkBox.querySelector('.picks')?.scrollTop ?? 0;
    const c = list[this.at];
    const done = list.filter((x) => x.result).length;
    const bad = list.filter((x) => x.result === 'fail').length;
    const note = h('input', { type: 'text', value: c.note, placeholder: 'Note', 'aria-label': 'Note', oninput: () => { c.note = note.value; this.s.keep(); } });
    const rows = h('div', { class: 'list picks', role: 'listbox', 'aria-label': 'Points', 'aria-multiselectable': 'true', onkeydown: (e: KeyboardEvent) => this.listKey(e), oncontextmenu: (e: MouseEvent) => { if (e.target === rows) this.checkMenu(e); } }, ...list.map((x, i) => h('button', { class: `item pick${i === this.at ? ' on' : ''}${this.picked.has(x) ? ' sel' : ''}`, role: 'option', 'aria-selected': String(this.picked.has(x)), onclick: (e: MouseEvent) => { if (!menuOpen()) this.pick(x, e); }, oncontextmenu: (e: MouseEvent) => this.checkMenu(e, x) },
      h('span', { class: `mark ${x.result}`, 'aria-label': x.result || 'Not checked' }, x.result === 'pass' ? '✓' : x.result === 'fail' ? '✗' : ''), h('span', { class: 'point' }, x.point), h('small', {}, x.value))));
    this.checkBox.replaceChildren(this.top,
      h('div', { class: 'now' }, h('span', { class: 'point' }, c.point), h('small', {}, [c.description, c.kind, c.address].filter(Boolean).join(' · ')),
        this.now,
        note,
        h('div', { class: 'line' }, h('button', { class: 'quiet pass', onclick: () => this.mark(c, 'pass') }, 'Pass'), h('button', { class: 'quiet fail', onclick: () => this.mark(c, 'fail') }, 'Fail'))),
      h('p', { class: 'hint' }, `${done} of ${list.length} checked${bad ? `, ${bad} failed` : ''}${many ? ` · ${this.picked.size} selected` : ''}`), rows,
      h('div', { class: 'line' }, h('button', { class: done === list.length ? 'primary' : 'quiet', onclick: () => void this.save() }, 'Save as Excel'), h('button', { class: 'quiet', onclick: () => this.load() }, 'Add points')));
    this.drawReading();
    rows.scrollTop = scrolled;
    rows.children[this.at]?.scrollIntoView({ block: 'nearest' });
    if (focused) (rows.children[this.at] as HTMLElement).focus({ preventScroll: true });
  }

  private pickOnly(c?: Check) { this.picked = new Set(c ? [c] : []); this.from = c; }

  /** A click selects one, Ctrl adds or takes out one, and Shift selects everything up to it. */
  private pick(c: Check, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    const list = this.checks;
    const i = list.indexOf(c);
    if (i < 0) return;
    if (e.shiftKey && this.from && list.includes(this.from)) {
      const a = list.indexOf(this.from);
      this.picked = new Set(list.slice(Math.min(a, i), Math.max(a, i) + 1));
      this.at = i;
    } else if (e.ctrlKey || e.metaKey) {
      if (!this.picked.has(c)) { this.picked.add(c); this.at = i; }
      else if (this.picked.size > 1) {
        this.picked.delete(c);
        if (this.at === i) this.at = list.findIndex((x) => this.picked.has(x));
      }
      this.from = c;
    } else {
      this.at = i;
      this.pickOnly(c);
    }
    this.drawChecks();
    this.focusRow();
  }
  private focusRow() { this.checkBox.querySelector<HTMLElement>('.pick.on')?.focus({ preventScroll: true }); }

  private listKey(e: KeyboardEvent) {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      const to = this.checks[this.at + step];
      if (to) this.pick(to, { ctrlKey: false, metaKey: false, shiftKey: e.shiftKey });
    } else if (e.key === 'Delete') this.drop();
    else if (e.key === 'F2') this.editPoint();
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) this.pickAll();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  private pickAll() { this.picked = new Set(this.checks); this.drawChecks(); this.focusRow(); }

  private get chosen() { return this.checks.filter((c) => this.picked.has(c)); }

  private checkMenu(e: MouseEvent, c?: Check) {
    e.preventDefault();
    if (c && !this.picked.has(c)) this.pick(c, { ctrlKey: false, metaKey: false, shiftKey: false });
    const some = c ? this.chosen : [];
    const n = some.length > 1 ? ` ${points(some.length)}` : '';
    menu(e, [
      some.length === 1 && { label: 'Edit…', key: 'F2', run: () => this.editPoint() },
      { label: c ? 'Add points below…' : 'Add points…', run: () => this.load(some.at(-1)) },
      some.some((x) => x.result) && { label: `Reset${n}`, run: () => this.reset() },
      { label: 'Select all', key: 'Ctrl+A', run: () => this.pickAll() },
      !!some.length && null,
      !!some.length && { label: `Delete${n}`, key: 'Del', bad: true, run: () => this.drop() },
    ]);
  }

  private undoable(c: Checkout, text: string, undo: () => void) {
    this.changed();
    this.focusRow();
    toast(text, { action: 'Undo', run: () => { undo(); keep(c, fail); this.drawChecks(); this.update(); } });
  }
  private drop() {
    const c = this.s.checkout!;
    const some = this.chosen;
    if (!some.length) return;
    this.at = Math.max(0, c.points.indexOf(some[0]));
    const back = takeOut(c, some);
    this.pickOnly(c.points[Math.min(this.at, c.points.length - 1)]);
    this.undoable(c, some.length === 1 ? `Deleted ${some[0].point}` : `Deleted ${points(some.length)}`, back);
  }
  private reset() {
    const some = this.chosen.filter((x) => x.result);
    this.at = Math.max(0, this.checks.indexOf(some[0]));
    this.undoable(this.s.checkout!, some.length === 1 ? `${some[0].point} is unchecked again` : `${points(some.length)} are unchecked again`, reset(some));
  }

  private editPoint() {
    const c = this.chosen.length === 1 ? this.chosen[0] : undefined;
    if (!c) return;
    const box = (label: string, value: string, mono = false) => { const input = h('input', { type: 'text', value, class: mono ? 'mono' : '', spellcheck: false }); return { input, el: h('label', { class: 'field' }, h('span', {}, label), input) }; };
    const name = box('Point', c.point, true);
    const about = box('Description', c.description);
    const kind = box('Type', c.kind ?? '');
    const address = box('Address', c.address ?? '');
    const note = box('Note', c.note);
    const problem = h('p', { class: 'problem', role: 'alert' });
    const form = h('form', { onsubmit: (e: Event) => {
      e.preventDefault();
      const v = (b: { input: HTMLInputElement }) => b.input.value.trim();
      const point = v(name);
      if (!point) problem.textContent = 'Enter a point name';
      else if (this.checks.some((x) => x !== c && x.point.toLowerCase() === point.toLowerCase())) problem.textContent = `${point} is already in this checkout`;
      else {
        // Otherwise the panel's next definition report would put its own back.
        const own = c.own || v(kind) !== (c.kind ?? '') || v(address) !== (c.address ?? '');
        Object.assign(c, { point, description: v(about), kind: v(kind), address: v(address), note: note.input.value, own });
        d.close();
        this.changed();
        this.focusRow();
      }
    } }, h('h2', {}, 'Edit point'), name.el, about.el, h('div', { class: 'two' }, kind.el, address.el), note.el, problem,
      h('div', { class: 'buttons' }, h('span', { class: 'gap' }), h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, 'Cancel'), h('button', { type: 'submit', class: 'primary' }, 'Save')));
    const d = dialog('sheet', 'Edit point', () => {}, form);
    name.input.focus();
  }

  private changed() { this.s.keep(); this.drawChecks(); this.update(); }

  /** The newest value that the panel has printed for the point being checked. */
  private drawReading() {
    clearTimeout(this.clockTimer);
    const c = this.checks[this.at];
    if (!c) return;
    const r = this.p.reading(c.point);
    const age = r ? Math.round((Date.now() - r.at) / 1000) : 0;
    this.now.replaceChildren(h('div', { class: 'line' }, h('span', { class: `value${r && age * 1000 > RECENT ? ' old' : ''}` }, r?.value ?? '–'),
      r ? h('small', { class: statusColor(r.status) }, statusWords(r.status)) : null, r && r.priority !== 'NONE' ? h('small', {}, r.priority) : null),
    h('small', {}, r ? `Read ${age < 2 ? 'just now' : age < 90 ? `${age} seconds ago` : `at ${clock(r.at)}`}` : 'Not read yet. Log this point, or have it in the point monitor.'));
    if (r && this.el.isConnected && this.page === 'checkout') this.clockTimer = window.setTimeout(() => this.drawReading(), 1000);
  }

  /** Records the value only if the panel printed it recently, so that it's what was true at the check. */
  private mark(c: Check, result: 'pass' | 'fail') {
    const r = this.p.reading(c.point);
    const fresh = r && Date.now() - r.at <= RECENT;
    Object.assign(c, fresh ? { value: r.value, status: r.status, priority: r.priority, description: c.description || r.description } : { value: '', status: '', priority: '' });
    if (!fresh) toast(`Marked without a value, since ${c.point} wasn't read in the last minute`);
    c.result = result;
    c.at = Date.now();
    const next = this.checks.findIndex((x, i) => i > this.at && !x.result);
    if (next >= 0) this.at = next;
    this.pickOnly(this.checks[this.at]);
    this.changed();
  }

  private async save() {
    const c = this.s.checkout!;
    try {
      const path = await invoke<string | null>('save_book', { name: fileName(c), book: book(c) });
      const missing = WANTED.slice(0, 2).every((w) => !c.info.some((i) => w.is.test(i.title)));
      if (path) toast(missing ? 'Saved, but without the panel’s settings. The Panel page shows how to add them.' : `Saved ${points(c.points.length)}`, { action: 'Open', run: () => void invoke('show_path', { path }).catch(fail) });
    } catch (e) { fail(e); }
  }

  // ---------------------------------------------------------------- the panel itself

  /** What this page was last drawn from, so that open report texts stay open. */
  private drawnInfo = '';
  private drawPanel() {
    const c = this.s.checkout;
    const info = c?.info.length ? c.info : this.p.info;
    const name = c?.name || this.p.name;
    const instance = c?.instance || this.p.instance;
    const now = JSON.stringify([name, instance, info.map((i) => [i.title, i.at])]);
    if (now === this.drawnInfo) return;
    this.drawnInfo = now;
    const known: [string, string][] = [['Name', name], ['Instance', instance], ...facts(info)];
    const found = known.filter(([, v]) => v);
    const text = (i: Info) => h('details', { class: 'report' }, h('summary', {}, h('span', { class: 'mark' }, '✓'), h('span', { class: 'name' }, WANTED.find((w) => w.is.test(i.title))?.name ?? i.title), h('small', {}, clock(i.at))),
      h('pre', {}, i.lines.join('\n').trim()));
    const more = info.filter((i) => !WANTED.some((w) => w.is.test(i.title)));
    this.panelBox.replaceChildren(
      found.length ? h('dl', { class: 'facts' }, ...found.flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: k === 'Battery' && !/^ok|good|normal/i.test(v) ? 'bad' : '' }, v)])) : h('p', { class: 'hint' }, 'The instance number shows here when you log on, and the rest when the panel prints these reports.'),
      h('p', { class: 'hint' }, 'Type the keys at the panel’s main menu. Each report is kept as it prints, and goes into the Excel file.'),
      ...wanted(info).map((w) => {
        const i = info.find((x) => w.is.test(x.title));
        return i ? text(i) : h('div', { class: 'report' }, h('span', { class: 'mark' }), h('div', { class: 'what' }, h('span', {}, w.name), h('small', {}, w.has)), h('kbd', {}, w.keys));
      }), ...more.map(text));
  }

  // ---------------------------------------------------------------- notes

  private get place() { return { name: this.p.name, instance: this.p.instance, label: this.s.name }; }
  private noteForm() {
    const text = h('textarea', { rows: 2, placeholder: 'Add a note', 'aria-label': 'Add a note', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); add(); } } });
    const add = () => {
      const t = text.value.trim();
      if (!t) return;
      notes.unshift({ id: crypto.randomUUID(), text: t, at: Date.now(), ...this.place });
      keepNotes(fail);
      text.value = '';
      this.drawNotes();
      text.focus();
    };
    return h('form', { class: 'note-form', onsubmit: (e: Event) => { e.preventDefault(); add(); } }, text, h('div', { class: 'line' }, h('small', {}, 'Enter saves it, Shift+Enter starts a new line'), h('span', { class: 'gap' }), h('button', { type: 'submit', class: 'quiet' }, 'Add')));
  }

  private drawnNotes = '';
  private editing?: Note;
  private drawNotes() {
    const now = JSON.stringify([notes, this.place]);
    // The panel keeps printing while a note is being changed, and that mustn't take the cursor away.
    if (this.editing || now === this.drawnNotes) return;
    this.drawnNotes = now;
    const here = notes.filter((n) => isHere(n, this.place));
    const others = notes.filter((n) => !here.includes(n));
    this.noteList.replaceChildren(...(notes.length ? [] : [h('p', { class: 'hint' }, 'Notes are saved on this computer and show in every session. Each one remembers the panel it was written at, and that panel’s notes come first.')]),
      ...here.map((n) => this.noteRow(n, false)),
      others.length ? h('h3', { class: 'group-name' }, here.length ? 'Other panels' : 'Written at other panels') : '',
      ...others.map((n) => this.noteRow(n, true)));
  }

  private noteRow(n: Note, away: boolean) {
    const edit = () => {
      this.editing = n;
      const old = n.text;
      const box = h('textarea', { value: old, rows: Math.min(10, old.split('\n').length + 1), 'aria-label': 'Note', oninput: () => { if (box.value.trim()) { n.text = box.value.trim(); keepNotes(fail); } }, onblur: () => done(), onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Escape') { e.stopPropagation(); n.text = old; keepNotes(fail); done(); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); done(); }
      } });
      const done = () => { if (this.editing !== n) return; this.editing = undefined; this.drawnNotes = ''; this.drawNotes(); };
      row.replaceChildren(box);
      box.focus();
    };
    const drop = () => {
      const i = notes.indexOf(n);
      if (i < 0) return;
      notes.splice(i, 1);
      keepNotes(fail);
      this.drawNotes();
      toast('Note deleted', { action: 'Undo', run: () => { notes.splice(i, 0, n); keepNotes(fail); this.drawNotes(); } });
    };
    const row: HTMLElement = h('div', { class: 'item memo', oncontextmenu: (e: MouseEvent) => {
      if (this.editing === n) return;
      e.preventDefault();
      menu(e, [{ label: 'Edit', run: edit }, { label: 'Copy', run: () => void invoke('clip_write', { text: n.text }).then(() => toast('Note copied'), fail) }, null, { label: 'Delete', bad: true, run: drop }]);
    } }, h('button', { class: 'what', title: 'Click to edit', onclick: () => { if (!menuOpen()) edit(); } }, h('span', { class: 'memo-text' }, n.text), h('small', {}, `${away && placeName(n) ? `${placeName(n)} · ` : ''}${clock(n.at)}`)),
      h('button', { class: 'icon-button', title: 'Delete', 'aria-label': 'Delete this note', onclick: drop }, icon('close')));
    return row;
  }

  // ---------------------------------------------------------------- adding points

  /** Adds points at the end, or below one of them. */
  private load(below?: Check) {
    const text = h('textarea', { class: 'mono', rows: 9, spellcheck: false, placeholder: 'BLD990.AHU01.SAT\nBLD990.AHU01.MAD', 'aria-label': 'Points, one on each line' });
    const problem = h('p', { class: 'problem', role: 'alert' });
    // Points from a definition report count too, when that came instead of a log.
    const logged = this.p.listed;
    const listed = logged.length ? logged : [...this.p.defined.values()].map((d) => ({ point: d.point, description: '' }));
    const use = h('button', { type: 'button', class: 'quiet', disabled: !listed.length, onclick: () => {
      text.value = [text.value.trim(), ...listed.map((r) => `${r.point}\t${r.description}`)].filter(Boolean).join('\n');
      use.disabled = true;
    } }, listed.length ? `Use the last report (${points(listed.length)})` : 'Use the last report');
    const form = h('form', { onsubmit: (e: Event) => {
      e.preventDefault();
      const have = new Set(this.checks.map((c) => c.point));
      const add = parseList(text.value).filter((x) => !have.has(x.point));
      if (!add.length) { problem.textContent = 'Add at least one new point'; return; }
      if (!this.s.checkout) this.s.work(start(this.s.name, this.p.name, this.p.instance, this.p.info));
      const list = this.s.checkout!.points;
      const to = below ? list.indexOf(below) + 1 : 0;
      list.splice(to || list.length, 0, ...add.map((x) => ({ ...x, result: '' as const, value: '', status: '', priority: '', note: '', at: 0 })));
      d.close();
      this.changed();
    } }, h('h2', {}, 'Points to check'),
      h('div', { class: 'field' }, use, h('small', {}, 'To list points, type P, L and a name or wildcard in the terminal first, like BLD990.AHU01*. P, D, D, N does the same and adds each point’s type and address.')),
      h('label', { class: 'field' }, h('span', {}, 'Or paste a list'), text, h('small', {}, 'One on each line, or name and description columns from a spreadsheet')),
      problem,
      h('div', { class: 'buttons' }, h('span', { class: 'gap' }), h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, 'Cancel'), h('button', { type: 'submit', class: 'primary' }, 'Add points')));
    const d = dialog('sheet', 'Points to check', () => {}, form);
    (listed.length ? use : text).focus();
  }
}
