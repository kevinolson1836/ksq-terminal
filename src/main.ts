import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke, type Port, type State, type Target } from './backend';
import { ACTIONS, address, applyShared, newId, readHosts, readSettings, type Action, type Host, type Settings } from './config';
import { dialog, h, icon, logo, toast } from './dom';
import { hostDialog } from './hostdialog';
import { actionFor, combo, showKey } from './keys';
import { leaveDialog, Tools } from './paneltools';
import { parseQuick } from './quickadd';
import { Session, type Hooks } from './session';
import { settingsDialog } from './settingsdialog';
import { theme } from './themes';

const state = await invoke<State>('get_state');
let settings = readSettings(state.settings);
const before = settings;
// The installer leaves new shared settings here, and they apply at the next start.
if (state.incoming) settings = applyShared(settings, state.incoming);
let hosts = readHosts(state.hosts);
let ports: Port[] = [];
let tabs: Session[] = [];
let active: Session | undefined;
const folded = new Set<string>(JSON.parse(localStorage.getItem('folded') ?? '[]'));

// ---------------------------------------------------------------- page

const filter = h('input', { class: 'filter', type: 'text', placeholder: 'Filter hosts', 'aria-label': 'Filter hosts', spellcheck: false, oninput: () => drawHosts() });
const list = h('div', { class: 'hosts' });
const tabbar = h('div', { class: 'tabs', role: 'tablist' });
const panes = h('div', { class: 'panes' });
const toolbox = h('aside', { class: 'tools', hidden: true, 'aria-label': 'Panel tools' });
const statusbar = h('footer', { class: 'status' });
const findbar = h('div', { class: 'findbar', hidden: true });
const app = document.querySelector('#app') as HTMLElement;
app.append(
  h('aside', { class: 'side' },
    h('div', { class: 'side-top' }, logo(), filter,
      h('button', { class: 'icon-button', title: `Add a host (${showKey(settings.keys.newHost)})`, 'aria-label': 'Add a host', onclick: () => run('newHost') }, icon('plus'))),
    list,
    h('div', { class: 'side-bottom' },
      h('button', { class: 'row', onclick: () => run('local') }, icon('shell'), h('span', { class: 'name' }, 'Local terminal'), h('kbd', { 'data-key': 'local' })),
      h('button', { class: 'row', onclick: () => run('settings') }, icon('gear'), h('span', { class: 'name' }, 'Settings'), h('kbd', { 'data-key': 'settings' })))),
  h('main', {}, tabbar, findbar, h('div', { class: 'work' }, panes, toolbox), statusbar),
);

const saveHosts = () => invoke('save_hosts', { value: hosts }).catch((e) => toast(String(e), { bad: true }));
const saveSettings = () => invoke('save_settings', { value: settings }).catch((e) => toast(String(e), { bad: true }));

function applyLook() {
  const t = theme(settings.theme);
  const r = document.documentElement.style;
  r.setProperty('--bg', t.colors.background!);
  r.setProperty('--fg', t.colors.foreground!);
  r.setProperty('--accent', t.accent);
  r.setProperty('--red', t.colors.red!);
  r.setProperty('--green', t.colors.green!);
  r.setProperty('--yellow', t.colors.yellow!);
  document.documentElement.classList.toggle('light', parseInt(t.colors.background!.slice(1, 3), 16) > 128);
  app.classList.toggle('side-right', settings.sidebar === 'right');
  for (const k of document.querySelectorAll<HTMLElement>('[data-key]')) k.textContent = showKey(settings.keys[k.dataset.key as Action]);
}

export function change(next: Settings) {
  settings = next;
  applyLook();
  for (const t of tabs) t.apply(settings);
  drawEmpty();
  void saveSettings();
}

// ---------------------------------------------------------------- sessions

const hooks: Hooks = {
  settings: () => settings,
  platform: state.platform,
  key: (e) => !handleKey(e),
  changed: () => { drawTabs(); drawStatus(); drawTools(); },
  finished: (s) => closeTab(s),
  leaving: (s, go) => leaveDialog(s, 'Log off anyway', go, () => active?.term.focus()),
  unreadable: (s) => toast(`${s.name} is sending unreadable text, so the speed may be wrong`, { bad: true, action: 'Find the speed', run: () => void findSpeed(s) }),
};

