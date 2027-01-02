/** The developer link to Claude Code: which tabs it may use, what it may do there, and a list of all it did. */
import { Channel, invoke } from '@tauri-apps/api/core';
import { h, toast } from './dom';
import { enterKeys, type Session } from './session';

interface Call { id: number; tool: string; args: { tab?: string; text?: string; lines?: number; enter?: boolean; wait_ms?: number; why?: string } }
interface Entry { at: number; tab: string; did: string; why: string; out: string; bad?: boolean }
interface App { tabs(): Session[]; id(s: Session): string; active(): Session | undefined; open(): void; changed(): void }

/** Keys as a person would name them. */
export const keyNames = (t: string) => [...t].map((c) => (c === '\r' || c === '\n' ? '⏎' : c === ' ' ? '␣' : c < ' ' || c === '\x7f' ? `^${String.fromCharCode((c.charCodeAt(0) + 64) & 127)}` : c)).join('');

export class Claude {
  readonly el = h('section', { class: 'claude', hidden: true, 'aria-label': 'What Claude does' });
  on = false;
  /** The file that Claude Code is started with. */
  config = '';
  private allowed = new WeakSet<Session>();
  private entries: Entry[] = [];
  private list = h('div', { class: 'claude-list', role: 'log' });
  private top = h('div', { class: 'claude-top' });

  constructor(private app: App) {
    this.el.append(this.top, this.list);
  }

  async power(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    try {
      if (on) {
        const ch = new Channel<Call>();
        ch.onmessage = (c) => void this.take(c);
        this.config = await invoke<string>('dev_start', { onCall: ch });
      } else {
        this.stop();
        await invoke('dev_stop');
      }
    } catch (e) {
      this.on = false;
      toast(String(e), { bad: true });
    }
    this.draw();
    this.app.changed();
  }

  may(s: Session) { return this.on && this.allowed.has(s); }

  allow(s: Session, yes: boolean) {
    if (yes) this.allowed.add(s);
    else { this.allowed.delete(s); s.interrupt(); }
    this.say({ tab: s.name, did: yes ? 'You let Claude use this tab' : 'You took this tab away from Claude', why: '', out: '' });
    this.app.changed();
  }

  /** Takes every tab away at once, in the middle of a step if need be. */
  stop() {
    const all = this.app.tabs().filter((s) => this.allowed.has(s));
    for (const s of all) { this.allowed.delete(s); s.interrupt(); }
    if (all.length) this.say({ tab: '', did: 'You stopped Claude. It can’t use any tab now.', why: '', out: '' });
    this.app.changed();
  }

  private async take(c: Call) {
    let value: { text: string } | { error: string };
    try { value = { text: await this.run(c) }; } catch (e) { value = { error: e instanceof Error ? e.message : String(e) }; }
    void invoke('dev_reply', { id: c.id, value });
  }

  private async run({ tool, args }: Call): Promise<string> {
    const mine = this.app.tabs().filter((s) => this.may(s));
    if (tool === 'list_tabs') {
      if (!mine.length) return 'No tab is switched on. The person can right-click a tab and choose "Let Claude use this tab".';
      return JSON.stringify(mine.map((s) => ({ tab: this.app.id(s), name: s.name, type: s.target.type, status: s.status, can_type: !!s.panel && s.status === 'open' })), null, 1);
    }
    const s = mine.find((x) => this.app.id(x) === args?.tab);
    if (!s) throw new Error('That tab isn’t switched on for Claude. Use list_tabs to see which are.');
    const why = String(args.why ?? '').replace(/\s+/g, ' ').slice(0, 200);
    if (tool === 'read_tab') {
      const out = s.read(Math.max(1, Math.min(2000, Number(args.lines) || 60)));
      this.say({ tab: s.name, did: `Read ${out.split('\n').length} lines`, why, out: '' });
      return out;
    }
    if (tool === 'type_in_tab') {
      const text = enterKeys(String(args.text ?? '')) + (args.enter === true ? '\r' : '');
      const e = this.say({ tab: s.name, did: `Typed ${keyNames(text)}`, why, out: '' });
      try {
        const wait = args.wait_ms === undefined ? 8000 : Math.max(0, Math.min(50000, Number(args.wait_ms) || 0));
        e.out = await s.claudeType(text.slice(0, 2000), why, wait);
        return e.out || '(nothing was printed)';
      } catch (x) {
        e.bad = true;
        e.out = (x as Error).message;
        throw x;
      } finally { this.draw(); }
    }
    throw new Error('Unknown tool');
  }

  private say(e: Omit<Entry, 'at'>): Entry {
    const x = { at: Date.now(), ...e };
    this.entries.push(x);
    if (this.entries.length > 500) this.entries.shift();
    this.draw();
    return x;
  }

  draw() {
    this.el.hidden = !this.on;
    if (!this.on) return;
    const s = this.app.active();
    const mine = this.app.tabs().filter((t) => this.allowed.has(t));
    this.top.replaceChildren(h('strong', {}, 'Claude'), h('span', { class: mine.length ? 'using' : '' }, mine.length ? `Can use ${mine.map((t) => t.name).join(', ')}` : 'No tab switched on'), h('span', { class: 'gap' }),
      s && s.target.type !== 'claude' ? h('button', { class: 'quiet', onclick: () => this.allow(s, !this.allowed.has(s)) }, this.allowed.has(s) ? `Take ${s.name} away` : `Let Claude use ${s.name}`) : '',
      h('button', { class: 'quiet', onclick: () => this.app.open() }, 'Open Claude Code'),
      h('button', { class: 'stop', disabled: !mine.length, onclick: () => this.stop() }, 'Stop Claude'));
    const end = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 30;
    this.list.replaceChildren(...this.entries.map((e) => h('div', { class: `did${e.bad ? ' bad' : ''}` },
      h('time', {}, new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })), h('span', { class: 'name' }, e.tab),
      h('div', {}, h('code', {}, e.did), e.why ? h('span', { class: 'why' }, e.why) : '', e.out ? h('pre', {}, e.out.trim().split('\n').slice(-6).join('\n')) : ''))),
    ...(this.entries.length ? [] : [h('p', { class: 'hint' }, 'Everything Claude reads and types is listed here. Nothing yet.')]));
    if (end) this.list.scrollTop = this.list.scrollHeight;
  }
}
