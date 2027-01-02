import { invoke } from './backend';
import { ACTIONS, applyShared, DEFAULT_RULES, PANEL_RULES, readHosts, shareable, type Action, type Host, type Rule, type Settings } from './config';
import { dialog, h, icon, toast } from './dom';
import { compile, match, patternError } from './highlight';
import { field, select } from './hostdialog';
import { combo, showKey } from './keys';
import { theme, THEMES } from './themes';
import license from '../LICENSE?raw';

interface Options {
  settings(): Settings; change(s: Settings): void; hosts(): Host[]; setHosts(h: Host[]): void;
  shells: [string, string][]; logDir: string; configDir: string; version: string;
  showPath(p: string): void; done(): void; claude(): string;
}

const SAMPLE = '2026-12-31 17:20:01 AHU-3 online at 10.20.0.14, retry 2, ERROR: sensor offline 00:1a:2b:3c:4d:5e';
const PANEL_SAMPLE = 'BLD990.AHU01.SAT (SUPPLY AIR TEMP) 78.4 DEG F *A* OPER';
let sample = SAMPLE;
let which: 'rules' | 'panelRules' = 'rules';

export function settingsDialog(o: Options) {
  const set = (part: Partial<Settings>) => o.change({ ...o.settings(), ...part });
  const pages: [string, () => (Node | string)[]][] = [['Look', look], ['Color rules', rules], ['Sessions and logs', sessions], ['Shortcuts', shortcuts], ['Move and sync', sync], ['Developer', developer], ['About', about]];
  const body = h('div', { class: 'page' });
  const nav = h('nav', {}, ...pages.map(([name], i) => h('button', { onclick: () => show(i) }, name)));
  const d = dialog('sheet settings', 'Settings', o.done, h('div', { class: 'settings-in' }, h('div', { class: 'settings-nav' }, h('h2', {}, 'Settings'), nav, h('small', {}, `Version ${o.version}`)), body,
    h('button', { class: 'icon-button x', 'aria-label': 'Close settings', onclick: () => d.close() }, icon('close'))));
  let page = 0;
  function show(i: number) {
    page = i;
    [...nav.children].forEach((b, n) => b.setAttribute('aria-current', String(n === i)));
    body.replaceChildren(h('h3', {}, pages[i][0]), ...pages[i][1]());
  }
  const again = () => show(page);

  const number = (value: number, min: number, max: number, done: (n: number) => void) => h('input', { type: 'number', value: String(value), min, max, onchange: (e: Event) => {
    const el = e.target as HTMLInputElement;
    const n = Math.min(max, Math.max(min, Number(el.value) || value));
    el.value = String(n);
    done(n);
  } });
  const check = (label: string, on: boolean, done: (v: boolean) => void) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: on, onchange: (e: Event) => done((e.target as HTMLInputElement).checked) }), label);

  function look(): Node[] {
    const s = o.settings();
    return [
      h('div', { class: 'themes', role: 'group', 'aria-label': 'Theme' }, ...THEMES.map((t) => {
        const c = t.colors as Record<string, string>;
        const line = (...parts: [string, string][]) => h('span', { class: 'line' }, ...parts.map(([color, words]) => { const e = h('i', {}, words); e.style.color = c[color]; return e; }));
        const b = h('button', { class: 'theme', 'aria-pressed': String(t.id === s.theme), onclick: () => { set({ theme: t.id }); again(); } },
          line(['green', '$ '], ['foreground', 'ping nas']), line(['cyan', '10.0.0.5 '], ['green', 'online']), line(['yellow', 'retry '], ['red', 'ERROR']), h('strong', {}, t.name));
        b.style.background = c.background;
        b.style.color = c.foreground;
        return b;
      })),
      h('div', { class: 'fields' },
        field('Font', h('input', { type: 'text', value: s.fontFamily, spellcheck: false, onchange: (e: Event) => set({ fontFamily: (e.target as HTMLInputElement).value.trim() || 'JetBrains Mono' }) }), 'Any monospace font on this computer'),
        field('Size', number(s.fontSize, 8, 40, (n) => set({ fontSize: n }))),
        field('Host list', select(s.sidebar, [['left', 'On the left'], ['right', 'On the right']], (v) => set({ sidebar: v as 'left' })))),
      check('Blinking cursor', s.cursorBlink, (v) => set({ cursorBlink: v })),
    ];
  }

  function rules(): (Node | string)[] {
    const s = o.settings();
    const colors = theme(s.theme).colors as Record<string, string>;
    const names = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta', 'white', 'brightBlack'];
    const labels: Record<string, string> = { white: 'White', brightBlack: 'Gray' };
    const preview = h('div', { class: 'preview', 'aria-live': 'polite' });
    const draw = () => {
      const now = o.settings();
      const hits = match(sample, compile(now.highlight ? (which === 'rules' ? now.rules : [...now.panelRules, ...now.rules]) : [], (n) => colors[n] ?? n)).sort((a, b) => a.start - b.start);
      const out: (string | Node)[] = [];
      let at = 0;
      for (const x of hits) {
        const e = h('b', {}, sample.slice(x.start, x.end));
        e.style.color = x.rule.color;
        out.push(sample.slice(at, x.start), e);
        at = x.end;
      }
      preview.replaceChildren(...out, sample.slice(at));
    };
    const edit = (i: number, part: Partial<Rule>) => { set({ [which]: o.settings()[which].map((r, n) => (n === i ? { ...r, ...part } : r)) }); draw(); };
    const move = (i: number) => { const r = [...s[which]]; [r[i - 1], r[i]] = [r[i], r[i - 1]]; set({ [which]: r }); again(); };
    const rows = s[which].map((r, i) => {
      const err = h('small', { class: 'problem' }, patternError(r.pattern));
      const chip = select(r.color, [...names, ...(names.includes(r.color) ? [] : [r.color])].map((n) => [n, labels[n] ?? n[0].toUpperCase() + n.slice(1)]), (v) => { chip.style.color = colors[v] ?? v; edit(i, { color: v }); });
      chip.style.color = colors[r.color] ?? r.color;
      chip.setAttribute('aria-label', 'Color');
      return h('div', { class: 'rule' },
        h('input', { type: 'checkbox', checked: r.on, 'aria-label': `Use ${r.name}`, onchange: (e: Event) => edit(i, { on: (e.target as HTMLInputElement).checked }) }),
        h('input', { type: 'text', value: r.name, placeholder: 'Name', 'aria-label': 'Name', oninput: (e: Event) => edit(i, { name: (e.target as HTMLInputElement).value }) }),
        h('input', { class: 'mono', type: 'text', value: r.pattern, placeholder: 'Regular expression', spellcheck: false, 'aria-label': 'Regular expression', oninput: (e: Event) => { const v = (e.target as HTMLInputElement).value; err.textContent = patternError(v); edit(i, { pattern: v }); } }),
        chip,
        h('label', { class: 'check', title: 'Match capitals and small letters alike' }, h('input', { type: 'checkbox', checked: !!r.ignoreCase, onchange: (e: Event) => edit(i, { ignoreCase: (e.target as HTMLInputElement).checked }) }), 'Any case'),
        h('button', { class: 'quiet', disabled: i === 0, title: 'Where two rules overlap, the higher one wins', onclick: () => move(i) }, 'Up'),
        h('button', { class: 'icon-button', 'aria-label': `Delete ${r.name}`, onclick: () => { set({ [which]: s[which].filter((_, n) => n !== i) }); again(); } }, icon('close')),
        err);
    });
    draw();
    return [
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Rules for' }, ...([['rules', 'Every session'], ['panelRules', 'Field panels']] as const).map(([k, l]) =>
        h('button', { 'aria-pressed': String(which === k), onclick: () => { which = k; sample = k === 'rules' ? SAMPLE : PANEL_SAMPLE; again(); } }, l))),
      which === 'panelRules' ? h('p', { class: 'note' }, 'Used in serial and telnet sessions, ahead of the rules for every session.') : '',
      check('Color the output', s.highlight, (v) => { set({ highlight: v }); draw(); }),
      field('Try your rules on a line', h('input', { class: 'mono', type: 'text', value: sample, spellcheck: false, oninput: (e: Event) => { sample = (e.target as HTMLInputElement).value; draw(); } })),
      preview, h('div', { class: 'rules' }, ...rows),
      h('div', { class: 'buttons start' },
        h('button', { class: 'quiet', onclick: () => { set({ [which]: [...o.settings()[which], { name: '', pattern: '', color: 'yellow', on: true }] }); again(); body.querySelector<HTMLElement>('.rule:last-child input[type=text]')?.focus(); } }, 'Add a rule'),
        h('button', { class: 'quiet', onclick: () => { const before = s[which]; set({ [which]: (which === 'rules' ? DEFAULT_RULES : PANEL_RULES).map((r) => ({ ...r })) }); again(); toast('Rules reset', { action: 'Undo', run: () => { set({ [which]: before }); again(); } }); } }, 'Reset to defaults')),
    ];
  }

  function sessions(): Node[] {
    const s = o.settings();
    return [
      check('Save a log of every new session', s.log, (v) => set({ log: v })),
      h('p', { class: 'note' }, 'Logs hold the output and what you type. In local and SSH sessions, typing at a password prompt is left out, but that can miss unusual prompts, and a password typed inside a command is saved like any other text.'),
      check('Log passwords too in serial and telnet sessions', s.logPasswords, (v) => set({ logPasswords: v })),
      h('div', { class: 'fields' }, field('Log folder', h('input', { type: 'text', value: s.logDir, placeholder: o.logDir, spellcheck: false, onchange: (e: Event) => set({ logDir: (e.target as HTMLInputElement).value.trim() }) }), undefined, 'wide'),
        h('div', { class: 'buttons start end' }, h('button', { class: 'quiet', onclick: async () => { const p = await invoke<string | null>('pick_folder'); if (p) { set({ logDir: p }); again(); } } }, 'Choose'), h('button', { class: 'quiet', onclick: () => o.showPath(o.settings().logDir || o.logDir) }, 'Open'))),
      h('hr'),
      h('div', { class: 'fields' },
        field('Local shell', select(s.shell, [['', `Automatic (${o.shells[0]?.[1] ?? 'none found'})`], ...o.shells, ...(s.shell && !o.shells.some((x) => x[0] === s.shell) ? [[s.shell, s.shell] as [string, string]] : [])], (v) => set({ shell: v }))),
        field('Default serial speed', number(s.baud, 50, 4000000, (n) => set({ baud: n }))),
        field('Enter sends (serial)', select(s.enter, [['cr', 'CR'], ['lf', 'LF'], ['crlf', 'CR LF']], (v) => set({ enter: v as 'cr' }))),
        field('Lines to keep', number(s.scrollback, 0, 200000, (n) => set({ scrollback: n })))),
      check('Open a local terminal at start', s.startLocal, (v) => set({ startLocal: v })),
    ];
  }

  function shortcuts(): Node[] {
    const s = o.settings();
    return [h('p', { class: 'note' }, 'Click a shortcut, then press the new keys. Esc cancels and Backspace turns it off. A shortcut takes those keys away from the programs you run.'),
      h('div', { class: 'keys' }, ...(Object.keys(ACTIONS) as Action[]).flatMap((a) => {
        const b = h('button', { class: 'key', onclick: () => {
          b.textContent = 'Press keys';
          b.classList.add('wait');
          const stop = () => { window.removeEventListener('keydown', press, true); b.removeEventListener('blur', cancel); };
          const cancel = () => { stop(); b.classList.remove('wait'); b.textContent = showKey(o.settings().keys[a]) || 'Off'; };
          const press = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') return cancel();
            const c = e.key === 'Backspace' && !e.ctrlKey && !e.altKey ? '' : combo(e);
            if (!c && e.key !== 'Backspace') return;
            if (c && !/^(Ctrl|Alt)\+/.test(c) && !/^(Shift\+)?F\d+$/.test(c)) { toast('Use Ctrl, Alt or an F key, so that normal typing still works', { bad: true }); return; }
            stop();
            const keys = { ...o.settings().keys, [a]: c };
            const other = (Object.keys(keys) as Action[]).find((k) => k !== a && c && keys[k] === c);
            if (other) { keys[other] = ''; toast(`${showKey(c)} was taken from "${ACTIONS[other][0]}"`); }
            set({ keys });
            again();
          };
          window.addEventListener('keydown', press, true);
          b.addEventListener('blur', cancel);
        } }, showKey(s.keys[a]) || 'Off');
        return [h('span', {}, ACTIONS[a][0]), b];
      }))];
  }

  function sync(): Node[] {
    const s = o.settings();
    const act = (f: () => Promise<void>) => () => f().catch((e) => toast(String(e), { bad: true }));
    return [
      h('h4', {}, 'Settings'),
      h('p', { class: 'note' }, 'Theme, color rules and shortcuts. These hold no addresses, so they can go on a public website.'),
      field('Get them from', h('input', { type: 'text', value: s.syncUrl, spellcheck: false, onchange: (e: Event) => set({ syncUrl: (e.target as HTMLInputElement).value.trim() }) })),
      h('div', { class: 'buttons start' },
        h('button', { class: 'primary', onclick: act(async () => { const before = o.settings(); o.change(applyShared(before, await invoke('fetch_settings', { url: before.syncUrl }))); again(); toast('Settings updated', { action: 'Undo', run: () => { o.change(before); again(); } }); }) }, 'Update from website'),
        h('button', { class: 'quiet', onclick: act(async () => { if (await invoke('save_file', { name: 'settings.json', value: shareable(o.settings()) })) toast('Saved. Put this file on your website to share it.'); }) }, 'Save to a file'),
        h('button', { class: 'quiet', onclick: act(async () => { const v = await invoke('open_file'); if (v) { const before = o.settings(); o.change(applyShared(before, v)); again(); toast('Settings loaded', { action: 'Undo', run: () => { o.change(before); again(); } }); } }) }, 'Load from a file')),
      h('hr'),
      h('h4', {}, 'Hosts'),
      h('p', { class: 'note' }, 'Names, addresses and user names, but no passwords. Keep this file private: it is a map of your networks.'),
      h('div', { class: 'buttons start' },
        h('button', { class: 'quiet', onclick: act(async () => { if (await invoke('save_file', { name: 'hosts.json', value: o.hosts() })) toast(`Saved ${o.hosts().length} hosts`); }) }, 'Save hosts to a file'),
        h('button', { class: 'quiet', onclick: act(async () => {
          const v = await invoke('open_file');
          if (!v) return;
          const add = readHosts(v);
          if (!add.length) throw 'There are no hosts in that file';
          const before = o.hosts();
          const ids = new Set(add.map((x) => x.id));
          o.setHosts([...before.filter((x) => !ids.has(x.id)), ...add]);
          toast(`Added ${add.length} hosts`, { action: 'Undo', run: () => o.setHosts(before) });
        }) }, 'Add hosts from a file')),
      h('hr'),
      h('div', { class: 'buttons start' }, h('button', { class: 'link', onclick: () => o.showPath(o.configDir) }, 'Open the folder with both files')),
    ];
  }

  function developer(): Node[] {
    const s = o.settings();
    return [
      h('p', { class: 'note' }, 'For testing and debugging. Claude Code can then read the tabs that you switch on, and type in the ones that are serial or telnet. What it reads goes to Anthropic, including addresses and point names.'),
      check('Let Claude Code connect to this app', s.devClaude, (v) => { set({ devClaude: v }); setTimeout(again, 400); }),
      ...(s.devClaude ? [
        h('p', { class: 'note' }, 'Every step shows in the Claude area under the terminal, where Stop Claude takes all tabs away at once. No tab is on until you choose it, and that ends when the tab closes. On a live panel, what it types acts on real equipment.'),
        h('p', { class: 'note' }, 'Open Claude Code in that area starts it beside your terminal, already connected. It has to be installed and signed in. To connect one that runs elsewhere:'),
        h('input', { class: 'mono', type: 'text', readOnly: true, 'aria-label': 'Command', value: `claude --mcp-config "${o.claude()}"`, onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
      ] : []),
    ];
  }

  function about(): Node[] {
    const source = 'https://github.com/kevinolson1836/ksq-terminal';
    return [
      h('p', { class: 'note' }, `K-Square Terminal ${o.version}`, h('br'), 'Copyright (C) 2027 Kevin Olson'),
      h('p', { class: 'note' }, 'This program is free software: you can redistribute it and modify it under the terms of the GNU General Public License, version 3. It comes with ABSOLUTELY NO WARRANTY, not even the implied warranty of merchantability or fitness for a particular purpose. The full license is below.'),
      h('div', { class: 'buttons start' }, h('button', { class: 'quiet', onclick: () => void invoke('open_link', { url: source }).catch((e) => toast(String(e), { bad: true })) }, 'Get the source code')),
      h('pre', { class: 'preview license', tabIndex: 0, 'aria-label': 'GNU General Public License, version 3' }, license),
    ];
  }

  show(0);
}