function open(name: string, target: Target) {
  const s = new Session(name, target, hooks);
  tabs.push(s);
  panes.append(s.el);
  activate(s);
  s.start();
  s.term.focus();
}

const openLocal = () => open('Local', { type: 'local', shell: settings.shell });

function openHost(x: Partial<Host>) {
  const name = x.name || x.host || x.device || 'Session';
  if (x.type === 'serial') {
    open(name, { type: 'serial', port: x.device!, baud: x.baud || settings.baud, framing: x.framing, flow: x.flow, enter: x.enter || settings.enter, echo: x.echo });
  } else if (x.type === 'telnet') {
    open(name, { type: 'telnet', host: x.host!, port: x.port, enter: x.enter, echo: x.echo });
  } else {
    open(name, { type: 'ssh', host: x.host!, user: x.user, port: x.port, key: x.key, jump: x.jump, legacy: x.legacy });
  }
}

function activate(s: Session | undefined) {
  active = s;
  if (closing && closing.s !== s) document.querySelector('.toast:not(:has(button))')?.remove();
  hideFind();
  for (const t of tabs) t.show(t === s);
  drawTabs();
  drawStatus();
  drawTools();
  drawEmpty();
}

const tools = new WeakMap<Session, Tools>();
function drawTools() {
  const s = active;
  const on = !!s?.panel && s.tools;
  const was = toolbox.hidden;
  toolbox.hidden = !on;
  if (on) {
    let t = tools.get(s);
    if (!t) tools.set(s, (t = new Tools(s)));
    if (toolbox.firstChild !== t.el) toolbox.replaceChildren(t.el);
    t.update();
  }
  if (was !== toolbox.hidden) s?.resize();
}

async function findSpeed(s: Session) {
  if (s.target.type !== 'serial') return toast('This works in a serial session');
  if (s.status !== 'open' || s.finding) return;
  const before = s.target.baud;
  const port = s.target.port;
  const found = await s.findSpeed();
  s.term.focus();
  if (!found) return toast('Nothing readable came back at any common speed. Check the cable and that the device has power.', { bad: true });
  const saved = hosts.find((x) => x.type === 'serial' && x.name === s.name && x.device === port && (x.baud || settings.baud) !== found);
  if (saved) toast(`${s.name} runs at ${found}`, { action: 'Save to this host', run: () => { hosts = hosts.map((x) => (x.id === saved.id ? { ...x, baud: found } : x)); void saveHosts(); drawHosts(); } });
  else toast(found === before ? `${found} is right` : `Speed found: ${found}`);
}

function closeTab(s: Session) {
  const i = tabs.indexOf(s);
  if (i < 0) return;
  tabs.splice(i, 1);
  s.close();
  if (active === s) activate(tabs[Math.min(i, tabs.length - 1)]);
  else drawTabs();
}

let closing: { s: Session; at: number } | undefined;
/** A live remote session needs a second press, since Ctrl+W is also "delete word" in most shells. */
function askClose(s: Session) {
  if (s.panel?.overrides.length) return leaveDialog(s, s.status === 'open' ? 'Disconnect anyway' : 'Close anyway', () => closeTab(s), () => active?.term.focus());
  const sure = s.status !== 'open' || s.target.type === 'local' || (closing?.s === s && Date.now() - closing.at < 3000);
  if (sure) return closeTab(s);
  closing = { s, at: Date.now() };
  toast(`Still connected to ${s.name}. Close it again to disconnect.`);
}

async function refreshPorts() {
  const next = await invoke<Port[]>('serial_ports').catch(() => ports);
  if (JSON.stringify(next) !== JSON.stringify(ports)) {
    ports = next;
    drawHosts();
  }
}

async function serial() {
  await refreshPorts();
  if (!ports.length) return toast(`No serial ports found. Plug in the adapter, then press ${showKey(settings.keys.serial)} again.`);
  if (ports.length === 1) return openPort(ports[0]);
  palette('Choose a serial port', ports.map((p) => ({ label: p.name, detail: `${p.label} · ${settings.baud}`.replace(/^ · /, ''), icon: 'serial', run: () => openPort(p) })));
}

