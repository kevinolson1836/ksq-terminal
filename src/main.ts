import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke, type Port, type State, type Target } from './backend';
import { ACTIONS, address, applyShared, newId, readHosts, readSettings, type Action, type Host, type Settings } from './config';
import { flush, loadSaved } from './checkout';
import { flushNotes, loadNotes } from './notes';
import { Claude } from './claude';
import { dialog, h, icon, logo, toast } from './dom';
import { hostDialog } from './hostdialog';
import { actionFor, combo, showKey } from './keys';
import { logsDialog } from './logsdialog';
import { menu, menuOpen } from './menu';
import { checkoutsDialog, leaveDialog, Tools } from './paneltools';
import { parseQuick } from './quickadd';
import { Session, type Hooks } from './session';
import { settingsDialog } from './settingsdialog';
import { theme } from './themes';

const state = await invoke<State>('get_state');
const checkoutNotices = (await Promise.all([loadSaved(), loadNotes()].map((p) => p.catch((e) => [String(e)])))).flat();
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
const claude = new Claude({ tabs: () => tabs, id: idOf, active: () => active, open: () => openClaude(), changed: () => { drawTabs(); drawHeads(); claude.draw(); } });
const app = document.querySelector('#app') as HTMLElement;
app.append(
  h('aside', { class: 'side' },
    h('div', { class: 'side-top' }, logo(), filter,
      h('button', { class: 'icon-button', title: `Add a host (${showKey(settings.keys.newHost)})`, 'aria-label': 'Add a host', onclick: () => run('newHost') }, icon('plus'))),
    list,
    h('div', { class: 'side-bottom' },
      h('button', { class: 'row', onclick: () => run('local') }, icon('shell'), h('span', { class: 'name' }, 'Local terminal'), h('kbd', { 'data-key': 'local' })),
      h('button', { class: 'row', onclick: () => run('settings') }, icon('gear'), h('span', { class: 'name' }, 'Settings'), h('kbd', { 'data-key': 'settings' })))),
  h('div', { class: 'grip', title: 'Drag to resize, double-click for the normal width', onmousedown: (e: MouseEvent) => gripSide(e), ondblclick: () => sideWidth(SIDE) }),
  h('main', {}, tabbar, findbar, h('div', { class: 'work' }, panes, toolbox), claude.el, statusbar),
);

const SIDE = 248;
const sideNow = () => (app.querySelector('.side') as HTMLElement).offsetWidth;
/** The width is kept on this computer only, since it depends on the screen. */
function sideWidth(px: number) {
  const w = Math.round(Math.max(150, Math.min(px, innerWidth * 0.6)));
  app.style.setProperty('--side-width', `${w}px`);
  localStorage.setItem('side', String(w));
}
function gripSide(e: MouseEvent) {
  const from = sideNow();
  drag(e, (by) => sideWidth(from + (settings.sidebar === 'right' ? -by : by)));
}
sideWidth(Number(localStorage.getItem('side')) || SIDE);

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
  void claude.power(settings.devClaude);
  void saveSettings();
}

// ---------------------------------------------------------------- sessions

const hooks: Hooks = {
  settings: () => settings,
  platform: state.platform,
  key: (e) => !handleKey(e),
  changed: () => { drawTabs(); drawHeads(); drawStatus(); drawTools(); },
  finished: (s) => closeTab(s),
  leaving: (s, go) => leaveDialog(s, 'Log off anyway', go, () => active?.term.focus()),
  choose: (s) => toast(`Several saved checkouts fit panel ${s.panel!.instance}`, { action: 'Choose', run: () => checkoutsDialog(s) }),
  unreadable: (s) => toast(`${s.name} is sending unreadable text, so the speed may be wrong`, { bad: true, action: 'Find the speed', run: () => void findSpeed(s) }),
};

/** Opens a tab, or with `beside` a pane next to the terminal in use. */
function open(name: string, target: Target, beside = false, onEnd?: (message: string) => void) {
  const near = beside ? active : undefined;
  if (near && full(near)) return;
  const s = new Session(name, target, hooks);
  s.onEnd = onEnd;
  tabs.push(s);
  groups.set(s, { items: [s], sizes: [1] });
  s.el.addEventListener('focusin', () => { if (active !== s) activate(s); });
  panes.append(s.el);
  if (near) join(s, near);
  activate(s);
  s.start();
  s.term.focus();
  return s;
}

