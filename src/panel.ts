/**
 * Reads the menu-driven HMI of Siemens PXC and MEC/MBC field panels, over any connection.
 * Prompts and reports follow the APOGEE BACnet ALN Field Panel User's Manual (125-3020).
 * Menu letters come from the menu that the panel prints, since menus differ with firmware and access level.
 */

import { definitions, instanceOf, nodeName, reportTitle, withInfo, type Info } from './checkout';

export interface Row { point: string; description: string; value: string; status: string; priority: string }
export interface Override { point: string; value: string; slot?: number; at: number }
export type Watched = Row & { history: number[]; /** What the panel printed for each number in the history, and when. */ readings: Reading[]; changed: number }
export interface Reading { text: string; at: number }
export interface Check { point: string; description: string; result: '' | 'pass' | 'fail'; value: string; status: string; priority: string; note: string; at: number; kind?: string; address?: string; /** Type and address were entered by hand. */ own?: boolean }

const STATUS = String.raw`(?:[-*][A-Z0-9]{1,5}[-*])+`;
const ROW = new RegExp(String.raw`^(.*?)\s+(${STATUS})\s+(NONE|PDL|EMER|SMOKE|OPER|BN\d{1,2})$`);

/** Turns output into lines, and keeps the prompt that the panel is waiting at. */
export class Reader {
  /** Characters read so far. */
  total = 0;
  private line: string[] = [];
  private pos = 0;
  private esc = 0;
  private ask = '';
  private askAt = -1;

  feed(text: string): string[] {
    const done: string[] = [];
    for (const c of text) {
      this.total++;
      if (this.esc) {
        if (this.esc === 1) this.esc = c === '[' ? 2 : 0;
        else if (c >= '@' && c <= '~') {
          if (c === 'K') this.line.length = Math.min(this.line.length, this.pos);
          // A screen that is redrawn in place moves the cursor instead of ending lines.
          if ((c === 'H' || c === 'f' || c === 'J') && this.line.length) { done.push(this.line.join('').trimEnd()); this.line = []; this.pos = 0; }
          if (c === 'D') this.pos = Math.max(0, this.pos - 1);
          this.esc = 0;
        }
        continue;
      }
      if (c === '\x1b') this.esc = 1;
      else if (c === '\n') {
        const l = this.line.join('').trimEnd();
        done.push(l);
        // A long menu runs over two lines, so an unfinished prompt goes on.
        if (this.askAt >= 0) this.ask = this.ask.length < 400 ? `${this.ask}${l} ` : '';
        this.line = [];
        this.pos = 0;
      } else if (c === '\r') this.pos = 0;
      else if (c === '\b') this.pos = Math.max(0, this.pos - 1);
      else if (c >= ' ' && c !== '\x7f') {
        if (c === '>' && !this.line.slice(0, this.pos).join('').trim()) {
          this.ask = '';
          this.askAt = this.total;
        }
        this.line[this.pos++] = c;
        if (this.line.length > 2000) { this.line = []; this.pos = 0; }
      }
    }
    return done;
  }

  /** The text of the newest prompt up to the cursor, if it began after `since`. */
  prompt(since = 0): string {
    if (this.askAt < since || this.askAt < 0) return '';
    return (this.ask + this.line.slice(0, this.pos).join('')).replace(/^\s*>/, '').replace(/\s+/g, ' ').trimStart();
  }

  /** The choices when the panel waits at a menu, as word in small letters to key. */
  menu(since = 0): Map<string, string> | undefined {
    const m = this.prompt(since).match(/^([A-Za-z_][\w]*(?:, ?[A-Za-z_]\w*)*)\s*\?\s*[-_]?\s*$/);
    if (!m || !m[1].includes(',')) return undefined;
    return new Map(m[1].split(/,\s*/).map((w) => [w.toLowerCase(), (w.match(/[A-Z]/) ?? [w[0].toUpperCase()])[0]]));
  }

  /** The line that isn't finished yet. */
  get open() { return this.line.join(''); }
}