function openPort(p: Port) {
  const saved = hosts.find((x) => x.type === 'serial' && x.device === p.name);
  openHost(saved ?? { type: 'serial', name: p.name, device: p.name });
}

// ---------------------------------------------------------------- hosts

function editHost(x?: Host) {
  const groups = [...new Set(hosts.map((y) => y.group).filter(Boolean))].sort();
  hostDialog({
    host: x, groups, ports, baud: settings.baud, done: () => active?.term.focus(),
    save: (next, connect) => {
      if (x) hosts = hosts.map((y) => (y.id === x.id ? { ...next, id: x.id } : y));
      else hosts = [...hosts, { ...next, id: newId() }];
      folded.delete(next.group);
      void saveHosts();
      drawHosts();
      if (connect) openHost(next);
      else toast(`Saved ${next.name}`);
    },
    remove: () => {
      const before = hosts;
      hosts = hosts.filter((y) => y.id !== x!.id);
      void saveHosts();
      drawHosts();
      toast(`Deleted ${x!.name}`, { action: 'Undo', run: () => { hosts = before; void saveHosts(); drawHosts(); } });
    },
  });
}

function drawHosts() {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = hosts.filter((x) => words.every((w) => `${x.name} ${address(x)} ${x.group}`.toLowerCase().includes(w)));
  const groups = new Map<string, Host[]>();
  for (const x of [...shown].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
  const names = [...groups.keys()].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b, undefined, { numeric: true }));
  const keep = (document.activeElement as HTMLElement | null)?.dataset?.focus;
  list.replaceChildren(
    ...names.map((g) => {
      const isOpen = !!words.length || !folded.has(g);
      return h('section', {},
        h('button', { class: `group${isOpen ? ' open' : ''}`, 'aria-expanded': String(isOpen), 'data-focus': `g:${g}`, onclick: () => {
          if (!folded.delete(g)) folded.add(g);
          localStorage.setItem('folded', JSON.stringify([...folded]));
          drawHosts();
        } }, icon('chevron'), h('span', { class: 'name' }, g || (names.length > 1 ? 'No group' : 'Hosts')), h('span', { class: 'count' }, String(groups.get(g)!.length))),
        ...(isOpen ? groups.get(g)!.map((x) => h('div', { class: 'host' },
          h('button', { class: 'row', title: address(x), 'data-focus': x.id, onclick: () => openHost(x) }, icon(x.type), h('span', { class: 'name' }, x.name), h('span', { class: 'addr' }, address(x))),
          h('button', { class: 'icon-button edit', 'aria-label': `Edit ${x.name}`, title: 'Edit', onclick: () => editHost(x) }, icon('edit')))) : []));
    }),
    ...(!hosts.length ? [h('p', { class: 'hint' }, 'No saved hosts yet. Press ', h('kbd', { 'data-key': 'newHost' }, showKey(settings.keys.newHost)), ' and type one, like ', h('code', {}, 'nas admin@10.0.0.5 #Home'))] : []),
    ...(hosts.length && !shown.length ? [h('p', { class: 'hint' }, 'No hosts match.')] : []),
    ...(ports.length && !words.length ? [h('section', {}, h('div', { class: 'group still' }, h('span', { class: 'name' }, 'Plugged in now')),
      ...ports.map((p) => h('div', { class: 'host' }, h('button', { class: 'row', title: p.label, 'data-focus': `p:${p.name}`, onclick: () => openPort(p) }, icon('serial'), h('span', { class: 'name' }, p.name.replace('/dev/', '')), h('span', { class: 'addr' }, p.label)))))] : []),
  );
  if (keep) list.querySelector<HTMLElement>(`[data-focus="${CSS.escape(keep)}"]`)?.focus();
}
filter.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { filter.value = ''; drawHosts(); active?.term.focus(); }
  if (e.key === 'Enter') list.querySelector<HTMLElement>('.host .row')?.click();
  if (e.key === 'ArrowDown') list.querySelector<HTMLElement>('.host .row')?.focus();
});
list.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const all = [...list.querySelectorAll<HTMLElement>('.group:not(.still), .host .row')];
  all[all.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
});