const openLocal = () => open('Local', { type: 'local', shell: settings.shell });

const sshTarget = (x: Partial<Host>) => ({ type: 'ssh' as const, host: x.host!, user: x.user, port: x.port, key: x.key, jump: x.jump, legacy: x.legacy });

function openHost(x: Partial<Host>, beside = false) {
  const name = x.name || x.host || x.device || 'Session';
  if (x.type === 'serial') {
    open(name, { type: 'serial', port: x.device!, baud: x.baud || settings.baud, framing: x.framing, flow: x.flow, enter: x.enter || settings.enter, echo: x.echo }, beside);
  } else if (x.type === 'telnet') {
    open(name, { type: 'telnet', host: x.host!, port: x.port, enter: x.enter, echo: x.echo }, beside);
  } else {
    open(name, sshTarget(x), beside);
  }
}

/** Claude Code next to the tab it is to work on. It asks before each step, unless told otherwise there. */
function openClaude() {
  if (active && active.target.type !== 'claude' && !claude.may(active)) claude.allow(active, true);
  open('Claude Code', { type: 'claude' }, !!active);
}

function activate(s: Session | undefined) {
  active = s;
  if (s) groups.get(s)!.last = s;
  if (closing && closing.s !== s) document.querySelector('.toast:not(:has(button))')?.remove();
  hideFind();
  layout();
  s?.term.focus();
  drawTabs();
  drawStatus();
  drawTools();
  claude.draw();
  drawEmpty();
}

// ---------------------------------------------------------------- side by side

/** Terminals that show together. Most have only one. */
interface Group { items: Session[]; sizes: number[]; last?: Session }
const groups = new WeakMap<Session, Group>();
const MOST = 4;

function full(near: Session) {
  const is = groups.get(near)!.items.length >= MOST;
  if (is) toast(`A split holds up to ${MOST} terminals`);
  return is;
}

const even = (g: Group) => { g.sizes = g.items.map(() => 1); };

/** Takes a terminal out of its group. Its tab moves behind the others, so that a group's tabs stay together. */
function part(s: Session) {
  const g = groups.get(s)!;
  if (g.items.length < 2) return;
  const last = tabs.filter((t) => t !== s && g.items.includes(t)).pop()!;
  g.items = g.items.filter((t) => t !== s);
  even(g);
  groups.set(s, { items: [s], sizes: [1] });
  tabs = tabs.filter((t) => t !== s);
  tabs.splice(tabs.indexOf(last) + 1, 0, s);
}

function join(s: Session, near: Session) {
  part(s);
  const g = groups.get(near)!;
  g.items.splice(g.items.indexOf(near) + 1, 0, s);
  even(g);
  groups.set(s, g);
  tabs = tabs.filter((t) => t !== s);
  tabs.splice(tabs.indexOf(near) + 1, 0, s);
}

/** Puts an open tab next to the terminal in use. */
function bring(s: Session) {
  if (!active || s === active || groups.get(active)!.items.includes(s) || full(active)) return;
  join(s, active);
  activate(s);
}

function layout() {
  const g = active && groups.get(active);
  const many = !!g && g.items.length > 1;
  for (const t of tabs) {
    t.el.classList.toggle('split', many && g.items.includes(t));
    t.el.classList.toggle('focus', t === active);
  }
  panes.querySelectorAll('.divider').forEach((d) => d.remove());
  const dividers = many ? g.items.slice(1).map((_, i) => divider(g, i)) : [];
  panes.append(...dividers);
  drawHeads();
  if (g) place(g);
  for (const t of tabs) t.show(!!g?.items.includes(t));
}

function place(g: Group) {
  const total = g.sizes.reduce((a, b) => a + b, 0);
  const dividers = panes.querySelectorAll<HTMLElement>('.divider');
  const tops = heads.children as HTMLCollectionOf<HTMLElement>;
  let left = 0;
  g.items.forEach((t, i) => {
    const width = (g.sizes[i] / total) * 100;
    Object.assign(t.el.style, g.items.length > 1 ? { left: `calc(${left}% + 10px)`, right: 'auto', width: `calc(${width}% - 15px)` } : { left: '', right: '', width: '' });
    if (tops[i]) Object.assign(tops[i].style, { left: `${left}%`, width: `${width}%` });
    left += width;
    if (dividers[i]) dividers[i].style.left = `${left}%`;
  });
}