/** Reads point report lines. A long name or an FLN subpoint puts one point on two lines. */
export class Report {
  rows: Row[] = [];
  private before = '';
  private named?: { point: string; description: string };

  line(text: string) {
    const t = text.trim();
    const m = t.match(ROW);
    const named = this.named;
    this.named = undefined;
    if (!m) {
      // A name that leaves no room has its value on the next line, under the value column.
      const alone = t.match(/^(\S+)\s+\(([^()]*)\)$/);
      if (alone) this.named = { point: alone[1], description: alone[2].trim() };
      this.before = /^[^\s()>]+(?: [^\s()>]+)*$/.test(t) && !/^End of report/i.test(t) ? t : '';
      return;
    }
    if (named && /^\s{20}/.test(text)) {
      this.rows.push({ ...named, value: m[1].trim(), status: m[2], priority: m[3] });
      this.before = '';
      return;
    }
    const bare = m[1].match(/^(.*?\S)\s{2,}(\S.*)$/);
    const left = m[1].match(/^(.*?)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s+(.*)$/);
    let point = left ? left[1] : bare ? bare[1] : m[1].replace(/\s+\S+$/, '');
    if (!point || point.startsWith(':')) point = this.before + point;
    const value = (left ? left[3] : bare ? bare[2] : m[1].match(/\S+$/)?.[0] ?? '').trim().replace(/^\((.*)\)$/, '$1');
    this.rows.push({ point, description: left?.[2].trim() ?? '', value, status: m[2], priority: m[3] });
    this.before = '';
  }
}

const NAMES: [RegExp, string][] = [
  [/^\*ACK\*/, 'Acknowledged alarm'], [/^\*AC\*/, 'Alarm by command'], [/^\*A(\d?)\*/, 'Alarm'], [/^\*A\d?P\*/, 'Alarm, Proofing'], [/^\*PF\*/, 'Proofing, Failed'], [/^\*F\*/, 'Failed'], [/^\*ODSB\*/, 'Alarm disabled by operator'],
  [/^\*PDSB\*/, 'Alarm disabled by program'], [/^\*P\*/, 'Proofing'], [/^\*HAND\*/, 'Hand'], [/^\*T\*/, 'Trouble'], [/^[-*][O0][-*]/, 'Out of service'], [/^-N-/, 'Normal'],
];
/** "*A*-O-" as "Alarm, Out of service". A spreadsheet would take the codes for formulas. */
export function statusWords(code: string): string {
  return (code.match(/[-*][A-Z0-9]{1,5}[-*]/g) ?? []).map((c) => NAMES.find(([re]) => re.test(c))?.[1] ?? c.slice(1, -1)).join(', ');
}
export const statusColor = (code: string): string =>
  /\*(A\d?P?|AC|P?F|T)\*/.test(code) ? 'red' : code === '-N-' || !code ? '' : 'yellow';

/** Points from a pasted list: one on each line, or name and description from two spreadsheet columns. */
export function parseList(text: string): { point: string; description: string }[] {
  const seen = new Set<string>();
  return text.split(/\r?\n/).flatMap((l) => {
    const [a, ...rest] = (l.includes('\t') ? l.split('\t') : l.split(',')).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
    if (!a || /^(point|point name|name)$/i.test(a) || seen.has(a)) return [];
    seen.add(a);
    return [{ point: a, description: rest[0] ?? '' }];
  });
}

/** How much of some serial input is readable text, from 0 to 1. */
export function readable(bytes: Uint8Array): number {
  if (bytes.length < 4) return 0;
  const text = String.fromCharCode(...bytes.subarray(0, 4000));
  const good = bytes.subarray(0, 4000).filter((b) => (b >= 32 && b < 127) || b === 13 || b === 10 || b === 8 || b === 9 || b === 27).length / text.length;
  // A wrong speed can give a few plain characters by luck, but hardly ever a word.
  return /[A-Za-z]{3}/.test(text) ? good : good * 0.5;
}
/** Most likely first. */
export const SPEEDS = [115200, 9600, 38400, 19200, 57600, 4800, 2400, 1200];