// ---------------------------------------------------------------- tabs, status, empty page

function drawTabs() {
  tabbar.replaceChildren(
    ...tabs.map((t) => h('div', { class: `tab${t === active ? ' active' : ''} ${t.status}${t.unread ? ' unread' : ''}` },
      h('button', { class: 'tab-name', role: 'tab', 'aria-selected': String(t === active), title: t.title || t.name, onclick: () => activate(t), onauxclick: (e: MouseEvent) => { if (e.button === 1) askClose(t); } },
        icon(t.target.type === 'local' ? 'shell' : t.target.type), h('span', {}, t.name)),
      h('button', { class: 'icon-button', 'aria-label': `Close ${t.name}`, tabindex: '-1', onclick: () => askClose(t) }, icon('close')))),
    h('button', { class: 'icon-button new-tab', title: `New local terminal (${showKey(settings.keys.local)})`, 'aria-label': 'New local terminal', onclick: openLocal }, icon('plus')),
  );
  tabbar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  document.title = active ? `${active.name} - K-Square Terminal` : 'K-Square Terminal';
}

const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 76800, 115200, 230400, 460800, 921600];

function drawStatus() {
  const s = active;
  statusbar.hidden = !s;
  if (!s) return;
  const t = s.target;
  const where = t.type === 'ssh' ? `${t.user ? `${t.user}@` : ''}${t.host}${t.port ? `:${t.port}` : ''}` : t.type === 'telnet' ? `${t.host}:${t.port ?? 23}` : t.type === 'serial' ? t.port : 'This computer';
  const words = { opening: 'Connecting', open: s.finding ? 'Finding the speed' : t.type === 'ssh' ? 'SSH' : t.type === 'telnet' ? 'Telnet' : 'Connected', ended: s.message || 'Ended' };
  statusbar.replaceChildren(
    h('span', { class: `state ${s.status}` }, words[s.status]),
    h('span', { class: 'where' }, where),
    h('span', { class: 'gap' }),
    s.panel && h('button', { class: `log${s.panel.overrides.length ? ' over' : s.panel.found ? ' on' : ''}`, 'aria-pressed': String(s.tools), title: `Overrides, live watch and checkout (${showKey(settings.keys.panel)})`, onclick: () => run('panel') },
      s.panel.overrides.length ? `${s.panel.overrides.length} overridden` : 'Panel tools') || '',
    t.type === 'serial' && h('button', { class: 'log', disabled: s.finding, title: `Tries each common speed (${showKey(settings.keys.findSpeed)})`, onclick: () => run('findSpeed') }, 'Find speed') || '',
    t.type === 'serial' && h('label', {}, 'Speed ', h('select', { 'aria-label': 'Speed', onchange: (e: Event) => { void s.setBaud(Number((e.target as HTMLSelectElement).value)); s.term.focus(); } },
      ...[...new Set([...BAUDS, t.baud])].sort((a, b) => a - b).map((b) => h('option', { value: String(b), selected: b === t.baud }, String(b))))) || '',
    s.log ? h('button', { class: `log${s.logging ? ' on' : ''}`, title: s.log, onclick: () => run('openLog') }, s.logging ? 'Logging' : 'Open log') : h('span', { class: 'log' }, 'Not logging'),
  );
}

const empty = h('div', { class: 'empty' });
panes.append(empty);
function drawEmpty() {
  empty.hidden = tabs.length > 0;
  empty.replaceChildren(logo(), h('dl', {}, ...(['local', 'newHost', 'serial', 'palette', 'settings'] as Action[]).flatMap((a) => [h('dt', {}, h('kbd', {}, showKey(settings.keys[a]))), h('dd', {}, h('button', { class: 'link', onclick: () => run(a) }, ACTIONS[a][0]))])));
}

// ---------------------------------------------------------------- search in the output