/** A dot on the tabs that Claude may use. */
const claudeDot = (t: Session) => (claude.may(t) ? h('span', { class: 'claude-dot', title: 'Claude can use this tab' }) : null);
const look = (t: Session) => (t.target.type === 'local' ? 'shell' : t.target.type === 'claude' ? 'spark' : t.target.type);
const heads = h('div', { class: 'heads' });
panes.append(heads);
let headed = '';
/** In a split, each terminal has its own bar with its name and an x, exactly as wide as the terminal. */
function drawHeads() {
  const g = active && groups.get(active);
  const items = g && g.items.length > 1 ? g.items : [];
  const now = JSON.stringify(items.map((t) => [idOf(t), t.name, t.title, t.status, t === active, claude.may(t)]));
  if (now === headed) return;
  headed = now;
  heads.replaceChildren(...items.map((t) => h('div', { class: `head${t === active ? ' active' : ''} ${t.status}`, title: t.title || t.name, onmousedown: (e: MouseEvent) => { if (e.button === 0 && !(e.target as HTMLElement).closest('button')) { e.preventDefault(); activate(t); } }, oncontextmenu: (e: MouseEvent) => tabMenu(e, t) },
    icon(look(t)), h('span', { class: 'name' }, t.name), claudeDot(t), h('span', { class: 'gap' }),
    h('button', { class: 'icon-button', 'aria-label': `Close ${t.name}`, title: 'Close', onclick: () => askClose(t, true) }, icon('close')))));
  if (g) place(g);
}

/** Follows the mouse until the button is let go. */
function drag(e: MouseEvent, moved: (by: number) => void, done = () => {}) {
  if (e.button !== 0) return;
  e.preventDefault();
  const move = (m: MouseEvent) => {
    m.preventDefault();
    if (!m.buttons) return up();
    moved(m.clientX - e.clientX);
  };
  const up = () => {
    window.removeEventListener('mousemove', move, true);
    window.removeEventListener('mouseup', up, true);
    done();
    active?.term.focus();
  };
  window.addEventListener('mousemove', move, true);
  window.addEventListener('mouseup', up, true);
}

function divider(g: Group, i: number) {
  const d = h('div', { class: 'divider', title: 'Drag to resize, double-click for equal widths', ondblclick: () => { even(g); place(g); } });
  d.addEventListener('mousedown', (e) => {
    const total = g.sizes.reduce((a, b) => a + b, 0);
    const [a, b] = [g.sizes[i], g.sizes[i + 1]];
    const least = Math.min(total * 0.12, (a + b) / 2);
    drag(e, (px) => {
      g.sizes[i] = Math.max(least, Math.min(a + b - least, a + (px / panes.clientWidth) * total));
      g.sizes[i + 1] = a + b - g.sizes[i];
      place(g);
    });
  });
  return d;
}

function split() {
  if (!active) return openLocal();
  const near = active;
  if (full(near)) return;
  const t = near.target;
  palette(`Show beside ${near.name}`, [
    { label: 'New local terminal', icon: 'shell', run: () => open('Local', { type: 'local', shell: settings.shell }, true) },
    ...(t.type === 'ssh' || t.type === 'telnet' ? [{ label: `${near.name} again`, detail: 'A second session', icon: t.type, run: () => open(near.name, t, true) }] : []),
    ...tabs.filter((s) => !groups.get(near)!.items.includes(s)).map((s) => ({ label: s.name, detail: 'Open tab', icon: look(s), run: () => bring(s) })),
    ...hosts.map((x) => ({ label: x.name, detail: [x.group, address(x)].filter(Boolean).join(' · '), icon: x.type, run: () => openHost(x, true) })),
    ...ports.map((p) => ({ label: p.name, detail: p.label, icon: 'serial', run: () => openPort(p, true) })),
  ]);
}

function unsplit(s: Session) {
  if (groups.get(s)!.items.length < 2) return toast("This terminal isn't in a split");
  part(s);
  activate(s);
}