/** The point monitor draws every four seconds or so, so longer than this means that it has stopped or is paused. */
const QUIET = 15000;
const HISTORY = 450; // about half an hour

/**
 * Follows a panel by what it prints, and never sends it anything: this class has no way to.
 * For live values, the person starts the panel's own point monitor with P, M, S.
 */
export class Panel {
  readonly reader = new Reader();
  /** True once the panel's menu has been seen. */
  found = false;
  overrides: Override[] = [];
  /** Who the panel says it is. The number comes with the logon, and the name with its reports. */
  instance = '';
  name = '';
  /** Type and address of each point, from point definition reports. */
  defined = new Map<string, { point: string; kind: string; address: string }>();
  private defining?: string[];
  /** The panel's reports about itself, since the logon. */
  info: Info[] = [];
  /** The points in the newest pass of the point monitor. */
  watched: Watched[] = [];
  monitoring = false;
  /** When the monitor last drew. */
  passAt = 0;
  /** The newest reading of each point, from any report. */
  seen = new Map<string, Row & { at: number }>();
  /** The rows of the last whole point log or other report. */
  listed: Row[] = [];
  private rows = new Report();
  private history = new Map<string, (Reading & { n: number })[]>();
  private slot?: number;
  private last = '';
  private late?: ReturnType<typeof setTimeout>;

  private report?: Info;

  constructor(private changed: () => void, private events: { logon?(): void; logoff?(): void; info?(i: Info): void; other?(instance: string): void } = {}) {}

  feed(text: string) {
    for (const l of this.reader.feed(text)) {
      if (/^\s*>/.test(l) || /report cancell?ed/i.test(l)) this.reportOver();
      const n = this.rows.rows.length;
      this.rows.line(l);
      if (this.rows.rows.length > n) {
        const r = this.rows.rows[n];
        this.seen.set(r.point.toLowerCase(), { ...r, at: Date.now() });
      }
      if (/^\s*Delaying/i.test(l)) this.pass();
      this.identify(l);
      this.capture(l);
      this.track(l);
    }
    // The monitor waits after this word, which may come without a line break.
    if (/^\s*Delaying\.\.\./i.test(this.reader.open)) this.pass();
    if (this.reader.menu()) { this.reportOver(); this.captured(); }
    if (!this.found && /\b(Point, Application, Time|Time, Message, Cancel, Hello)\b/.test(this.reader.prompt())) {
      this.found = true;
      this.changed();
    }
  }

  /** "Logged on successfully Field panel <13933>", which can run over two lines. */
  private identify(l: string) {
    if (/logged off successfully/i.test(l)) this.events.logoff?.();
    // The Time menu also says which panel it is, for a session that was already logged on.
    const n = l.match(/^\s*Field panel (\d+) +\d\d:\d\d:\d\d /)?.[1]
      ?? (l.match(/<(\d+)>/) && `${this.last} ${l}`.match(/logged on successfully.*field panel\s*<(\d+)>/i)?.[1]);
    if (!n) return;
    if (n !== this.instance) this.fresh(n);
    this.events.logon?.();
    this.changed();
  }

  /** Another panel: nothing that was read from the one before may count for it. */
  private fresh(instance: string) {
    this.instance = instance;
    this.name = '';
    this.info = [];
    this.seen.clear();
    this.defined.clear();
    this.listed = [];
    this.watched = [];
    this.history.clear();
  }

  /** Keeps reports about the panel itself, from the title to "End of report". */
  private capture(l: string) {
    if (/^\s*end of report/i.test(l) || /report cancell?ed/i.test(l)) {
      if (this.defining) {
        for (const d of definitions(this.defining)) this.defined.set(d.point.toLowerCase(), d);
        this.defining = undefined;
        this.changed();
      }
      return this.captured(/cancel/i.test(l));
    }
    if (/point display definition report/i.test(l)) this.defining = [];
    else if (this.defining && this.defining.length < 100000) this.defining.push(l);
    const title = reportTitle(l);
    if (title) this.report = { title, at: Date.now(), lines: [] };
    else if (this.report && this.report.lines.length < 3000) this.report.lines.push(l);
  }

