/** What is saved in settings.json and hosts.json. */

export interface Rule { name: string; pattern: string; color: string; ignoreCase?: boolean; on: boolean }

export interface Settings {
  theme: string;
  fontFamily: string;
  fontSize: number;
  sidebar: 'left' | 'right';
  scrollback: number;
  cursorBlink: boolean;
  startLocal: boolean;
  shell: string;
  baud: number;
  enter: 'cr' | 'lf' | 'crlf';
  log: boolean;
  logDir: string;
  highlight: boolean;
  rules: Rule[];
  /** Color rules for field panels. They come before the others, in serial and telnet sessions. */
  panelRules: Rule[];
  logPasswords: boolean;
  /** The developer link that lets Claude Code use tabs. */
  devClaude: boolean;
  keys: Record<Action, string>;
  syncUrl: string;
}

export interface Host {
  id: string;
  type: 'ssh' | 'serial' | 'telnet';
  name: string;
  group: string;
  // ssh, and telnet for the first and third
  host?: string; user?: string; port?: number; key?: string; jump?: string; legacy?: boolean;
  // serial
  device?: string; baud?: number; framing?: string; flow?: string; enter?: string; echo?: boolean;
}

export const ACTIONS = {
  local: ['New local terminal', 'Ctrl+L'],
  serial: ['Connect to serial', 'Ctrl+S'],
  newHost: ['Add a host', 'Ctrl+N'],
  palette: ['Find a host or command', 'Ctrl+Shift+P'],
  settings: ['Settings', 'Ctrl+,'],
  close: ['Close tab', 'Ctrl+W'],
  split: ['Split side by side', 'Ctrl+Shift+S'],
  unsplit: ['Take this terminal out of the split', 'Ctrl+Shift+X'],
  duplicate: ['Open this session again', 'Ctrl+Shift+D'],
  nextTab: ['Next tab', 'Ctrl+ArrowRight'],
  prevTab: ['Previous tab', 'Ctrl+ArrowLeft'],
  find: ['Search the output', 'Ctrl+Shift+F'],
  clear: ['Clear the screen and scrollback', 'Ctrl+Shift+K'],
  sendCtrlL: ['Send Ctrl+L to the session', 'Ctrl+Shift+L'],
  openLog: ["Open this session's log", 'Ctrl+Shift+O'],
  panel: ['Show or hide the panel tools', 'Ctrl+Shift+E'],
  findSpeed: ['Find the serial speed', 'Ctrl+Shift+U'],
  sidebar: ['Show or hide the host list', 'Ctrl+Shift+B'],
  bigger: ['Bigger text', 'Ctrl+='],
  smaller: ['Smaller text', 'Ctrl+-'],
  resetSize: ['Normal text size', 'Ctrl+0'],
} as const;
export type Action = keyof typeof ACTIONS;

const IP = String.raw`\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5}|/\d{1,2})?\b`;

export const DEFAULT_RULES: Rule[] = [
  { name: 'Errors', pattern: String.raw`\b(error|errors|fail|failed|failure|fatal|critical|denied|refused|unreachable|timed? ?out|offline|down|alarm)\b`, color: 'red', ignoreCase: true, on: true },
  { name: 'Warnings', pattern: String.raw`\b(warn|warning|deprecated|retry|retrying|degraded|unknown)\b`, color: 'yellow', ignoreCase: true, on: true },
  { name: 'Good', pattern: String.raw`\b(ok|success|successful|passed|connected|online|up|ready|enabled|active)\b`, color: 'green', ignoreCase: true, on: true },
  { name: 'IP addresses', pattern: IP, color: 'cyan', on: true },
  { name: 'MAC addresses', pattern: String.raw`\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b`, color: 'magenta', ignoreCase: true, on: true },
  { name: 'Dates and times', pattern: String.raw`\b\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?Z?\b|\b\d\d:\d\d:\d\d(?:\.\d+)?\b`, color: 'blue', on: true },
];

/** Status and priority codes in point reports, from the APOGEE field panel manual. */
export const PANEL_RULES: Rule[] = [
  { name: 'Menus (so that the word Alarm in one is not red)', pattern: String.raw`^>[A-Za-z_]\w*(?:, ?[A-Za-z_]\w*)+[,?]`, color: 'white', on: true },
  { name: 'Alarm, failed, trouble', pattern: String.raw`\*(?:A\d?P?|AC|P?F|T)\*`, color: 'red', on: true },
  { name: 'Hand, out of service, off', pattern: String.raw`\*(?:HAND|ACK|ODSB|PDSB|P|O)\*|-[O0]-`, color: 'yellow', on: true },
  { name: 'Normal', pattern: '-N-', color: 'green', on: true },
  { name: 'Operator priority', pattern: String.raw`\b(?:OPER|BN0?8)(?=\s*$)`, color: 'magenta', on: true },
  { name: 'Other priorities', pattern: String.raw`\b(?:SMOKE|EMER|PDL|BN\d{1,2})(?=\s*$)`, color: 'yellow', on: true },
  { name: 'Commanded', pattern: String.raw`\bcommanded to .+$`, color: 'magenta', on: true },
  { name: 'Released', pattern: String.raw`\breleased\b`, color: 'green', on: true },
];

