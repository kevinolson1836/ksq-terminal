import { invoke } from './backend';
import { dialog, h, icon, toast } from './dom';
import { csv, parseList, statusColor, statusWords, type Check, type Override } from './panel';
import type { Session } from './session';

const clock = (at: number) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};
const stamp = (at: number) => { const d = new Date(at); return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' '); };
const points = (n: number) => `${n} point${n === 1 ? '' : 's'}`;
const fail = (e: unknown) => toast((e as Error).message ?? String(e), { bad: true });

const detail = (o: Override) => h('div', { class: 'what' }, h('span', { class: 'point' }, o.point), h('small', {}, `${o.value} · ${o.slot ? `priority ${o.slot} · ` : ''}${clock(o.at)}`));

/** Asks about points that are still overridden, before a disconnect. */
export function leaveDialog(s: Session, anyway: string, go: () => void, done: () => void) {
  const p = s.panel!;
  const problem = h('p', { class: 'problem', role: 'alert' });
  const list = h('div', { class: 'over-list' });
  const title = h('h2');
  let leave = false;
  const draw = () => {
    title.textContent = `${points(p.overrides.length)} still overridden on ${s.name}`;
    list.replaceChildren(...p.overrides.map((o) => h('div', { class: 'item' }, detail(o))));
  };
  draw();
  const release = h('button', { class: 'primary', onclick: async () => {
    release.disabled = true;
    problem.textContent = '';
    try {
      for (const o of [...p.overrides]) { await p.release(o); draw(); }
      leave = true;
      d.close();
    } catch (e) {
      problem.textContent = (e as Error).message;
      release.disabled = false;
      draw();
    }
  } }, 'Release all');
  const stay = h('button', { class: 'quiet', onclick: () => d.close() }, s.status === 'open' ? 'Stay connected' : 'Keep it open');
  const d = dialog('sheet', 'Points still overridden', () => { done(); if (leave) go(); }, h('div', { class: 'sheet-in' }, title,
    s.status === 'open' ? null : h('p', { class: 'note' }, 'This session isn’t connected. Reconnect to release them.'), list, problem,
    h('div', { class: 'buttons' },
      h('button', { class: 'danger', onclick: () => { leave = true; d.close(); } }, anyway), h('span', { class: 'gap' }),
      stay,
      s.status === 'open' ? release : null)));
  stay.focus(); // so that a key meant for the terminal can't log off
}

