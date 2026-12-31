import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { invoke, openSession, Sender, type Target } from './backend';
import type { Settings } from './config';
import { h, toast } from './dom';
import { compile, Highlighter } from './highlight';
import { theme } from './themes';

export type Status = 'opening' | 'open' | 'ended';

export interface Hooks {
  settings(): Settings;
  platform: string;
  /** Returns false for keys that the app itself uses. */
  key(e: KeyboardEvent): boolean;
  changed(s: Session): void;
  finished(s: Session): void;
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
        { name: this.name, target: this.target, cols: this.term.cols, rows: this.term.rows, log: s.log, logDir: s.logDir },
        (b) => {
          if (!mine()) return;
          this.seen += b.length;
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
    const clean = this.target.type === 'local' && message === 'Session finished';
    this.logging = false;
    this.set('ended', message);
    if (clean) this.hooks.finished(this);
    else this.say(`${message}. Press Enter to ${this.target.type === 'local' ? 'start again' : 'reconnect'}.`);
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
    if (this.status === 'open') this.sender?.send(data);
    else if (this.status === 'ended' && data === '\r') void this.connect();
  }

  get visible() { return this.el.classList.contains('shown'); }

  show(on: boolean) {
    this.el.classList.toggle('shown', on);
    if (on) { this.unread = false; this.resize(); this.term.focus(); }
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
    this.marks.setRules(s.highlight ? compile(s.rules, (n) => colors[n] ?? n) : []);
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
    this.hooks.changed(this);
  }

  close() {
    this.run++;
    if (this.id) void invoke('close_session', { id: this.id });
    this.term.dispose();
    this.el.remove();
  }
}

const fonts = (s: Settings) => `"${s.fontFamily.replace(/"/g, '')}", "JetBrains Mono", "Cascadia Mono", Menlo, monospace`;
