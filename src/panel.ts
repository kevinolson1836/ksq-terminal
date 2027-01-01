/**
 * Reads the menu-driven HMI of Siemens PXC and MEC/MBC field panels, over any connection.
 * Prompts and reports follow the APOGEE BACnet ALN Field Panel User's Manual (125-3020).
 * Menu letters come from the menu that the panel prints, since menus differ with firmware and access level.
 */

export interface Row { point: string; description: string; value: string; status: string; priority: string }
export interface Override { point: string; value: string; slot?: number; at: number }
export interface Watched { point: string; rows: (Row & { history: number[]; changed: number })[]; error?: string }
export interface Check { point: string; description: string; result: '' | 'pass' | 'fail'; value: string; status: string; priority: string; note: string; at: number }

const STATUS = String.raw`(?:[-*][A-Z0-9]{1,5}[-*])+`;
const ROW = new RegExp(String.raw`^(.*?)\s+(${STATUS})\s+(NONE|PDL|EMER|SMOKE|OPER|BN\d{1,2})$`);

/** Turns output into lines, and keeps the prompt that the panel is waiting at. */
export class Reader {
  /** Characters read so far. */
  total = 0;
  lastLine = '';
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
          if (c === 'D') this.pos = Math.max(0, this.pos - 1);
          this.esc = 0;
        }
        continue;
      }
      if (c === '\x1b') this.esc = 1;
      else if (c === '\n') {
        const l = this.line.join('').trimEnd();
        done.push(l);
        if (l.trim()) this.lastLine = l.trim();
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
    const m = this.prompt(since).match(/^([A-Za-z_]+(?:, ?[A-Za-z_]+)*)\s*\?\s*[-_]?\s*$/);
    if (!m || !m[1].includes(',')) return undefined;
    return new Map(m[1].split(/,\s*/).map((w) => [w.toLowerCase(), (w.match(/[A-Z]/) ?? [w[0].toUpperCase()])[0]]));
  }

  /** The question when the panel waits for something to be typed. */
  question(since = 0): string | undefined {
    const p = this.prompt(since);
    return !this.menu(since) && /(:|\(Y\/N\))[^:]*$/i.test(p) && !this.ask.trim() ? p : undefined;
  }
}

/** Reads point report lines. A long name or an FLN subpoint puts one point on two lines. */
export class Report {
  rows: Row[] = [];
  private before = '';

  line(text: string) {
    const t = text.trim();
    const m = t.match(ROW);
    if (!m) {
      this.before = /^[^\s()>]+(?: [^\s()>]+)*$/.test(t) && !/^End of report/i.test(t) ? t : '';
      return;
    }
    const left = m[1].match(/^(.*?)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s+(.*)$/);
    let point = left ? left[1] : m[1].replace(/\s+\S+$/, '');
    if (!point || point.startsWith(':')) point = this.before + point;
    const value = (left ? left[3] : m[1].match(/\S+$/)?.[0] ?? '').trim().replace(/^\((.*)\)$/, '$1');
    this.rows.push({ point, description: left?.[2].trim() ?? '', value, status: m[2], priority: m[3] });
    this.before = '';
  }
}

const NAMES: [RegExp, string][] = [
  [/^\*ACK\*/, 'Acknowledged alarm'], [/^\*AC\*/, 'Alarm by command'], [/^\*A(\d?)\*/, 'Alarm'], [/^\*F\*/, 'Failed'], [/^\*ODSB\*/, 'Alarm disabled by operator'],
  [/^\*PDSB\*/, 'Alarm disabled by program'], [/^\*P\*/, 'Proofing'], [/^\*HAND\*/, 'Hand'], [/^\*T\*/, 'Trouble'], [/^[-*][O0][-*]/, 'Out of service'], [/^-N-/, 'Normal'],
];
/** "*A*-O-" as "Alarm, Out of service". A spreadsheet would take the codes for formulas. */
export function statusWords(code: string): string {
  return (code.match(/[-*][A-Z0-9]{1,5}[-*]/g) ?? []).map((c) => NAMES.find(([re]) => re.test(c))?.[1] ?? c.slice(1, -1)).join(', ');
}
export const statusColor = (code: string): string =>
  /\*(A\d?|AC|F|T)\*/.test(code) ? 'red' : code === '-N-' || !code ? '' : 'yellow';

export function csv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    let s = String(v);
    if (/^[=@+\t]/.test(s) || (s.startsWith('-') && !/^-[\d.]/.test(s))) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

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