function spark(values: number[]): SVGSVGElement | null {
  if (values.length < 2) return null;
  const low = Math.min(...values);
  const span = Math.max(...values) - low;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 24');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `From ${low} to ${low + span}`);
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(span ? 22 - ((v - low) / span) * 20 : 12).toFixed(1)}`).join(' '));
  svg.append(line);
  return svg;
}

type Page = 'overrides' | 'watch' | 'checkout';

export class Tools {
  readonly el = h('div', { class: 'tools-in' });
  private page: Page = 'overrides';
  private nav = h('div', { class: 'tools-nav', role: 'tablist' });
  private pages: Record<Page, HTMLElement>;
  private overrides = h('div', { class: 'list' });
  private watchList = h('div', { class: 'list' });
  private watchNote = h('p', { class: 'hint' });
  private start = h('button', { class: 'quiet', onclick: () => this.p.watch(!this.p.watching) });
  private add = h('input', { type: 'text', placeholder: 'Point name, * for several', 'aria-label': 'Point to watch', spellcheck: false });
  private checkBox = h('div', { class: 'check-page' });
  private at = 0;
  private reading = false;

  constructor(private s: Session) {
    const every = h('select', { 'aria-label': 'Read every', onchange: (e: Event) => { this.p.every = Number((e.target as HTMLSelectElement).value); s.savePanel(); } },
      ...[5, 10, 30, 60, 300].map((n) => h('option', { value: String(n), selected: n === this.p.every }, n < 60 ? `${n} seconds` : `${n / 60} min`)));
    this.pages = {
      overrides: this.overrides,
      watch: h('div', { class: 'col' },
        h('form', { class: 'line', onsubmit: (e: Event) => { e.preventDefault(); this.addWatch(); } }, this.add, h('button', { class: 'quiet', type: 'submit' }, 'Add')),
        h('div', { class: 'line' }, this.start, h('label', { class: 'line' }, 'every', every)), this.watchNote, this.watchList),
      checkout: this.checkBox,
    };
    this.el.append(this.nav, ...Object.values(this.pages));
    if (this.p.checks.length && !this.p.overrides.length) this.page = 'checkout';
    this.at = Math.max(0, this.p.checks.findIndex((c) => !c.result));
    this.drawChecks();
  }

  private get p() { return this.s.panel!; }

  update() {
    const p = this.p;
    const left = p.checks.filter((c) => !c.result).length;
    const names: [Page, string][] = [['overrides', `Overrides${p.overrides.length ? ` ${p.overrides.length}` : ''}`], ['watch', 'Watch'], ['checkout', `Checkout${left ? ` ${left}` : ''}`]];
    this.nav.replaceChildren(...names.map(([k, label]) => h('button', { role: 'tab', 'data-page': k, 'aria-selected': String(k === this.page), onclick: () => { this.page = k; this.update(); } }, label)));
    for (const [k, e] of Object.entries(this.pages)) e.hidden = k !== this.page;
    if (this.page === 'overrides') this.drawOverrides();
    if (this.page === 'watch') this.drawWatch();
  }

  private drawOverrides() {
    const p = this.p;
    if (!p.overrides.length) {
      this.overrides.replaceChildren(h('p', { class: 'hint' }, 'Points you command in this session are listed here until they are released.'));
      return;
    }
    const off = this.s.status !== 'open' || !!p.busy;
    this.overrides.replaceChildren(
      ...p.overrides.map((o) => h('div', { class: 'item' }, detail(o),
        h('button', { class: 'quiet', disabled: off, onclick: () => p.release(o).catch(fail) }, 'Release'),
        h('button', { class: 'icon-button', title: 'Take off this list without releasing', 'aria-label': `Take ${o.point} off the list`, onclick: () => p.forget(o) }, icon('close')))),
      p.overrides.length > 1 ? h('button', { class: 'primary', disabled: off, onclick: async () => { try { for (const o of [...p.overrides]) await p.release(o); } catch (e) { fail(e); } } }, 'Release all') : '');
  }

  // ---------------------------------------------------------------- watch

  private addWatch() {
    const point = this.add.value.trim();
    if (!point || this.p.watched.some((w) => w.point === point)) return;
    this.p.watched = [...this.p.watched, { point, rows: [] }];
    this.add.value = '';
    this.p.watch(true);
  }

  private drawWatch() {
    const p = this.p;
    this.start.textContent = p.watching ? 'Stop' : 'Start';
    this.start.disabled = !p.watched.length;
    this.watchNote.textContent = p.note || (!p.watched.length ? 'Add a point to see its value here. It is read while the panel waits at its main menu or Point menu, and stays out of the terminal and the log.' : '');
    this.watchNote.hidden = !this.watchNote.textContent;
    this.watchList.replaceChildren(...p.watched.flatMap((w, i) => {
      const remove = () => h('button', { class: 'icon-button', 'aria-label': `Stop watching ${w.point}`, title: 'Remove', onclick: () => { p.watched = p.watched.filter((x) => x !== w); if (!p.watched.length) p.watch(false); this.update(); this.s.savePanel(); } }, icon('close'));
      if (!w.rows.length) return [h('div', { class: 'item' }, h('div', { class: 'what' }, h('span', { class: 'point' }, w.point), h('small', { class: w.error ? 'problem' : '' }, w.error ?? (p.watching ? 'Waiting' : 'Not read yet'))), remove())];
      return w.rows.map((r, n) => {
        const fresh = Date.now() - r.changed < 1500;
        return h('div', { class: 'item', 'data-watch': String(i) },
          h('div', { class: 'what' }, h('span', { class: 'point', title: r.description }, r.point),
            h('span', { class: `value${fresh ? ' fresh' : ''}` }, r.value),
            h('small', {}, h('span', { class: statusColor(r.status) }, statusWords(r.status)), r.priority === 'NONE' ? '' : ` · ${r.priority}`)),
          spark(r.history), n === 0 ? remove() : h('span', { class: 'icon-button' }));
      });
    }));
  }

  // ---------------------------------------------------------------- checkout

  private drawChecks() {
    const p = this.p;
    const list = p.checks;
    if (!list.length) {
      this.checkBox.replaceChildren(h('p', { class: 'hint' }, 'Work down a list of points, mark each one, and save the results as a CSV.'), h('button', { class: 'primary', onclick: () => this.load() }, 'Add points'));
      return;
    }
    this.at = Math.max(0, Math.min(this.at, list.length - 1));
    const c = list[this.at];
    const done = list.filter((x) => x.result).length;
    const bad = list.filter((x) => x.result === 'fail').length;
    const note = h('input', { type: 'text', value: c.note, placeholder: 'Note', 'aria-label': 'Note', oninput: () => { c.note = note.value; this.s.savePanel(); } });
    const rows = h('div', { class: 'list' }, ...list.map((x, i) => h('button', { class: `item pick${i === this.at ? ' on' : ''}`, onclick: () => { this.at = i; this.drawChecks(); } },
      h('span', { class: `mark ${x.result}`, 'aria-label': x.result || 'Not checked' }, x.result === 'pass' ? '✓' : x.result === 'fail' ? '✗' : ''), h('span', { class: 'point' }, x.point), h('small', {}, x.value))));
    this.checkBox.replaceChildren(
      h('div', { class: 'now' }, h('span', { class: 'point' }, c.point), h('small', {}, c.description),
        h('div', { class: 'line' }, h('span', { class: 'value' }, c.value || '–'), h('small', { class: statusColor(c.status) }, statusWords(c.status)), h('small', {}, c.priority && c.priority !== 'NONE' ? c.priority : ''), h('span', { class: 'gap' }),
          h('button', { class: 'quiet', disabled: this.reading, onclick: () => void this.readNow(c, true) }, 'Read')),
        note,
        h('div', { class: 'line' }, h('button', { class: 'quiet pass', disabled: this.reading, onclick: () => void this.mark(c, 'pass') }, 'Pass'), h('button', { class: 'quiet fail', disabled: this.reading, onclick: () => void this.mark(c, 'fail') }, 'Fail'))),
      h('p', { class: 'hint' }, `${done} of ${list.length} checked${bad ? `, ${bad} failed` : ''}`), rows,
      h('div', { class: 'line' }, h('button', { class: 'quiet', onclick: () => void this.save() }, 'Save CSV'), h('button', { class: 'quiet', onclick: () => this.load() }, 'Add points'), h('span', { class: 'gap' }),
        h('button', { class: 'danger', onclick: () => { const before = p.checks; p.checks = []; this.changed(); toast('Checkout cleared', { action: 'Undo', run: () => { p.checks = before; this.changed(); } }); } }, 'Clear')));
    rows.children[this.at]?.scrollIntoView({ block: 'nearest' });
  }

  private changed() { this.s.savePanel(); this.drawChecks(); this.update(); }

  private async readNow(c: Check, say: boolean): Promise<boolean> {
    this.reading = true;
    this.drawChecks();
    try {
      const r = (await this.p.read(c.point)).find((x) => x.point.toLowerCase() === c.point.toLowerCase());
      if (!r) throw new Error(`The panel has no point named ${c.point}`);
      Object.assign(c, { value: r.value, status: r.status, priority: r.priority, description: c.description || r.description });
      return true;
    } catch (e) {
      if (say) fail(e);
      return false;
    } finally {
      this.reading = false;
      this.changed();
    }
  }

  /** Reads the value once more, so that the record shows what it was when it was checked. */
  private async mark(c: Check, result: 'pass' | 'fail') {
    if (!(await this.readNow(c, false))) {
      Object.assign(c, { value: '', status: '', priority: '' });
      toast(`Marked ${c.point} without a value, since it couldn't be read`);
    }
    c.result = result;
    c.at = Date.now();
    const next = this.p.checks.findIndex((x, i) => i > this.at && !x.result);
    if (next >= 0) this.at = next;
    this.changed();
  }

  private async save() {
    const rows = this.p.checks.map((c) => [c.point, c.description, c.result === 'pass' ? 'Pass' : c.result === 'fail' ? 'Fail' : 'Not checked', c.value, statusWords(c.status), c.priority, c.note, c.at ? stamp(c.at) : '']);
    const name = `checkout_${this.s.name.replace(/[^\w.-]+/g, '_')}_${stamp(Date.now()).slice(0, 10)}.csv`;
    try {
      if (await invoke('save_csv', { name, text: csv([['Point', 'Description', 'Result', 'Value', 'Status', 'Priority', 'Note', 'Checked at'], ...rows]) })) toast(`Saved ${points(rows.length)}`);
    } catch (e) { fail(e); }
  }

  private load() {
    const text = h('textarea', { class: 'mono', rows: 9, spellcheck: false, placeholder: 'BLD990.AHU01.SAT\nBLD990.AHU01.MAD', 'aria-label': 'Points, one on each line' });
    const pattern = h('input', { type: 'text', placeholder: 'BLD990.AHU01*', spellcheck: false, 'aria-label': 'Name or wildcard' });
    const problem = h('p', { class: 'problem', role: 'alert' });
    const read = h('button', { type: 'button', class: 'quiet', onclick: async () => {
      read.disabled = true;
      problem.textContent = '';
      try {
        const rows = await this.p.read(pattern.value.trim());
        if (!rows.length) throw new Error('The panel listed no points for that');
        text.value = [text.value.trim(), ...rows.map((r) => `${r.point}\t${r.description}`)].filter(Boolean).join('\n');
      } catch (e) { problem.textContent = (e as Error).message; }
      read.disabled = false;
    } }, 'Read');
    const form = h('form', { onsubmit: (e: Event) => {
      e.preventDefault();
      const have = new Set(this.p.checks.map((c) => c.point));
      const add = parseList(text.value).filter((x) => !have.has(x.point));
      if (!add.length) { problem.textContent = 'Add at least one new point'; return; }
      this.p.checks = [...this.p.checks, ...add.map((x) => ({ ...x, result: '' as const, value: '', status: '', priority: '', note: '', at: 0 }))];
      d.close();
      this.changed();
    } }, h('h2', {}, 'Points to check'),
      h('div', { class: 'field' }, h('span', {}, 'Read them from the panel'), h('div', { class: 'line' }, pattern, read), h('small', {}, 'A name or wildcard. Empty reads every point, which can take a while.')),
      h('label', { class: 'field' }, h('span', {}, 'Or paste a list'), text, h('small', {}, 'One on each line, or name and description columns from a spreadsheet')),
      problem,
      h('div', { class: 'buttons' }, h('span', { class: 'gap' }), h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, 'Cancel'), h('button', { type: 'submit', class: 'primary' }, 'Add points')));
    const d = dialog('sheet', 'Points to check', () => {}, form);
    pattern.focus();
  }
}
