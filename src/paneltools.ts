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

const HOW = 'To release one, type P, O, R, then the point name and its priority. It leaves this list when the panel confirms it.';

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

/** A reading this old, in ms, no longer counts for a check. */
const RECENT = 60000;

type Page = 'overrides' | 'watch' | 'checkout';

export class Tools {
  readonly el = h('div', { class: 'tools-in' });
  private page: Page = 'overrides';
  private nav = h('div', { class: 'tools-nav', role: 'tablist' });
  private pages: Record<Page, HTMLElement>;
  private overrides = h('div', { class: 'list' });
  private watchList = h('div', { class: 'list' });
  private watchNote = h('p', { class: 'hint' });
  private checkBox = h('div', { class: 'check-page' });
  private at = 0;
  private now = h('div', { class: 'reading' });
  private clockTimer = 0;

  constructor(private s: Session) {
    this.pages = {
      overrides: this.overrides,
      watch: h('div', { class: 'col' }, this.watchNote, this.watchList),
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
    if (this.page === 'checkout') this.drawReading();
  }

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
    this.watchList.replaceChildren(...p.watched.map((r) => h('div', { class: 'item' },
      h('div', { class: 'what' }, h('span', { class: 'point', title: r.description }, r.point),
        h('span', { class: `value${p.live && r.changed === p.passAt ? ' fresh' : ''}` }, r.value),
        h('small', {}, h('span', { class: statusColor(r.status) }, statusWords(r.status)), r.priority === 'NONE' ? '' : ` · ${r.priority}`)),
      spark(r.history))));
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
        this.now,
        note,
        h('div', { class: 'line' }, h('button', { class: 'quiet pass', onclick: () => this.mark(c, 'pass') }, 'Pass'), h('button', { class: 'quiet fail', onclick: () => this.mark(c, 'fail') }, 'Fail'))),
      h('p', { class: 'hint' }, `${done} of ${list.length} checked${bad ? `, ${bad} failed` : ''}`), rows,
      h('div', { class: 'line' }, h('button', { class: 'quiet', onclick: () => void this.save() }, 'Save CSV'), h('button', { class: 'quiet', onclick: () => this.load() }, 'Add points'), h('span', { class: 'gap' }),
        h('button', { class: 'danger', onclick: () => { const before = p.checks; p.checks = []; this.changed(); toast('Checkout cleared', { action: 'Undo', run: () => { p.checks = before; this.changed(); } }); } }, 'Clear')));
    this.drawReading();
    rows.children[this.at]?.scrollIntoView({ block: 'nearest' });
  }

  private changed() { this.s.savePanel(); this.drawChecks(); this.update(); }

  /** The newest value that the panel has printed for the point being checked. */
  private drawReading() {
    clearTimeout(this.clockTimer);
    const c = this.p.checks[this.at];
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
    const problem = h('p', { class: 'problem', role: 'alert' });
    const listed = this.p.listed;
    const use = h('button', { type: 'button', class: 'quiet', disabled: !listed.length, onclick: () => {
      text.value = [text.value.trim(), ...listed.map((r) => `${r.point}\t${r.description}`)].filter(Boolean).join('\n');
      use.disabled = true;
    } }, listed.length ? `Use the last report (${points(listed.length)})` : 'Use the last report');
    const form = h('form', { onsubmit: (e: Event) => {
      e.preventDefault();
      const have = new Set(this.p.checks.map((c) => c.point));
      const add = parseList(text.value).filter((x) => !have.has(x.point));
      if (!add.length) { problem.textContent = 'Add at least one new point'; return; }
      this.p.checks = [...this.p.checks, ...add.map((x) => ({ ...x, result: '' as const, value: '', status: '', priority: '', note: '', at: 0 }))];
      d.close();
      this.changed();
    } }, h('h2', {}, 'Points to check'),
      h('div', { class: 'field' }, use, h('small', {}, 'To list points, type P, L and a name or wildcard in the terminal first, like BLD990.AHU01*')),
      h('label', { class: 'field' }, h('span', {}, 'Or paste a list'), text, h('small', {}, 'One on each line, or name and description columns from a spreadsheet')),
      problem,
      h('div', { class: 'buttons' }, h('span', { class: 'gap' }), h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, 'Cancel'), h('button', { type: 'submit', class: 'primary' }, 'Add points')));
    const d = dialog('sheet', 'Points to check', () => {}, form);
    (listed.length ? use : text).focus();
  }
}