  private captured(cancelled = false) {
    const r = this.report;
    this.report = undefined;
    if (!r || cancelled || !r.lines.some((l) => l.trim())) return;
    const whose = instanceOf([r]);
    // A panel can also print the settings of another one on the network.
    if (whose && this.instance && whose !== this.instance) return this.events.other?.(whose);
    if (whose && !this.instance) { this.instance = whose; this.events.logon?.(); }
    this.name = nodeName([r]) || this.name;
    this.info = withInfo(this.info, r);
    this.events.info?.(r);
    this.changed();
  }

  /** One pass of the monitor is complete. */
  private pass() {
    const rows = this.rows.rows;
    if (!rows.length) return;
    const now = Date.now();
    this.watched = rows.map((r) => {
      const old = this.watched.find((x) => x.point === r.point);
      const n = parseFloat(r.value);
      const history = [...(this.history.get(r.point) ?? []), ...(Number.isFinite(n) ? [{ n, text: r.value, at: now }] : [])].slice(-HISTORY);
      this.history.set(r.point, history);
      const same = !old || (old.value === r.value && old.status === r.status && old.priority === r.priority);
      return { ...r, history: history.map((x) => x.n), readings: history, changed: same ? old?.changed ?? 0 : now };
    });
    this.rows = new Report();
    this.monitoring = true;
    this.passAt = now;
    clearTimeout(this.late);
    this.late = setTimeout(() => this.changed(), QUIET + 500);
    this.changed();
  }

  private reportOver() {
    const rows = this.rows.rows;
    if (rows.length && !this.monitoring) this.listed = rows;
    if (!rows.length && !this.monitoring) return;
    this.rows = new Report();
    this.monitoring = false;
    clearTimeout(this.late);
    this.changed();
  }

  get live() { return this.monitoring && Date.now() - this.passAt < QUIET; }
  reading(point: string) { return this.seen.get(point.toLowerCase()); }

  /** Notices points that are commanded and released. */
  private track(line: string) {
    const l = line.trim().replace(/^>/, '');
    if (/^\s*>/.test(line)) {
      if (/^point name/i.test(l)) this.slot = undefined;
      // Dashes fill the rest of the field. A blank one means 8 on a real panel, the operator's slot.
      const slot = l.match(/^(?:bacnet )?(?:command )?priority[^:]*:[\s-]*(\d{0,2})[\s-]*$/i);
      if (slot) { this.slot = Number(slot[1] || 8); return; }
    }
    // A long name can push the rest of the message onto the next line.
    const whole = /^(commanded to|released)\b/i.test(l) ? `${this.last} ${l}` : l;
    this.last = l;
    const on = whole.match(/^(?:point\s+)?(\S.*?)\s+commanded to\s+(.+?)\.?$/i);
    const off = whole.match(/^(?:point\s+)?(\S.*?)\s+(?:has been |was |is )?released\b/i);
    if (on) {
      this.overrides = [...this.overrides.filter((o) => o.point !== on[1] || o.slot !== this.slot), { point: on[1], value: on[2], slot: this.slot, at: Date.now() }];
    } else if (off) {
      this.overrides = this.overrides.filter((o) => o.point !== off[1] || (this.slot !== undefined && o.slot !== undefined && o.slot !== this.slot));
    } else return;
    // The priority holds for all of them when a wildcard was used, until the next point name is asked.
    this.changed();
  }

  get atTop() { return !!this.reader.menu()?.has('bye'); }
  forget(o: Override) { this.overrides = this.overrides.filter((x) => x !== o); this.changed(); }
  /** The connection ended, so nothing is live any more. */
  stop() { this.monitoring = false; clearTimeout(this.late); }
}