const tools = new WeakMap<Session, Tools>();
function drawTools() {
  const s = active;
  const on = !!s?.panel && s.tools;
  const was = toolbox.hidden;
  toolbox.hidden = !on;
  if (on) {
    let t = tools.get(s);
    if (!t) tools.set(s, (t = new Tools(s, () => run('panel'))));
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
  s.term.focus();
  const found = await s.findSpeed();
  if (found === 'stopped') return;
  if (!found) return toast('Nothing readable came back at any common speed. Check the cable and that the device has power.', { bad: true });
  const saved = hosts.find((x) => x.type === 'serial' && x.name === s.name && x.device === port && (x.baud || settings.baud) !== found);
  if (saved) toast(`${s.name} runs at ${found}`, { action: 'Save to this host', run: () => { hosts = hosts.map((x) => (x.id === saved.id ? { ...x, baud: found } : x)); void saveHosts(); drawHosts(); } });
  else toast(found === before ? `${found} is right` : `Speed found: ${found}`);
}

function closeTab(s: Session) {
  const i = tabs.indexOf(s);
  if (i < 0) return;
  const g = groups.get(s)!;
  const at = g.items.indexOf(s);
  g.items = g.items.filter((t) => t !== s);
  even(g);
  tabs.splice(i, 1);
  s.close();
  // In a split, the terminal next to it takes over.
  activate(active === s ? g.items[Math.min(at, g.items.length - 1)] ?? tabs[Math.min(i, tabs.length - 1)] : active);
}

let closing: { s: Session; at: number } | undefined;
/** With the keyboard, a live remote session needs a second press, since Ctrl+W is also "delete word" in most shells. */
function askClose(s: Session, mouse = false) {
  if (s.panel?.overrides.length) return leaveDialog(s, s.status === 'open' ? 'Disconnect anyway' : 'Close anyway', () => closeTab(s), () => active?.term.focus());
  const sure = mouse || s.status !== 'open' || s.target.type === 'local' || s.target.type === 'claude' || (closing?.s === s && Date.now() - closing.at < 3000);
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

function openPort(p: Port, beside = false) {
  const saved = hosts.find((x) => x.type === 'serial' && x.device === p.name);
  openHost(saved ?? { type: 'serial', name: p.name, device: p.name }, beside);
}

// ---------------------------------------------------------------- hosts

function editHost(x?: Host) {
  const names = [...new Set(hosts.map((y) => y.group).filter(Boolean))].sort();
  hostDialog({
    host: x, groups: names, ports, baud: settings.baud, done: () => active?.term.focus(),
    save: (form, then) => {
      const next = { ...form, id: x?.id ?? newId() };
      hosts = x ? hosts.map((y) => (y.id === x.id ? next : y)) : [...hosts, next];
      folded.delete(next.group);
      void saveHosts();
      drawHosts();
      if (then === 'connect') openHost(next);
      else if (then === 'key') void setupKey(next);
      else toast(`Saved ${next.name}`);
    },
    remove: () => removeHost(x!),
  });
}

function removeHost(x: Host) {
  const at = hosts.findIndex((y) => y.id === x.id);
  hosts = hosts.filter((y) => y.id !== x.id);
  void saveHosts();
  drawHosts();
  toast(`Deleted ${x.name}`, { action: 'Undo', run: () => { hosts = [...hosts.slice(0, at), x, ...hosts.slice(at)]; void saveHosts(); drawHosts(); } });
}

/** Makes a key if there is none, and puts it on the host. ssh itself asks for the password, in a tab. */
async function setupKey(x: Host) {
  const bad = (e: unknown) => toast(String(e), { bad: true });
  const works = (key?: string) => invoke<boolean>('key_works', { target: { ...sshTarget(x), ...(key && { key }) } });
  let key: { path: string; made: boolean; locked: boolean };
  const done = async (): Promise<boolean> => {
    let ok = await works();
    if (!ok && !x.key && (await works(key.path))) {
      // The usual key isn't tried for this host, so it is named in the host's settings.
      ok = true;
      hosts = hosts.map((y) => (y.id === x.id ? { ...y, key: key.path } : y));
      x = { ...x, key: key.path };
      void saveHosts();
    }
    return ok;
  };
  toast(`Checking ${x.name}…`);
  try {
    key = await invoke('prepare_key', { target: sshTarget(x) });
    if (!key.made && (await done())) return toast(`${x.name} already lets you in without a password`);
  } catch (e) { return bad(e); }
  document.querySelector('.toast')?.remove();
  const tab = open(x.name, { ...sshTarget(x), install: key.path }, false, async (message) => {
    if (message !== 'Session finished') return toast(`The key wasn't added to ${x.name}. The tab shows why.`, { bad: true });
    toast(`Checking ${x.name}…`);
    try {
      if (await done()) {
        if (tab) closeTab(tab);
        toast(`${x.name} now lets you in without a password`, { action: 'Connect', run: () => openHost(x) });
      } else {
        toast(key.locked ? `The key is on ${x.name}, but it has a passphrase, so ssh asks for that instead. Adding it to your SSH agent stops that.`
          : `The key is on ${x.name}, but it still asks for a password. Its SSH server may not allow keys.`, { bad: true });
      }
    } catch (e) { bad(e); }
  });
}

const showLogs = (x: Host) => void logsDialog(x, { logDir: settings.logDir, show: showPath, done: () => active?.term.focus() }).catch((e) => toast(String(e), { bad: true }));

function hostMenu(e: MouseEvent, x: Host) {
  e.preventDefault();
  pick(x.id);
  menu(e, [
    { label: 'Connect', run: () => openHost(x) },
    !!active && { label: 'Open side by side', run: () => openHost(x, true) },
    null,
    { label: 'Edit', run: () => editHost(x) },
    { label: 'Logs', run: () => showLogs(x) },
    x.type === 'ssh' && { label: 'Set up passwordless login', run: () => void setupKey(x) },
    null,
    { label: 'Delete', bad: true, run: () => removeHost(x) },
  ]);
}

let picked = '';
function pick(id: string) {
  picked = id;
  for (const r of list.querySelectorAll<HTMLElement>('.host .row')) r.classList.toggle('on', r.dataset.focus === id);
}
/** One click picks a host and two connect. Enter on a picked host also connects, and arrives as a click without a count. */
const connects = (id: string, go: () => void) => ({
  'data-focus': id,
  onclick: (e: MouseEvent) => { if (menuOpen()) return; pick(id); (e.currentTarget as HTMLElement).focus(); if (e.detail === 0) go(); },
  ondblclick: go,
});

function drawHosts() {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = hosts.filter((x) => words.every((w) => `${x.name} ${address(x)} ${x.group}`.toLowerCase().includes(w)));
  const byGroup = new Map<string, Host[]>();
  for (const x of [...shown].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) byGroup.set(x.group, [...(byGroup.get(x.group) ?? []), x]);
  const names = [...byGroup.keys()].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b, undefined, { numeric: true }));
  const keep = (document.activeElement as HTMLElement | null)?.dataset?.focus;
  list.replaceChildren(
    ...names.map((g) => {
      const isOpen = !!words.length || !folded.has(g);
      return h('section', {},
        h('button', { class: `group${isOpen ? ' open' : ''}`, 'aria-expanded': String(isOpen), 'data-focus': `g:${g}`, onclick: () => {
          if (!folded.delete(g)) folded.add(g);
          localStorage.setItem('folded', JSON.stringify([...folded]));
          drawHosts();
        } }, icon('chevron'), h('span', { class: 'name' }, g || (names.length > 1 ? 'No group' : 'Hosts')), h('span', { class: 'count' }, String(byGroup.get(g)!.length))),
        ...(isOpen ? byGroup.get(g)!.map((x) => h('div', { class: 'host', oncontextmenu: (e: MouseEvent) => hostMenu(e, x) },
          h('button', { class: `row${x.id === picked ? ' on' : ''}`, title: `${address(x)}\nDouble-click to connect`, ...connects(x.id, () => openHost(x)) }, icon(x.type), h('span', { class: 'name' }, x.name), h('span', { class: 'addr' }, address(x))),
          h('button', { class: 'icon-button edit', 'aria-label': `Edit ${x.name}`, title: 'Edit', onclick: () => editHost(x) }, icon('edit')))) : []));
    }),
    ...(!hosts.length ? [h('p', { class: 'hint' }, 'No saved hosts yet. Press ', h('kbd', { 'data-key': 'newHost' }, showKey(settings.keys.newHost)), ' and type one, like ', h('code', {}, 'nas admin@10.0.0.5 #Home'))] : []),
    ...(hosts.length && !shown.length ? [h('p', { class: 'hint' }, 'No hosts match.')] : []),
    ...(ports.length && !words.length ? [h('section', {}, h('div', { class: 'group still' }, h('span', { class: 'name' }, 'Plugged in now')),
      ...ports.map((p) => h('div', { class: 'host' }, h('button', { class: `row${picked === `p:${p.name}` ? ' on' : ''}`, title: `${p.label}\nDouble-click to connect`, ...connects(`p:${p.name}`, () => openPort(p)) }, icon('serial'), h('span', { class: 'name' }, p.name.replace('/dev/', '')), h('span', { class: 'addr' }, p.label)))))] : []),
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

/** Whether a tab is part of the split that is showing. */
const together = (t: Session) => !!active && groups.get(active)!.items.length > 1 && groups.get(active)!.items.includes(t);

/** What the tab bar shows: one tab for each terminal, and one for each split. */
const units = () => [...new Set(tabs.map((t) => groups.get(t)!))];

function tabMenu(e: MouseEvent, t: Session) {
  e.preventDefault();
  menu(e, [
    !!active && !together(t) && t !== active && { label: `Show beside ${active.name}`, run: () => bring(t) },
    groups.get(t)!.items.length > 1 && { label: 'Take out of the split', run: () => unsplit(t) },
    claude.on && t.target.type !== 'claude' && { label: claude.may(t) ? 'Take this tab away from Claude' : 'Let Claude use this tab', run: () => claude.allow(t, !claude.may(t)) },
    t.target.type !== 'serial' && !t.onEnd && { label: 'Open again', run: () => open(t.name, t.target) },
    null,
    { label: 'Close', run: () => askClose(t, true) },
  ]);
}

function splitMenu(e: MouseEvent, g: Group) {
  e.preventDefault();
  menu(e, [
    { label: 'Separate into tabs', run: () => { const keep = g.last ?? g.items[0]; [...g.items].slice(1).reverse().forEach(part); activate(keep); } },
    null,
    { label: `Close all ${g.items.length}`, run: () => {
      for (const t of [...g.items]) if (!t.panel?.overrides.length) closeTab(t);
      if (g.items.length) { activate(g.items[0]); askClose(g.items[0], true); }
    } },
  ]);
}

const ids = new WeakMap<Session, string>();
function idOf(t: Session) {
  if (!ids.has(t)) ids.set(t, newId());
  return ids.get(t)!;
}
let drawn = '';
function drawTabs() {
  // A redraw in the middle of a click would swallow it, so this happens only when a tab has changed.
  const now = JSON.stringify([settings.keys.local, settings.keys.split, settings.keys.panel, !!active, !!active?.panel, active?.tools, ...units().map((g) => [g.items.includes(active!), ...g.items.map((t) => [idOf(t), t.name, t.title, t.status, t.unread, claude.may(t)])])]);
  document.title = active ? `${active.name} - K-Square Terminal` : 'K-Square Terminal';
  if (now === drawn) return;
  drawn = now;
  tabbar.replaceChildren(
    ...units().map((g) => {
      const on = g.items.includes(active!);
      const t = g.items[0];
      const many = g.items.length > 1;
      const names = g.items.map((x) => x.name).join(' | ');
      return h('div', { class: `tab${on ? ' active' : ''}${many ? ' many' : ` ${t.status}`}${g.items.some((x) => x.unread) ? ' unread' : ''}`, oncontextmenu: (e: MouseEvent) => (many ? splitMenu(e, g) : tabMenu(e, t)) },
        h('button', { class: 'tab-name', role: 'tab', 'aria-selected': String(on), title: many ? names : t.title || t.name, onclick: () => { if (!menuOpen()) activate(g.last && g.items.includes(g.last) ? g.last : t); }, onauxclick: (e: MouseEvent) => { if (e.button === 1 && !many) askClose(t, true); } },
          icon(many ? 'split' : look(t)), h('span', {}, names), ...g.items.filter((x) => claude.may(x)).slice(0, 1).map(claudeDot)),
        // A split is closed one terminal at a time, with the x on each.
        many ? null : h('button', { class: 'icon-button', 'aria-label': `Close ${t.name}`, tabindex: '-1', onclick: () => askClose(t, true) }, icon('close')));
    }),
    h('button', { class: 'icon-button new-tab', title: `New local terminal (${showKey(settings.keys.local)})`, 'aria-label': 'New local terminal', onclick: openLocal }, icon('plus')),
    active ? h('button', { class: 'icon-button', title: `${ACTIONS.split[0]} (${showKey(settings.keys.split)})`, 'aria-label': ACTIONS.split[0], onclick: () => run('split') }, icon('split')) : '',
    active?.panel ? h('button', { class: 'tools-button', 'aria-pressed': String(active.tools), title: `Overrides, live watch, checkout, panel settings and notes (${showKey(settings.keys.panel)})`, onclick: () => run('panel') }, icon('panel'), 'Panel tools') : '',
  );
  tabbar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
    s.panel?.overrides.length && h('button', { class: 'log over', title: 'Points that you commanded and have not released', onclick: () => { s.tools = true; drawTools(); drawTabs(); tools.get(s)!.go('overrides'); } }, `${s.panel.overrides.length} overridden`) || '',
    t.type === 'serial' && h('button', { class: 'log', disabled: s.finding, title: `Steps through the common speeds as you press Enter (${showKey(settings.keys.findSpeed)})`, onclick: () => run('findSpeed') }, 'Find speed') || '',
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
    hosts: () => hosts, setHosts: (x) => { hosts = x; void saveHosts(); drawHosts(); }, showPath, done: () => active?.term.focus(), claude: () => claude.config,
  }),
  close: () => { if (active) askClose(active); },
  split,
  unsplit: () => { if (active) unsplit(active); },
  duplicate: () => { if (active) open(active.name, active.target); },
  nextTab: () => step(1),
  prevTab: () => step(-1),
  find: () => { if (active) { findbar.hidden = false; findInput.select(); findInput.focus(); } },
  clear: () => active?.clear(),
  sendCtrlL: () => active?.type('\x0c'),
  openLog: () => { if (active?.log) showPath(active.log); else toast("This session isn't being logged"); },
  panel: () => { if (!active?.panel) return toast('The panel tools work in serial and telnet sessions'); active.tools = !active.tools; drawTools(); drawTabs(); if (!active.tools) active.term.focus(); },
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
  if (menuOpen() || document.querySelector('dialog[open]')) return false;
  const pressed = combo(e, state.platform === 'macos');
  const stop = () => { e.preventDefault(); e.stopPropagation(); return true; };
  const a = actionFor(pressed, settings.keys);
  if (a) { run(a); return stop(); }
  if (/^(Ctrl|Alt)\+[1-9]$/.test(pressed) && units()[Number(pressed.slice(-1)) - 1]) { const g = units()[Number(pressed.slice(-1)) - 1]; activate(g.last && g.items.includes(g.last) ? g.last : g.items[0]); return stop(); }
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
void getCurrentWindow().onCloseRequested(async (e) => {
  const s = tabs.find((t) => t.panel?.overrides.length && !agreed.has(t));
  tabs.forEach((t) => t.savePanel());
  if (!s) { await Promise.all([flush(), flushNotes()]); return; }
  e.preventDefault();
  if (document.querySelector('dialog[open]')) return;
  activate(s);
  leaveDialog(s, 'Quit anyway', () => {
    agreed.add(s);
    if (tabs.some((t) => t.panel?.overrides.length && !agreed.has(t))) toast('Another panel has points overridden too. Close the window again to see it.');
    else void Promise.all([flush(), flushNotes()]).then(() => getCurrentWindow().destroy());
  }, () => active?.term.focus());
});

// ---------------------------------------------------------------- start

applyLook();
void claude.power(settings.devClaude);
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
[...state.notices, ...checkoutNotices].forEach((n) => toast(n, { bad: true }));
void refreshPorts();
window.addEventListener('focus', () => void refreshPorts());
setInterval(() => { if (document.hasFocus()) void refreshPorts(); }, 4000);
