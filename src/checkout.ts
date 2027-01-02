/** Checkouts that are kept between sessions, and what the panel's own reports say about it. */
import { invoke } from './backend';
import { statusWords, type Check } from './panel';

export interface Info { title: string; at: number; lines: string[] }
export interface Checkout {
  id: string;
  /** From the panel: its node name and device instance number. Empty until they have been printed. */
  name: string;
  instance: string;
  /** What to call it until the panel's name is known. */
  label: string;
  started: number;
  updated: number;
  points: Check[];
  info: Info[];
}

/** The reports worth having, and the keys that print them. From the APOGEE BACnet field panel manual (125-3020). */
export const WANTED = [
  { name: 'Panel configuration', keys: 'S, H, F, D', has: 'name, IP, MAC, firmware, FLN', is: /^field panel configuration report/i },
  { name: 'Ethernet setup', keys: 'S, H, E, S, D', has: 'IP settings, DNS, BACnet', is: /^ethernet setup report/i },
  { name: 'Device settings', keys: 'S, H, F, C, V, D', has: 'location, description, COV', is: /^bacnet device report/i },
  { name: 'Field panel log', keys: 'S, H, F, L', has: 'panels on the network', is: /^field panel log report/i },
  { name: 'FLN devices', keys: 'A, N, T, L', has: 'TECs and their addresses', is: /^tec log report/i },
  { name: 'MS/TP devices', keys: 'A, N, M, L', has: 'devices on the MS/TP FLN', is: /^ms-?\/?tp.*report/i },
  { name: 'Node names', keys: 'S, H, N, D', has: 'panel names and BACnet addresses', is: /^node name table report/i },
];
/** What is still worth printing. A panel has TECs or MS/TP devices on its FLN, not both. */
export function wanted(info: Info[]) {
  const fln = fact(info, /^fln type$/i);
  return WANTED.filter((w) => info.some((i) => w.is.test(i.title)) || !((w.name === 'MS/TP devices' && /^p1$/i.test(fln)) || (w.name === 'FLN devices' && /^ms/i.test(fln))));
}
const order = (t: string) => { const i = WANTED.findIndex((w) => w.is.test(t)); return i < 0 ? WANTED.length : i; };

/** A report's title without the date and time around it, or nothing when it isn't about the panel itself. */
export function reportTitle(line: string): string | undefined {
  // Every report starts like "01/01/2027 FRI    DB File Report    20:22". Not all of them have "report" in the title.
  const framed = line.match(/^\s*\d\d\/\d\d\/\d{4}\s+[A-Z]{3}\s+(\S.*?)\s+\d\d:\d\d\s*$/)?.[1];
  const t = (framed ?? line).replace(/\s+/g, ' ').trim();
  if ((!framed && !/\breport$/i.test(t)) || t.length > 60 || /^end of/i.test(t) || /[:?>]/.test(t)) return undefined;
  if (/^point\b|\b(trend|alarm|ppcl|schedule|totali[sz]|calendar|event|message|user|state text)/i.test(t)) return undefined;
  return t;
}

