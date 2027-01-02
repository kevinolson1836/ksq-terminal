import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { invoke, isDevice, openSession, Sender, type Target } from './backend';
import type { Settings } from './config';
import { h, toast } from './dom';
import { compile, Highlighter } from './highlight';
import { Panel, readable, SPEEDS, type Check, type Override } from './panel';
import { flush, keep, matching, progress, saved, start, title, withInfo, type Checkout } from './checkout';
import { theme } from './themes';

export type Status = 'opening' | 'open' | 'ended';

export interface Hooks {
  settings(): Settings;
  platform: string;
  /** Returns false for keys that the app itself uses. */
  key(e: KeyboardEvent): boolean;
  changed(s: Session): void;
  finished(s: Session): void;
  /** Logging off a panel, or losing it, with points still overridden. */
  leaving(s: Session, go: () => void): void;
  unreadable(s: Session): void;
  /** Several saved checkouts fit this panel. */
  choose(s: Session): void;
}

export class Session {
  readonly el = h('div', { class: 'pane' });
  readonly term: Terminal;
  readonly search = new SearchAddon();
  status: Status = 'opening';
  message = '';
  log: string | null = null;
  logging = false;
  title = '';
  unread = false;
  /** Field panel tools, for serial and telnet. */
  readonly panel?: Panel;
  tools = false;
  /** The checkout that this tab is working on. */
  checkout?: Checkout;
  /** Set once the person picked it, so that a different panel name doesn't put it away. */
  private picked = false;
  /** Told how the session ended, each time that it does. */
  onEnd?: (message: string) => void;
  finding = false;
  private probe?: Uint8Array[];
  /** Hears the output while Claude waits for an answer. */
  private tap?: (text: string) => void;
  private halt?: () => void;
  /** Told about Enter and Esc while the speed is being looked for. */
  private step?: (go: boolean) => void;
  private sample: Uint8Array | undefined = new Uint8Array();
  private saving = 0;
  private id = 0;
  private run = 0;
  private sender?: Sender;
  private fit = new FitAddon();
  private marks: Highlighter;
  private seen = 0;

