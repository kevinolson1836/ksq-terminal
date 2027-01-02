import { invoke } from './backend';
import type { Host } from './config';
import { dialog, h } from './dom';

export interface Log { path: string; started: string; size: number }
const FEW = 10;

const day = (s: string) => new Date(`${s.slice(0, 10)}T12:00`).toLocaleDateString([], { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
const time = (s: string) => new Date(s.replace(' ', 'T')).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Logs from one day to another, both included. Dates are like 2026-12-31, and an empty one sets no limit. */
export const between = (logs: Log[], from: string, to: string): Log[] =>
  logs.filter((l) => (!from || l.started.slice(0, 10) >= from) && (!to || l.started.slice(0, 10) <= to));

/** What a log's second line says for this host, or nothing for a serial port, which goes from device to device. */
export const logAddress = (x: Host) => (x.type === 'serial' ? '' : `${x.host}:${x.port || (x.type === 'telnet' ? 23 : 22)}`);

export async function logsDialog(x: Host, o: { logDir: string; show(path: string): void; done(): void }) {
  const logs = await invoke<Log[]>('host_logs', { logDir: o.logDir, name: x.name, address: logAddress(x) });
  let all = false;
  const date = (label: string) => h('input', { type: 'date', 'aria-label': label, placeholder: '2026-12-31', oninput: () => draw() });
  const from = date('From');
  const to = date('To');
  const clear = h('button', { class: 'link', onclick: () => { from.value = to.value = ''; draw(); } }, 'Clear dates');
  const list = h('div', { class: 'logs' });
  const foot = h('div', { class: 'buttons' });
  // Where the system has no date field this is plain text, so half a date sets no limit yet.
  const value = (i: HTMLInputElement) => (/^\d{4}-\d\d-\d\d$/.test(i.value) ? i.value : '');
  function draw() {
    const dated = !!(value(from) || value(to));
    const match = between(logs, value(from), value(to));
    const shown = all || dated ? match : match.slice(0, FEW);
    clear.hidden = !from.value && !to.value;
    list.replaceChildren(...shown.map((l) => h('button', { class: 'log-row', title: l.path, onclick: () => o.show(l.path) }, h('span', {}, day(l.started)), h('span', {}, time(l.started)), h('small', {}, size(l.size)))),
      ...(shown.length ? [] : [h('p', { class: 'note' }, logs.length ? 'No logs on those dates.' : `No logs for ${x.name} yet.`)]));
    const many = shown.length > 20;
    foot.replaceChildren(
      h('small', {}, shown.length < match.length ? `Last ${shown.length} of ${match.length}` : `${match.length} log${match.length === 1 ? '' : 's'}`),
      shown.length < match.length ? h('button', { class: 'link', onclick: () => { all = true; draw(); } }, `Show all ${match.length}`) : '',
      all && !dated && logs.length > FEW ? h('button', { class: 'link', onclick: () => { all = false; draw(); } }, `Show the last ${FEW}`) : '',
      h('span', { class: 'gap' }),
      shown.length > 1 ? h('button', { class: 'quiet', disabled: many, title: many ? 'Pick dates to get to 20 or fewer' : '', onclick: () => shown.forEach((l) => o.show(l.path)) }, `Open these ${shown.length}`) : '',
      h('button', { class: 'primary', onclick: () => d.close() }, 'Done'));
  }
  const d = dialog('sheet', `Logs of ${x.name}`, o.done, h('div', { class: 'sheet-in' }, h('h2', {}, `Logs of ${x.name}`),
    h('div', { class: 'line' }, h('label', { class: 'line' }, 'From', from), h('label', { class: 'line' }, 'to', to), clear), list, foot));
  draw();
  (list.querySelector('button') ?? foot.querySelector('button'))?.focus();
}