export const defaults = (): Settings => ({
  theme: 'ksquare',
  fontFamily: 'JetBrains Mono',
  fontSize: 14,
  sidebar: 'left',
  scrollback: 10000,
  cursorBlink: true,
  startLocal: true,
  shell: '',
  baud: 115200,
  enter: 'cr',
  log: true,
  logDir: '',
  highlight: true,
  rules: DEFAULT_RULES.map((r) => ({ ...r })),
  panelRules: PANEL_RULES.map((r) => ({ ...r })),
  logPasswords: true,
  devClaude: false,
  keys: Object.fromEntries(Object.entries(ACTIONS).map(([k, v]) => [k, v[1]])) as Record<Action, string>,
  syncUrl: 'https://www.kevinolson.org/terminal/settings.json',
});

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Patterns that were defaults before. A saved copy that was never changed gets the newer one. */
const OLDER: Record<string, string> = {
  [String.raw`\*(?:A\d?|AC|F|T)\*`]: PANEL_RULES[1].pattern,
  [String.raw`\*(?:A\d?P?|AC|F|T)\*`]: PANEL_RULES[1].pattern,
  [String.raw`\*(?:HAND|ACK|ODSB|PDSB|PF?|O)\*|-[O0]-`]: PANEL_RULES[2].pattern,
  [String.raw`^>[A-Za-z_]+(?:, ?[A-Za-z_]+)+[,?]`]: PANEL_RULES[0].pattern,
};

/** Saved values over the defaults. Anything of the wrong kind is ignored. */
export function readSettings(saved: unknown): Settings {
  const s = obj(saved);
  const out = defaults();
  for (const k of Object.keys(out) as (keyof Settings)[]) {
    if (k === 'rules' || k === 'panelRules' || k === 'keys' || typeof s[k] !== typeof out[k]) continue;
    (out as unknown as Record<string, unknown>)[k] = s[k];
  }
  for (const k of ['rules', 'panelRules'] as const) {
    const list = s[k];
    if (Array.isArray(list)) {
      out[k] = list.map(obj).filter((r) => typeof r.pattern === 'string').map((r) => ({
        name: String(r.name ?? ''), pattern: (k === 'panelRules' && OLDER[String(r.pattern)]) || String(r.pattern), color: String(r.color ?? 'yellow'),
        ignoreCase: r.ignoreCase === true, on: r.on !== false,
      }));
    }
  }
  for (const [k, v] of Object.entries(obj(s.keys))) if (k in ACTIONS && typeof v === 'string') out.keys[k as Action] = v;
  if (!['left', 'right'].includes(out.sidebar)) out.sidebar = 'left';
  if (!['cr', 'lf', 'crlf'].includes(out.enter)) out.enter = 'cr';
  out.fontSize = Math.min(40, Math.max(8, out.fontSize));
  out.scrollback = Math.min(200000, Math.max(0, Math.round(out.scrollback)));
  return out;
}

/** Settings that belong to one computer. They are never taken from the website or put in a shared file. */
export const THIS_COMPUTER = ['shell', 'logDir', 'log', 'logPasswords', 'devClaude', 'syncUrl'] as const;

export function shareable(s: Settings): Partial<Settings> {
  const out: Partial<Settings> = { ...s };
  for (const k of THIS_COMPUTER) delete out[k];
  return out;
}

export function applyShared(mine: Settings, shared: unknown): Settings {
  const s = { ...obj(shared) };
  for (const k of THIS_COMPUTER) delete s[k];
  return readSettings({ ...mine, ...s, keys: { ...mine.keys, ...obj(s.keys) } });
}

export const newId = () => crypto.randomUUID();

export function readHosts(saved: unknown): Host[] {
  if (!Array.isArray(saved)) return [];
  return saved.map(obj)
    .filter((h) => ((h.type === 'ssh' || h.type === 'telnet') && typeof h.host === 'string') || (h.type === 'serial' && typeof h.device === 'string'))
    .map((h) => ({ ...h, id: String(h.id || newId()), name: String(h.name || h.host || h.device), group: String(h.group ?? '') }) as unknown as Host);
}

export const address = (h: Host): string =>
  h.type === 'serial' ? `${h.device} · ${h.baud ?? ''}`.replace(/ · $/, '') : `${h.user ? `${h.user}@` : ''}${h.host}${h.port && h.port !== (h.type === 'telnet' ? 23 : 22) ? `:${h.port}` : ''}`;