  constructor(public name: string, public target: Target, private hooks: Hooks) {
    const s = hooks.settings();
    this.term = new Terminal({
      allowProposedApi: true,
      fontFamily: fonts(s),
      fontSize: s.fontSize,
      scrollback: s.scrollback,
      cursorBlink: s.cursorBlink,
      theme: theme(s.theme).colors,
      minimumContrastRatio: 3,
      drawBoldTextInBrightColors: false,
      rightClickSelectsWord: false,
      macOptionIsMeta: true,
      ...(hooks.platform === 'windows' && target.type !== 'serial' && { windowsPty: { backend: 'conpty' as const, buildNumber: 19045 } }),
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon((_e, uri) => void invoke('open_link', { url: uri }).catch((e) => toast(String(e), { bad: true }))));
    this.marks = new Highlighter(this.term);
    if (isDevice(target)) this.panel = this.makePanel();
    this.applyRules(s);
    this.term.attachCustomKeyEventHandler((e) => e.type !== 'keydown' || hooks.key(e));
    this.term.onData((d) => this.type(d));
    this.term.onBinary((d) => this.type(d));
    this.term.onTitleChange((t) => { this.title = t; hooks.changed(this); });
    this.term.onResize(({ cols, rows }) => { if (this.status === 'open') void invoke('resize_session', { id: this.id, cols, rows }); });
    // Like the Windows console: right-click copies a selection, or else pastes.
    this.el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!this.copy()) void this.paste();
    });
    this.el.addEventListener('wheel', () => this.marks.schedule(), { passive: true });
    new ResizeObserver(() => this.resize()).observe(this.el);
  }

  /** Draws the terminal. The pane must already be on the page, so that it can be measured. */
  start() {
    this.term.open(this.el);
    if (this.hooks.platform !== 'linux') {
      try {
        const gl = new WebglAddon();
        gl.onContextLoss(() => gl.dispose());
        this.term.loadAddon(gl);
      } catch { /* the slower drawing still works */ }
    }
    this.resize();
    void this.connect();
  }

  async connect() {
    const s = this.hooks.settings();
    const run = ++this.run;
    const old = this.id;
    this.id = 0;
    this.sample = new Uint8Array();
    if (old) void invoke('close_session', { id: old });
    this.set('opening', '');
    if (this.target.type !== 'local' && this.target.type !== 'claude') this.say(`Connecting to ${this.name}…`);
    const mine = () => run === this.run;
    let pending = 0;
    const early: Uint8Array[] = [];
    const show = (b: Uint8Array) => this.term.write(b, () => {
      // Reports what has been drawn, so that the engine can pause a program that floods the screen.
      pending += b.length;
      if (pending > 65536 && this.id && mine()) {
        void invoke('ack_session', { id: this.id, bytes: pending });
        pending = 0;
      }
    });
    let endedEarly: string | undefined;
    const end = (message: string) => {
      if (!mine()) return;
      if (!this.id) { endedEarly = message; return; }
      this.finish(message);
    };
    try {
      const r = await openSession(
        { name: this.name, target: this.target, cols: this.term.cols, rows: this.term.rows, log: s.log && this.target.type !== 'claude', logDir: s.logDir, logPasswords: s.logPasswords },
        (b) => {
          if (!mine()) return;
          this.seen += b.length;
          if (this.probe) { this.probe.push(b); this.ack(b.length); return; }
          this.panel?.feed(String.fromCharCode(...b));
          this.tap?.(String.fromCharCode(...b));
          this.judge(b);
          if (this.id) show(b); else early.push(b);
          if (!this.unread && !this.visible) { this.unread = true; this.hooks.changed(this); }
        },
        end,
      );
      if (!mine()) { void invoke('close_session', { id: r.id }); return; }
      this.id = r.id;
      this.log = r.log;
      this.logging = !!r.log;
      this.sender = new Sender(r.id, (on) => { if (on !== this.logging && this.status === 'open' && s.log) { this.logging = on; this.hooks.changed(this); } });
      this.set('open', '');
      early.forEach(show);
      void invoke('resize_session', { id: r.id, cols: this.term.cols, rows: this.term.rows });
      if (r.logError) toast(r.logError, { bad: true });
      if (endedEarly !== undefined) this.finish(endedEarly);
    } catch (e) {
      if (mine()) this.finish(String(e));
    }
  }

  private finish(message: string) {
    if (this.status === 'ended') return;
    queueMicrotask(() => this.onEnd?.(message));
    const clean = (this.target.type === 'local' || this.target.type === 'claude') && message === 'Session finished';
    this.logging = false;
    this.set('ended', message);
    this.panel?.stop();
    this.step?.(false);
    const left = this.panel?.overrides.length ?? 0;
    if (left) toast(`${this.name} disconnected with ${left} point${left > 1 ? 's' : ''} still overridden`, { bad: true });
    if (clean) this.hooks.finished(this);
    else if (!this.onEnd || message !== 'Session finished') this.say(`${message}. Press Enter to ${this.target.type === 'local' ? 'start again' : 'reconnect'}.`);
  }

  /** The app's own words, set apart from what the session prints. */
  private say(text: string) {
    this.term.write(`${this.term.buffer.active.cursorX ? '\r\n' : ''}\x1b[0;2m── ${text}\x1b[0m\r\n`);
  }

  private set(status: Status, message: string) {
    this.status = status;
    this.message = message;
    this.hooks.changed(this);
  }

  /** How keys and pastes are sent to a session. The only other way is claudeType, for the developer link. */
  type(data: string) {
    if (this.status === 'open') {
      const p = this.panel;
      if (p) {
        // Terminals answer some control codes by themselves. Line noise could set that off, so a device gets no such answers.
        if (AUTOMATIC.test(data)) return;
        if (this.finding) { if (data === '\r' || data === '\x1b') this.step?.(data === '\r'); return; }
        // "Bye" acts on the key itself, so this is the last moment to say something.
        if (/^b$/i.test(data) && p.atTop && p.overrides.length) return this.hooks.leaving(this, () => this.sender?.send(data));
      }
      this.sender?.send(data);
    }
    else if (this.status === 'ended' && data === '\r') void this.connect();
  }

  // ---------------------------------------------------------------- the developer link

  /** The last lines as text. */
  read(lines: number): string {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let y = b.length - 1; y >= 0 && out.length < lines; y--) {
      let text = b.getLine(y)!.translateToString(true);
      while (y > 0 && b.getLine(y)!.isWrapped) text = b.getLine(--y)!.translateToString(false) + text;
      if (out.length || text) out.unshift(text);
    }
    return out.join('\n');
  }

  /** Stops claudeType, even halfway through a text. */
  interrupt() { this.halt?.(); }

  /** Types for Claude, and returns what was printed until it went quiet. Only for devices, in a tab that the person switched on. */
  async claudeType(typed: string, why: string, wait: number): Promise<string> {
    const text = enterKeys(typed);
    const p = this.panel;
    if (!p) throw new Error('Claude can type only in serial and telnet tabs');
    if (this.status !== 'open') throw new Error('That tab isn’t connected');
    if (this.finding || this.halt) throw new Error('That tab is busy');
    let out = '';
    let last = Date.now();
    let stopped = false;
    this.halt = () => { stopped = true; };
    this.tap = (t) => { out = (out + t).slice(-60000); last = Date.now(); };
    const check = () => {
      if (stopped) throw new Error('The person stopped this');
      if (this.status !== 'open') throw new Error('The connection closed');
    };
    try {
      await invoke('note_session', { id: this.id, text: `Claude types ${JSON.stringify(text)}${why && `: ${why}`}` }).catch(() => {});
      for (const c of text) {
        check();
        if (/^b$/i.test(c) && p.atTop && p.overrides.length) throw new Error(`Not logged off: ${p.overrides.map((o) => o.point).join(', ')} still overridden. Release first.`);
        this.sender?.send(c);
        await pause(25); // a panel's menu needs a moment after each letter
      }
      last = Date.now();
      const start = last;
      while (Date.now() - start < wait && (Date.now() - last < 700 || !out)) { check(); await pause(50); }
      check();
      return plain(out).slice(-20000);
    } finally {
      this.tap = undefined;
      this.halt = undefined;
    }
  }

  private ack(bytes: number) { if (this.id) void invoke('ack_session', { id: this.id, bytes }); }

  // ---------------------------------------------------------------- field panels

  private makePanel(): Panel {
    const key = this.key;
    const panel = new Panel(() => {
      this.hooks.changed(this);
      clearTimeout(this.saving);
      this.saving = window.setTimeout(() => this.savePanel(), 300);
    }, {
      logon: () => this.recognize(),
      logoff: () => {
        // The panel also does this by itself after some minutes without typing.
        const n = panel.overrides.length;
        if (n) toast(`${this.name} logged off with ${n} point${n > 1 ? 's' : ''} still overridden`, { bad: true });
      },
      info: (i) => {
        this.recognize();
        if (this.checkout) { this.checkout.info = withInfo(this.checkout.info, i); this.keep(); }
      },
      other: (n) => toast(`That report is for panel ${n}, so it isn't kept as this panel's`),
    });
    try {
      const old = JSON.parse(localStorage.getItem(key) ?? '{}') as { overrides?: Override[]; checks?: Check[]; checkout?: string };
      panel.overrides = old.overrides ?? [];
      this.checkout = saved.find((c) => c.id === old.checkout);
      if (old.checks?.length) {
        // From before checkouts had files of their own.
        this.checkout = start(this.name);
        this.checkout.points = old.checks;
        this.keep();
      }
    } catch { /* starts empty */ }
    return panel;
  }

  private get key() {
    const t = this.target;
    return `panel:${t.type === 'serial' ? `${this.name}|${t.port}` : t.type === 'telnet' ? `${t.host}:${t.port ?? 23}` : ''}`;
  }

  savePanel() {
    const p = this.panel;
    if (!p) return;
    // One serial adapter goes from panel to panel, so without a saved name the overrides could belong to another one.
    const named = this.target.type === 'telnet' || (this.target.type === 'serial' && this.name !== this.target.port);
    const checkout = named ? this.checkout?.id : undefined;
    const empty = !checkout && !(named && p.overrides.length);
    try {
      if (empty) localStorage.removeItem(this.key);
      else localStorage.setItem(this.key, JSON.stringify({ overrides: named ? p.overrides : [], checkout }));
    } catch { /* storage is full or off */ }
  }

  keep() {
    if (this.checkout) keep(this.checkout, (e) => toast(String(e), { bad: true }));
  }

  /** Opens a checkout in this tab, or none. */
  work(c: Checkout | undefined, picked = false) {
    this.checkout = c;
    this.picked = picked;
    const p = this.panel!;
    if (c) {
      c.name ||= p.name;
      c.instance ||= p.instance;
      for (const i of p.info) c.info = withInfo(c.info, i);
      this.keep();
    }
    this.savePanel();
    this.hooks.changed(this);
  }

  /** The panel has said who it is, so the checkout has to be one of its own. */
  private recognize() {
    const p = this.panel!;
    const c = this.checkout;
    const same = (a: string, b: string) => !a || !b || a.toLowerCase() === b.toLowerCase();
    if (c && ((same(c.instance, p.instance) && same(c.name, p.name)) || (this.picked && c.instance === p.instance))) {
      if ((p.instance && c.instance !== p.instance) || (p.name && c.name !== p.name)) {
        c.instance = p.instance || c.instance;
        c.name = p.name || c.name;
        this.keep();
      }
      return;
    }
    const fits = matching(p.instance, p.name);
    const next = fits.length === 1 ? fits[0] : undefined;
    this.work(next);
    const n = next && progress(next);
    if (next) toast(`Picked up the checkout of ${title(next)}: ${n!.done} of ${n!.all} checked`);
    else if (c) toast(`This is ${p.name || `panel ${p.instance}`}, so the checkout of ${title(c)} was put away. It's saved.`);
    if (fits.length > 1) this.hooks.choose(this);
  }

  /** Looks at the first output after connecting, since a wrong speed gives garbage. */
  private judge(b: Uint8Array) {
    if (this.target.type !== 'serial' || !this.sample) return;
    this.sample = new Uint8Array([...this.sample, ...b.subarray(0, 200)]);
    if (this.sample.length < 24) return;
    const bad = readable(this.sample) < 0.5;
    this.sample = undefined;
    if (bad) this.hooks.unreadable(this);
  }

  /** Goes to the next speed each time the person presses Enter, until the device answers in readable text. Esc stops. */
  async findSpeed(): Promise<number | 'stopped' | undefined> {
    const t = this.target;
    if (t.type !== 'serial' || this.status !== 'open' || this.finding) return 'stopped';
    const was = t.baud;
    const id = this.id;
    const set = async (baud: number) => { await invoke('set_baud', { id, baud }); this.target = { ...t, baud }; this.hooks.changed(this); };
    this.finding = true;
    this.sample = undefined;
    this.hooks.changed(this);
    this.say('Looking for the speed. Keep pressing Enter until the text is readable. Esc stops.');
    let best = { score: 0, baud: 0, bytes: [] as Uint8Array[] };
    try {
      await invoke('quiet_session', { id, on: true });
      for (const baud of [was, ...SPEEDS.filter((b) => b !== was)]) {
        this.probe = [];
        try { await set(baud); } catch { continue; }
        this.say(`${baud}: press Enter`);
        const go = await new Promise<boolean>((ok) => { this.step = ok; });
        this.step = undefined;
        if (this.status !== 'open' || this.id !== id) return 'stopped';
        if (!go) { await set(was); this.say(`Stopped, back at ${was}`); return 'stopped'; }
        this.sender?.send('\r');
        // Slow speeds need longer for the same prompt.
        await pause(baud < 9600 ? 1400 : 700);
        const score = readable(new Uint8Array(this.probe.flatMap((b) => [...b])));
        if (score > best.score) best = { score, baud, bytes: this.probe };
        if (score > 0.97) break;
      }
      const found = best.score > 0.85 ? best.baud : undefined;
      if (this.status === 'open') await set(found ?? was);
      this.probe = undefined;
      this.say(found ? `Speed found: ${found}` : `No speed gave readable text. Back at ${was}`);
      if (found) for (const b of best.bytes) { this.panel?.feed(String.fromCharCode(...b)); this.term.write(b); }
      return found;
    } finally {
      this.step = undefined;
      this.probe = undefined;
      this.finding = false;
      void invoke('quiet_session', { id, on: false }).catch(() => {});
      this.hooks.changed(this);
    }
  }

  get visible() { return this.el.classList.contains('shown'); }

  show(on: boolean) {
    this.el.classList.toggle('shown', on);
    if (on) { this.unread = false; this.resize(); }
  }

  resize() {
    if (this.el.offsetWidth > 20 && this.el.offsetHeight > 20 && this.term.element) this.fit.fit();
  }

  copy(): boolean {
    const text = this.term.getSelection();
    if (!text) return false;
    void invoke('clip_write', { text }).catch((e) => toast(`Could not copy: ${e}`, { bad: true }));
    this.term.clearSelection();
    return true;
  }

  async paste() {
    const text = await invoke<string>('clip_read');
    // At a menu every letter is a command, so a stray paste could change something.
    const keys = text.replace(/\s+$/, '');
    if (this.panel?.reader.menu() && keys.length > 1) {
      toast(`Not pasted: the panel is at a menu, where “${keys.length > 30 ? `${keys.slice(0, 30)}…` : keys}” would act as ${keys.length} menu keys`, { bad: true, action: 'Paste anyway', run: () => { this.term.paste(text); this.term.focus(); } });
    } else if (text) this.term.paste(text);
    this.term.focus();
  }

  clear() { this.term.clear(); }

  apply(s: Settings) {
    this.term.options.theme = theme(s.theme).colors;
    this.term.options.fontFamily = fonts(s);
    this.term.options.fontSize = s.fontSize;
    this.term.options.scrollback = s.scrollback;
    this.term.options.cursorBlink = s.cursorBlink;
    this.applyRules(s);
    this.resize();
  }

  private applyRules(s: Settings) {
    const colors = theme(s.theme).colors as Record<string, string>;
    this.marks.setRules(s.highlight ? compile(isDevice(this.target) ? [...s.panelRules, ...s.rules] : s.rules, (n) => colors[n] ?? n) : []);
  }

  async setBaud(baud: number) {
    if (this.target.type !== 'serial') return;
    if (this.status === 'open') {
      try {
        await invoke('set_baud', { id: this.id, baud });
      } catch (e) {
        toast(String(e), { bad: true });
        this.hooks.changed(this);
        return;
      }
    }
    this.target = { ...this.target, baud };
    this.sample = new Uint8Array();
    this.hooks.changed(this);
  }

  close() {
    void flush();
    this.run++;
    clearTimeout(this.saving);
    this.savePanel();
    this.panel?.stop();
    this.step?.(false);
    if (this.id) void invoke('close_session', { id: this.id });
    this.term.dispose();
    this.el.remove();
  }
}

/** What xterm.js sends by itself: answers to queries, and reports of focus and the mouse. Arrow and function keys don't match. */
const AUTOMATIC = /^\x1b(?:\[[?>]?[\d;]*(?:[cnt]|\$y)|\[\d+;\d+R|\[[IO]|\[<[\d;]+[mM]|\[M[\s\S]{3}|[\]P][\s\S]*)$/;
/** Enter as the one character that a device takes, however it was written: a line break, or a spelled-out \\r or \\n. */
export const enterKeys = (t: string) => t.replace(/\\r\\n|\\r|\\n|\r\n|\n/g, '\r');

/** Output without control codes, and with backspaces and redrawn lines worked in. */
export const plain = (t: string) => t.replace(/\x1b(?:\[[?>]?[\d;]*[ -/]*[@-~]|[\]P][^\x07\x1b]*(?:\x07|\x1b\\)|.)/g, '').replace(/\r\n/g, '\n').replace(/[^\n\b]\x08/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const fonts = (s: Settings) => `"${s.fontFamily.replace(/"/g, '')}", "JetBrains Mono", "Cascadia Mono", Menlo, monospace`;