export interface Link {
  send(text: string): void;
  /** Keeps the panel's output out of the terminal while the app reads points. */
  hide(on: boolean): Promise<void>;
  /** Shows what was kept out, for when the panel is left somewhere unexpected. */
  reveal(): void;
  open(): boolean;
  /** Whether menu letters need Enter. */
  enter(): boolean;
  changed(): void;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Panel {
  readonly reader = new Reader();
  /** True once the panel's menu has been seen. */
  found = false;
  overrides: Override[] = [];
  watched: Watched[] = [];
  checks: Check[] = [];
  watching = false;
  every = 10;
  note = '';
  busy: '' | 'hidden' | 'shown' = '';
  private stopped = false;
  private slot?: number;
  private last = '';
  private listeners = new Set<(line?: string) => void>();
  private lastByte = 0;
  private lastKey = 0;
  private due = 0;
  private timer?: ReturnType<typeof setInterval>;
  /** Times in ms, shorter in tests. */
  t = { reply: 8000, idle: 2500, settle: 80, tick: 500 };

  constructor(private link: Link) {}

  feed(text: string) {
    this.lastByte = Date.now();
    for (const l of this.reader.feed(text)) {
      this.track(l);
      for (const f of [...this.listeners]) f(l);
    }
    if (!this.found && /\b(Point, Application, Time|Time, Message, Cancel, Hello)\b/.test(this.reader.prompt())) {
      this.found = true;
      this.link.changed();
    }
    for (const f of [...this.listeners]) f();
  }

  /** Notices points that are commanded and released, whoever typed it. */
  private track(line: string) {
    const l = line.trim().replace(/^>/, '');
    const slot = l.match(/command priority[^:]*:\D*(\d{1,2})/i);
    if (slot) { this.slot = Number(slot[1]); return; }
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
    this.slot = undefined;
    this.link.changed();
  }

  typed() { this.lastKey = Date.now(); }
  get atTop() { return !!this.reader.menu()?.has('bye'); }
  private get atPoints() { const m = this.reader.menu(); return !!m?.has('log') && !!m.has('command') && !!m.has('display'); }
  /** Whether the app can take over the prompt without getting in the way. */
  get ready() { return this.link.open() && !this.busy && (this.atTop || this.atPoints); }

  /** Stops what the app is doing because the person started typing. */
  stop() { this.stopped = true; for (const f of [...this.listeners]) f(); }

  /** Waits until the panel asks something new: a menu or a question. */
  private next(since: number, line?: (l: string) => void): Promise<{ menu?: Map<string, string>; question?: string }> {
    return new Promise((ok, no) => {
      const started = Date.now();
      const done = (f: () => void) => { clearInterval(t); this.listeners.delete(look); f(); };
      const look = (l?: string) => {
        if (l !== undefined) return line?.(l);
        if (this.stopped) return done(() => no(new Error('Stopped')));
        if (!this.link.open()) return done(() => no(new Error('The connection closed')));
        const menu = this.reader.menu(since);
        const question = this.reader.question(since);
        if (menu || question) done(() => ok({ menu, question }));
      };
      const t = setInterval(() => {
        if (Date.now() - Math.max(started, this.lastByte) > this.t.reply) done(() => no(new Error('The panel stopped answering')));
      }, 50);
      this.listeners.add(look);
    });
  }

  private choose(word: string, line?: (l: string) => void) {
    const key = this.reader.menu()?.get(word);
    if (!key) throw new Error(`This panel's menu has no "${word}" here. Your login may not allow it.`);
    return this.say(key + (this.link.enter() ? '\r' : ''), line);
  }

  private say(text: string, line?: (l: string) => void) {
    const since = this.reader.total + 1;
    const p = this.next(since, line);
    this.link.send(text);
    return p;
  }

  private async toPoints() {
    for (let i = 0; i < 6; i++) {
      if (this.atPoints) return;
      const m = this.reader.menu();
      if (m?.has('point') && m.has('bye')) await this.choose('point');
      else if (m?.has('quit')) await this.choose('quit');
      else break;
    }
    if (!this.atPoints) throw new Error('Go to the panel\'s main menu first');
  }

  /** Answers questions until a menu comes back. An unexpected question is cancelled, never guessed at. */
  private async answer(first: { menu?: Map<string, string>; question?: string }, answers: [RegExp, string][], line: (l: string) => void) {
    const left = [...answers];
    let now = first;
    let odd = '';
    for (let i = 0; i < 12; i++) {
      if (now.menu) {
        if (!now.menu.has('here')) {
          if (odd) throw new Error(odd);
          return;
        }
        now = await this.choose('here', line);
        continue;
      }
      const q = now.question!;
      const n = left.findIndex(([re]) => re.test(q));
      if (n >= 0) now = await this.say(`${left.splice(n, 1)[0][1]}\r`, line);
      else {
        odd ||= /point name/i.test(q) ? this.reader.lastLine : `The panel asked "${q.trim()}", which the app doesn't know`;
        now = await this.say('#', line);
      }
    }
    throw new Error(odd || 'The panel kept asking');
  }

  /** Runs a job from the menu that is showing, and comes back to that menu. */
  private async run<T>(how: 'hidden' | 'shown', job: () => Promise<T>): Promise<T> {
    for (let i = 0; i < 200 && this.busy === 'hidden'; i++) await wait(50);
    if (!this.ready) throw new Error(this.why());
    const top = this.atTop;
    this.busy = how;
    this.stopped = false;
    this.link.changed();
    let failed = true;
    try {
      if (how === 'hidden') await this.link.hide(true);
      const out = await job();
      if (top && this.atPoints) await this.choose('quit');
      failed = false;
      return out;
    } finally {
      // The last characters of a prompt can arrive a moment after the part that was recognized.
      await wait(this.t.settle);
      if (how === 'hidden') {
        if (failed && !this.reader.menu()) this.link.reveal();
        await this.link.hide(false);
      }
      this.busy = '';
      this.link.changed();
    }
  }

  private why() {
    if (!this.link.open()) return 'Not connected';
    if (this.busy) return 'The app is already reading the panel';
    return this.reader.menu()?.has('hello') ? 'Log on to the panel first' : "Go to the panel's main menu first";
  }

  private async log(pattern: string): Promise<Row[]> {
    await this.toPoints();
    const r = new Report();
    const line = (l: string) => r.line(l);
    await this.answer(await this.choose('log', line), [[/point name/i, pattern], [/field panel/i, '']], line);
    return r.rows;
  }

  /** Point log for a name, or for several with wildcards. */
  read(pattern: string, how: 'hidden' | 'shown' = 'hidden') { return this.run(how, () => this.log(pattern)); }

  async release(o: Override) {
    await this.run('shown', async () => {
      await this.toPoints();
      await this.choose('operation');
      const answers: [RegExp, string][] = [[/point name/i, o.point]];
      if (o.slot !== undefined) answers.push([/priority/i, String(o.slot)]);
      let said = '';
      const line = (l: string) => { if (l.trim()) said = l.trim(); };
      try {
        await this.answer(await this.choose('release', line), answers, line);
      } catch (e) {
        if (o.slot === undefined && /priority/i.test(String(e))) throw new Error(`The priority that ${o.point} was commanded at isn't known. Release it in the terminal.`);
        throw e;
      } finally {
        if (!this.atTop && this.reader.menu()?.has('quit') && !this.stopped) await this.choose('quit').catch(() => {});
      }
      if (this.overrides.includes(o)) throw new Error(`The panel didn't confirm the release of ${o.point}: ${said}`);
    });
  }

  forget(o: Override) { this.overrides = this.overrides.filter((x) => x !== o); this.link.changed(); }

  // ---------------------------------------------------------------- watch

  watch(on: boolean) {
    this.watching = on;
    clearInterval(this.timer);
    this.due = 0;
    this.note = '';
    if (on) this.timer = setInterval(() => void this.tick(), this.t.tick);
    this.link.changed();
  }

  private setNote(note: string) { if (note !== this.note) { this.note = note; this.link.changed(); } }

  private async tick() {
    if (!this.watched.length || this.busy) return;
    if (!this.link.open()) return this.setNote('Not connected');
    if (Date.now() < this.due) return;
    if (!this.ready) return this.setNote(`Paused. ${this.why()}.`);
    if (Date.now() - this.lastKey < this.t.idle) return;
    this.setNote('');
    const started = Date.now();
    try {
      await this.run('hidden', async () => {
        for (const w of this.watched) {
          // Typing goes first. Keys wait only until the point being read is done.
          if (this.lastKey > started) break;
          try {
            this.update(w, await this.log(w.point));
          } catch (e) {
            w.error = (e as Error).message;
            if (!this.atPoints && !this.atTop) throw e;
          }
        }
      });
    } catch (e) {
      this.setNote((e as Error).message);
    }
    this.due = Date.now() + this.every * 1000;
  }

  private update(w: Watched, rows: Row[]) {
    w.error = rows.length ? undefined : this.reader.lastLine && !/^(>|End of report)/i.test(this.reader.lastLine) ? this.reader.lastLine : 'No such point';
    w.rows = rows.map((r) => {
      const old = w.rows.find((x) => x.point === r.point);
      const n = parseFloat(r.value);
      const history = [...(old?.history ?? []), ...(Number.isFinite(n) ? [n] : [])].slice(-90);
      const same = !old || (old.value === r.value && old.status === r.status && old.priority === r.priority);
      return { ...r, history, changed: same ? old?.changed ?? 0 : Date.now() };
    });
    this.link.changed();
  }

  close() { clearInterval(this.timer); this.stop(); }
}
