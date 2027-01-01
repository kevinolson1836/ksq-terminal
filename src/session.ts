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
  /** Told how the session ended, each time that it does. */
  onEnd?: (message: string) => void;
  finding = false;
  private probe?: Uint8Array[];
  private hidden = false;
  private held: Uint8Array[] = [];
  private queued = '';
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
    this.hidden = false;
    this.queued = '';
    this.sample = new Uint8Array();
    if (old) void invoke('close_session', { id: old });
    this.set('opening', '');
    if (this.target.type !== 'local') this.say(`Connecting to ${this.name}…`);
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
        { name: this.name, target: this.target, cols: this.term.cols, rows: this.term.rows, log: s.log, logDir: s.logDir, logPasswords: s.logPasswords },
        (b) => {
          if (!mine()) return;
          this.seen += b.length;
          if (this.probe) { this.probe.push(b); this.ack(b.length); return; }
          this.panel?.feed(String.fromCharCode(...b));
          this.judge(b);
          if (this.hidden) { this.held.push(b); this.ack(b.length); } else if (this.id) show(b); else early.push(b);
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
    const clean = this.target.type === 'local' && message === 'Session finished';
    this.logging = false;
    this.set('ended', message);
    this.panel?.stop();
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

  type(data: string) {
    if (this.status === 'open') {
      const p = this.panel;
      if (this.finding) return;
      // Replies that the terminal sends by itself aren't typing.
      if (p && !/^\x1b[[\]P].*[Rcn\\]$/s.test(data)) {
        p.typed();
        if (p.busy === 'hidden') { this.queued += data; return; }
        if (p.busy) p.stop();
        // "Bye" acts on the key itself, so this is the last moment to say something.
        if (/^b$/i.test(data) && p.atTop && p.overrides.length) return this.hooks.leaving(this, () => this.sender?.send(data));
      }
      this.sender?.send(data);
    }
    else if (this.status === 'ended' && data === '\r') void this.connect();
  }

  private ack(bytes: number) { if (this.id) void invoke('ack_session', { id: this.id, bytes }); }

  // ---------------------------------------------------------------- field panels

  private makePanel(): Panel {
    const key = this.key;
    const panel = new Panel({
      send: (text) => this.sender?.send(text),
      hide: async (on) => {
        this.hidden = on;
        this.held = [];
        await invoke('quiet_session', { id: this.id, on }).catch(() => {});
        if (!on && this.queued) {
          const keys = this.queued;
          this.queued = '';
          setTimeout(() => this.type(keys));
        }
      },
      reveal: () => this.held.forEach((b) => this.term.write(b)),
      open: () => this.status === 'open' && !this.finding,
      enter: () => this.hooks.settings().panelEnter,
      changed: () => {
        this.hooks.changed(this);
        clearTimeout(this.saving);
        this.saving = window.setTimeout(() => this.savePanel(), 300);
      },
    });
    try {
      const old = JSON.parse(localStorage.getItem(key) ?? '{}') as { overrides?: Override[]; watch?: string[]; every?: number; checks?: Check[] };
      panel.overrides = old.overrides ?? [];
      panel.watched = (old.watch ?? []).map((point) => ({ point, rows: [] }));
      panel.every = old.every ?? 10;
      panel.checks = old.checks ?? [];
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
    const empty = !p.watched.length && !p.checks.length && !(named && p.overrides.length);
    try {
      if (empty) localStorage.removeItem(this.key);
      else localStorage.setItem(this.key, JSON.stringify({ overrides: named ? p.overrides : [], watch: p.watched.map((w) => w.point), every: p.every, checks: p.checks }));
    } catch { /* storage is full or off */ }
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

  /** Presses Enter at each speed and keeps the one that answers in readable text. */
  async findSpeed(): Promise<number | undefined> {
    const t = this.target;
    if (t.type !== 'serial' || this.status !== 'open' || this.finding || this.panel?.busy) return;
    const was = t.baud;
    const id = this.id;
    this.finding = true;
    this.sample = undefined;
    this.hooks.changed(this);
    let best = { score: 0, baud: 0, bytes: [] as Uint8Array[] };
    try {
      await invoke('quiet_session', { id, on: true });
      for (const baud of [was, ...SPEEDS.filter((b) => b !== was)]) {
        if (this.status !== 'open' || this.id !== id) return;
        this.probe = [];
        try { await invoke('set_baud', { id, baud }); } catch { continue; }
        this.target = { ...t, baud };
        this.hooks.changed(this);
        await pause(80);
        this.probe = [];
        this.sender?.send('\r');
        // Slow speeds need longer for the same prompt.
        await pause(baud < 9600 ? 1400 : 700);
        const all = new Uint8Array(this.probe.flatMap((b) => [...b]));
        const score = readable(all);
        if (score > best.score) best = { score, baud, bytes: this.probe };
        if (score > 0.97) break;
      }
      const found = best.score > 0.85 ? best.baud : undefined;
      if (this.status === 'open') {
        await invoke('set_baud', { id, baud: found ?? was });
        this.target = { ...t, baud: found ?? was };
      }
      this.probe = undefined;
      if (found) {
        this.say(`Speed found: ${found}`);
        for (const b of best.bytes) { this.panel?.feed(String.fromCharCode(...b)); this.term.write(b); }
      }
      return found;
    } finally {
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
    if (text) this.term.paste(text);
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
    this.run++;
    clearTimeout(this.saving);
    this.savePanel();
    this.panel?.close();
    if (this.id) void invoke('close_session', { id: this.id });
    this.term.dispose();
    this.el.remove();
  }
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const fonts = (s: Settings) => `"${s.fontFamily.replace(/"/g, '')}", "JetBrains Mono", "Cascadia Mono", Menlo, monospace`;