/** Type and address of each point in a point definition report. */
export function definitions(lines: string[]): { point: string; kind: string; address: string }[] {
  const out: { point: string; kind: string; address: string }[] = [];
  for (const l of lines) {
    const m = l.match(/^\s*(Point system name|Point type|Point address)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    const label = m[1].toLowerCase();
    if (label === 'point system name') out.push({ point: m[2], kind: '', address: '' });
    else if (out.length) out[out.length - 1][label === 'point type' ? 'kind' : 'address'] = m[2].replace(/\s+/g, ' ');
  }
  return out.filter((d) => d.point);
}

const tidy = (v: string) => v.trim().replace(/\b\d{1,3}\. *\d{1,3}\. *\d{1,3}\. *\d{1,3}\b/g, (ip) => ip.replace(/ /g, ''));

/** Values far apart are columns of their own, as in "115200 bps           Alarm      Report". */
const cols = (v: string) => v.split(/\s{5,}/).map((c) => c.replace(/\s+/g, ' '));

/** "Label : value" lines as pairs, table lines as cells, and headings as one cell. */
export function infoRows(lines: string[]): string[][] {
  return lines.flatMap((l) => {
    const t = l.trim();
    if (!t || /^[-=_ ]+$/.test(t) || /^<"?\d+"? to /.test(t)) return [];
    const pair = t.match(/^([^:]{2,50}?)\s*:(?:\s+(.*))?$/);
    if (pair && !/^\d+$/.test(pair[1])) return [[pair[1].replace(/\s+/g, ' '), ...cols(tidy(pair[2] ?? ''))]];
    const panel = t.match(/^(>?)\s*(\d+)\s+(\S+)\s+(\S.*)$/);
    if (panel) return [[panel[2] + (panel[1] ? ' (this panel)' : ''), panel[3], ...panel[4].split(/\s{2,}/)]];
    const cells = t.split(/\s{2,}/);
    if (cells.length > 1) return [cells];
    return [/^[A-Z<][\w<> ]{2,38}$/.test(t) ? [t] : [t, '']];
  });
}

/** The first value with a label, looking through the most telling report first. */
export function fact(info: Info[], label: RegExp): string {
  for (const i of [...info].sort((a, b) => order(a.title) - order(b.title))) {
    const r = infoRows(i.lines).find((x) => x.length > 1 && label.test(x[0]) && x[1]);
    if (r) return r[1];
  }
  return '';
}
export const nodeName = (info: Info[]) => fact(info, /^node name$/i);
export const instanceOf = (info: Info[]) => fact(info, /^device instance number$/i);

export const facts = (info: Info[]): [string, string][] => ([
  ['IP address', /^ip address$/i], ['Netmask', /^netmask$/i], ['Gateway', /^gateway address$/i], ['MAC address', /^mac address$/i], ['Firmware', /^firmware revision$/i],
  ['Site', /^site name$/i], ['BLN', /^bln name$/i], ['Location', /^device location$/i], ['FLN type', /^fln type$/i], ['FLN baud rate', /^((mstp fln|fln1) baud rate|fln #1)$/i], ['MS/TP ALN baud rate', /^mstp aln baud rate$/i], ['Battery', /^battery status$/i], ['Link', /^link status$/i], ['Last backup', /^last saved$/i], ['Autosave', /^autosave$/i],
] as [string, RegExp][]).map(([n, re]) => [n, fact(info, re)] as [string, string]).filter(([, v]) => v);

/** FLN devices as table rows, with the column names first. Lines in an unknown form are kept whole. */
export function devices(info: Info[]): string[][] {
  const log = info.find((i) => WANTED[4].is.test(i.title));
  if (!log) return [];
  const out: string[][] = [];
  let before = '';
  for (const l of log.lines) {
    const t = l.trim();
    const m = t.match(/^(.*?)\s*\((.*)\)\s+(\d+)\s+((?:[-*]\w+[-*])+)\s+(.+?)\s+((?:[-*]\w+[-*])+)$/);
    if (m) out.push([m[1] || before, m[2].trim(), m[3], statusWords(m[4]), m[5], statusWords(m[6])]);
    before = /^\S+$/.test(t) && !m ? t : '';
  }
  return out.length ? [['Device', 'Description', 'Application', 'Application status', 'FLN and address', 'Device status'], ...out] : [];
}

/** Takes points out, and returns a way to put them back where they were. */
export function takeOut(c: Checkout, out: Check[]): () => void {
  const was = c.points.map((p, i) => ({ p, i })).filter((x) => out.includes(x.p));
  c.points = c.points.filter((p) => !out.includes(p));
  return () => { for (const { p, i } of was) if (!c.points.includes(p)) c.points.splice(i, 0, p); };
}
/** Makes points unchecked again. Their notes stay. Returns a way to undo it. */
export function reset(list: Check[]): () => void {
  const was = list.map((p) => ({ p, old: { ...p } }));
  for (const p of list) Object.assign(p, { result: '', value: '', status: '', priority: '', at: 0 });
  return () => { for (const { p, old } of was) Object.assign(p, { result: old.result, value: old.value, status: old.status, priority: old.priority, at: old.at }); };
}

export const title = (c: Pick<Checkout, 'name' | 'instance' | 'label'>) => [c.name || c.label, c.instance].filter(Boolean).join(' · ');
export const progress = (c: Checkout) => ({ done: c.points.filter((p) => p.result).length, bad: c.points.filter((p) => p.result === 'fail').length, all: c.points.length });

const local = (at: number) => { const d = new Date(at); return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19); };
const safe = (s: string) => s.replace(/[^\p{L}\p{N}.-]+/gu, '_').replace(/^[_.]+|[_.]+$/g, '');
/** Like "Checkout_MOD220-55_13778_2027-01-01.xlsx". */
export const fileName = (c: Checkout, now = Date.now()) => `${['Checkout', safe(c.name || c.label), safe(c.instance), local(now).slice(0, 10)].filter(Boolean).join('_')}.xlsx`;

/** Everything that goes into the Excel file. */
export function book(c: Checkout) {
  const day = (at: number) => local(at).slice(0, 10);
  const info = [...c.info].sort((a, b) => order(a.title) - order(b.title));
  const table = devices(info);
  return {
    title: `Checkout of ${c.name || c.label}`,
    facts: ([['Panel', c.name || c.label], ['Instance number', c.instance], ...facts(info).slice(0, 1), ['Started', day(c.started)], ['Last change', day(c.updated)]] as [string, string][]).filter(([, v]) => v),
    points: c.points.map((p) => {
      const n = p.value.match(/^(-?\d+(?:\.\d+)?)(?:\s+(.+))?$/);
      return {
        point: p.point, description: p.description, result: p.result === 'pass' ? 'Pass' : p.result === 'fail' ? 'Fail' : 'Not checked', value: n ? n[1] : p.value, units: n?.[2] ?? '',
        status: statusWords(p.status), priority: p.priority, note: p.note, at: p.at ? local(p.at) : '', kind: p.kind ?? '', address: p.address ?? '',
      };
    }),
    info: [
      ...(info.length ? [{ title: 'Panel', note: '', rows: [['Name', c.name], ['Instance number', c.instance], ...facts(info)].filter(([, v]) => v) }] : []),
      ...info.filter((i) => !(table.length && WANTED[4].is.test(i.title))).map((i) => ({ title: i.title, note: `Read ${local(i.at).slice(0, 16).replace('T', ' ')}`, rows: infoRows(i.lines) })),
    ],
    devices: table,
  };
}

// ---------------------------------------------------------------- storage

/** All saved checkouts. Two tabs with the same one share the same object, so neither overwrites the other. */
export const saved: Checkout[] = [];

export async function loadSaved(): Promise<string[]> {
  const r = await invoke<{ checkouts: Partial<Checkout>[]; notices: string[] }>('load_checkouts');
  saved.push(...r.checkouts.filter((c) => typeof c.id === 'string' && Array.isArray(c.points)).map((c) => ({ name: '', instance: '', label: 'Panel', started: 0, updated: 0, ...c, points: c.points!, info: c.info ?? [], id: c.id! })));
  return r.notices;
}

const waiting = new Map<string, ReturnType<typeof setTimeout>>();
const write = (c: Checkout) => { clearTimeout(waiting.get(c.id)); waiting.delete(c.id); return invoke('save_checkout', { id: c.id, value: c }); };

export function keep(c: Checkout, failed: (e: unknown) => void) {
  c.updated = Date.now();
  if (!saved.includes(c)) saved.push(c);
  clearTimeout(waiting.get(c.id));
  waiting.set(c.id, setTimeout(() => void write(c).catch(failed), 250));
}

/** Writes whatever is still waiting, before the window closes. */
export const flush = () => Promise.allSettled(saved.filter((c) => waiting.has(c.id)).map(write));

export function start(label: string, name = '', instance = '', info: Info[] = []): Checkout {
  const now = Date.now();
  return { id: crypto.randomUUID(), name, instance, label, started: now, updated: now, points: [], info: [...info] };
}

/** Takes one off the list, and returns a way to put it back. */
export async function remove(c: Checkout): Promise<() => void> {
  clearTimeout(waiting.get(c.id));
  waiting.delete(c.id);
  const at = saved.indexOf(c);
  if (at >= 0) saved.splice(at, 1);
  await invoke('delete_checkout', { id: c.id }).catch(() => {});
  return () => { saved.push(c); void write(c); };
}

/** Saved checkouts that can belong to this panel. Instance numbers repeat from site to site, so a known name has to match too. */
export const matching = (instance: string, name: string, from = saved) =>
  from.filter((c) => instance && c.instance === instance && (!name || !c.name || c.name.toLowerCase() === name.toLowerCase()));

/** Adds a report, in place of an older one with the same title. */
export const withInfo = (info: Info[], i: Info) => [...info.filter((x) => x.title.toLowerCase() !== i.title.toLowerCase()), i];