const findInput = h('input', { type: 'text', placeholder: 'Search the output', 'aria-label': 'Search the output', spellcheck: false, oninput: () => find(false, true) });
findbar.append(findInput,
  h('button', { class: 'quiet', onclick: () => find(true) }, 'Previous'), h('button', { class: 'quiet', onclick: () => find(false) }, 'Next'),
  h('button', { class: 'icon-button', 'aria-label': 'Close search', onclick: () => { hideFind(); active?.term.focus(); } }, icon('close')));
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') find(!e.shiftKey);
  if (e.key === 'Escape') { hideFind(); active?.term.focus(); }
});
function find(back: boolean, typing = false) {
  const c = theme(settings.theme);
  const o = { incremental: typing, decorations: { matchBackground: c.colors.selectionBackground!, matchOverviewRuler: c.accent, activeMatchBackground: c.accent, activeMatchColorOverviewRuler: c.accent } };
  const ok = back ? active?.search.findPrevious(findInput.value, { ...o, incremental: false }) : active?.search.findNext(findInput.value, o);
  findInput.classList.toggle('none', !!findInput.value && !ok);
}
function hideFind() {
  if (findbar.hidden) return;
  findbar.hidden = true;
  active?.search.clearDecorations();
}

// ---------------------------------------------------------------- command list

interface Item { label: string; detail?: string; icon?: string; key?: string; run: () => void }

function palette(label: string, items: Item[], direct?: (text: string) => Item | undefined) {
  let shown: Item[] = [];
  let at = 0;
  let chosen: Item | undefined;
  const input = h('input', { type: 'text', placeholder: label, 'aria-label': label, spellcheck: false, role: 'combobox', 'aria-expanded': 'true', oninput: () => { at = 0; draw(); } });
  const ul = h('ul', { role: 'listbox' });
  const d = dialog('palette', label, () => { active?.term.focus(); chosen?.run(); }, input, ul);
  const choose = (i: Item) => { chosen = i; d.close(); };
  function draw() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter((i) => words.every((w) => `${i.label} ${i.detail ?? ''}`.toLowerCase().includes(w)));
    const extra = input.value.trim() && direct?.(input.value);
    if (extra) shown = [...shown, extra];
    at = Math.max(0, Math.min(at, shown.length - 1));
    ul.replaceChildren(...shown.map((i, n) => h('li', { role: 'option', class: n === at ? 'on' : '', 'aria-selected': String(n === at), onclick: () => choose(i) }, i.icon ? icon(i.icon) : null, h('span', { class: 'name' }, i.label), h('span', { class: 'addr' }, i.detail ?? ''), i.key ? h('kbd', {}, i.key) : null)),
      ...(shown.length ? [] : [h('li', { class: 'none' }, 'Nothing matches')]));
    ul.children[at]?.scrollIntoView({ block: 'nearest' });
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length); draw(); }
    if (e.key === 'Enter' && shown[at]) { e.preventDefault(); choose(shown[at]); }
  });
  draw();
  input.focus();
}

function mainPalette() {
  palette('Find a host or command, or type an address', [
    ...hosts.map((x) => ({ label: x.name, detail: [x.group, address(x)].filter(Boolean).join(' · '), icon: x.type, run: () => openHost(x) })),
    ...ports.map((p) => ({ label: p.name, detail: p.label, icon: 'serial', run: () => openPort(p) })),
    ...state.shells.map(([id, label]) => ({ label, detail: 'Local', icon: 'shell', run: () => open(label.split('/').pop()!, { type: 'local', shell: id }) })),
    ...(Object.keys(ACTIONS) as Action[]).filter((a) => a !== 'palette').map((a) => ({ label: ACTIONS[a][0], key: showKey(settings.keys[a]), run: () => run(a) })),
    { label: 'Open the log folder', run: () => showPath(settings.logDir || state.logDir) },
  ], (text) => {
    const x = parseQuick(text);
    return x && /[@.:]|com\d|\/dev\//i.test(text) ? { label: `Connect to ${address(x as Host)}`, detail: 'Without saving', icon: x.type, run: () => openHost(x) } : undefined;
  });
}

const showPath = (path: string) => void invoke('show_path', { path }).catch((e) => toast(String(e), { bad: true }));

// ---------------------------------------------------------------- shortcuts

const actions: Record<Action, () => void> = {
  local: openLocal,
  serial: () => void serial(),
  newHost: () => editHost(),
  palette: mainPalette,
  settings: () => settingsDialog({
    settings: () => settings, change, shells: state.shells, logDir: state.logDir, configDir: state.configDir, version: state.version,
    hosts: () => hosts, setHosts: (x) => { hosts = x; void saveHosts(); drawHosts(); }, showPath, done: () => active?.term.focus(),
  }),
  close: () => { if (active) askClose(active); },
  duplicate: () => { if (active) open(active.name, active.target); },
  nextTab: () => step(1),
  prevTab: () => step(-1),
  find: () => { if (active) { findbar.hidden = false; findInput.select(); findInput.focus(); } },
  clear: () => active?.clear(),
  sendCtrlL: () => active?.type('\x0c'),
  openLog: () => { if (active?.log) showPath(active.log); else toast("This session isn't being logged"); },
  panel: () => { if (!active?.panel) return toast('The panel tools work in serial and telnet sessions'); active.tools = !active.tools; drawTools(); drawStatus(); if (!active.tools) active.term.focus(); },
  findSpeed: () => { if (active) void findSpeed(active); },
  sidebar: () => { app.classList.toggle('no-side'); active?.resize(); },
  bigger: () => size(settings.fontSize + 1),
  smaller: () => size(settings.fontSize - 1),
  resetSize: () => size(14),
};
function run(a: Action) { actions[a](); }
const size = (n: number) => change({ ...settings, fontSize: Math.min(40, Math.max(8, n)) });
const step = (n: number) => { if (tabs.length) activate(tabs[(tabs.indexOf(active!) + n + tabs.length) % tabs.length]); };

/** Runs the app's shortcut for a key press, if it has one. */
function handleKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return true;
  if (document.querySelector('dialog[open]')) return false;
  const pressed = combo(e, state.platform === 'macos');
  const stop = () => { e.preventDefault(); e.stopPropagation(); return true; };
  const a = actionFor(pressed, settings.keys);
  if (a) { run(a); return stop(); }
  if (/^(Ctrl|Alt)\+[1-9]$/.test(pressed) && tabs[Number(pressed.slice(-1)) - 1]) { activate(tabs[Number(pressed.slice(-1)) - 1]); return stop(); }
  const inTerminal = !!active && active.el.contains(e.target as Node);
  if (inTerminal) {
    // Copies when something is selected. Otherwise Ctrl+C still stops the running program.
    if (pressed === 'Ctrl+C' && (active!.copy() || e.metaKey)) return stop();
    if (pressed === 'Ctrl+Shift+C') { active!.copy(); return stop(); }
    if (pressed === 'Ctrl+V' || pressed === 'Ctrl+Shift+V') { void active!.paste(); return stop(); }
  } else if (pressed === 'F5' || pressed === 'Ctrl+R') return stop(); // a reload would drop every session
  return false;
}
window.addEventListener('keydown', handleKey, true);
window.addEventListener('contextmenu', (e) => { if (!(e.target as HTMLElement).closest('input, textarea')) e.preventDefault(); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/** Closing the window also disconnects, so it gets the same reminder, one panel at a time. */
const agreed = new WeakSet<Session>();
void getCurrentWindow().onCloseRequested((e) => {
  const s = tabs.find((t) => t.panel?.overrides.length && !agreed.has(t));
  tabs.forEach((t) => t.savePanel());
  if (!s) return;
  e.preventDefault();
  if (document.querySelector('dialog[open]')) return;
  activate(s);
  leaveDialog(s, 'Quit anyway', () => {
    agreed.add(s);
    if (tabs.some((t) => t.panel?.overrides.length && !agreed.has(t))) toast('Another panel has points overridden too. Close the window again to see it.');
    else void getCurrentWindow().destroy();
  }, () => active?.term.focus());
});

// ---------------------------------------------------------------- start

applyLook();
drawHosts();
drawTabs();
drawStatus();
drawEmpty();
await Promise.all(['400', '700'].map((w) => document.fonts.load(`${w} 14px "JetBrains Mono"`)));
if (settings.startLocal) openLocal();
if (state.incoming) {
  void saveSettings();
  toast('New settings installed', { action: 'Undo', run: () => change(before) });
}
state.notices.forEach((n) => toast(n, { bad: true }));
void refreshPorts();
window.addEventListener('focus', () => void refreshPorts());
setInterval(() => { if (document.hasFocus()) void refreshPorts(); }, 4000);
