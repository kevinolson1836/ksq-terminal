import type { Port } from './backend';
import { address, type Host } from './config';
import { dialog, h } from './dom';
import { parseQuick } from './quickadd';

interface Options {
  host?: Host; groups: string[]; ports: Port[]; baud: number;
  save(host: Host, then?: 'connect' | 'key'): void; remove(): void; done(): void;
}

export function field(label: string, input: HTMLElement, note?: string, cls = '') {
  return h('label', { class: `field ${cls}` }, h('span', {}, label), input, note ? h('small', {}, note) : null);
}

export function select(value: string, options: [string, string][], onchange?: (v: string) => void) {
  return h('select', { onchange: (e: Event) => onchange?.((e.target as HTMLSelectElement).value) }, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
}

const text = (value = '', placeholder = '', list?: string) => h('input', { type: 'text', value, placeholder, spellcheck: false, autocomplete: 'off', list });

export function hostDialog(o: Options) {
  const x = o.host;
  let type: Host['type'] = x?.type ?? 'ssh';
  const name = text(x?.name);
  const group = text(x?.group, 'None', 'groups');
  const host = text(x?.host);
  const user = text(x?.user);
  const port = h('input', { type: 'number', min: 1, max: 65535, value: x?.port ? String(x.port) : '', placeholder: '22' });
  const key = text(x?.key, 'Your default key');
  const jump = text(x?.jump, 'user@gateway');
  const legacy = h('input', { type: 'checkbox', checked: x?.legacy });
  const device = text(x?.device, 'COM4', 'ports');
  const baud = h('input', { type: 'number', min: 50, max: 4000000, value: x?.baud ? String(x.baud) : '', placeholder: String(o.baud) });
  const framing = select(x?.framing || '8N1', ['8N1', '7E1', '7O1', '8E1', '8O1', '8N2', '7N2'].map((f) => [f, f]));
  const flow = select(x?.flow || '', [['', 'None'], ['hardware', 'RTS/CTS'], ['software', 'XON/XOFF']]);
  const enter = select(x?.enter || '', [['', 'Default'], ['cr', 'CR'], ['lf', 'LF'], ['crlf', 'CR LF']]);
  const thost = text(x?.host);
  const tport = h('input', { type: 'number', min: 1, max: 65535, value: x?.port ? String(x.port) : '', placeholder: '23' });
  const tenter = select(x?.enter || '', [['', 'CR LF'], ['cr', 'CR'], ['lf', 'LF']]);
  const techo = h('input', { type: 'checkbox', checked: x?.echo });
  const echo = h('input', { type: 'checkbox', checked: x?.echo });
  const problem = h('p', { class: 'problem', role: 'alert' });

  const setKey = h('button', { type: 'button', class: 'quiet', onclick: () => submit('key') }, 'Set up passwordless login');
  const sshPart = h('div', { class: 'fields' },
    field('Address', host, undefined, 'wide'), field('Port', port), field('User', user), field('Key file', key),
    h('div', { class: 'all key-box' }, setKey, h('small', {}, 'Saves this host, makes an SSH key if you don’t have one, and copies it over. You type the password one last time.')),
    h('details', { class: 'all', open: !!(x?.jump || x?.legacy) }, h('summary', {}, 'More SSH options'),
      h('div', { class: 'fields' }, field('Go through', jump, 'A jump host that can reach this one', 'wide'),
        h('label', { class: 'check all' }, legacy, 'Old device (allows outdated, weaker encryption)'))));
  const serialPart = h('div', { class: 'fields' },
    field('Port', device), field('Speed', baud), field('Format', framing), field('Flow control', flow), field('Enter sends', enter),
    h('label', { class: 'check all' }, echo, 'Show what I type (for devices that don’t echo)'));

  const telnetPart = h('div', { class: 'fields' },
    field('Address', thost, undefined, 'wide'), field('Port', tport), field('Enter sends', tenter),
    h('label', { class: 'check all' }, techo, 'Show what I type (for devices that don’t echo)'),
    h('small', { class: 'all' }, 'Telnet isn’t encrypted, so anyone on the same network can read it, passwords included.'));

  const kind = h('div', { class: 'seg', role: 'group', 'aria-label': 'Connection type' }, ...(['ssh', 'serial', 'telnet'] as const).map((t) => h('button', { type: 'button', 'data-type': t, onclick: () => setType(t) }, { ssh: 'SSH', serial: 'Serial', telnet: 'Telnet' }[t])));
  function setType(t: Host['type']) {
    type = t;
    sshPart.hidden = t !== 'ssh';
    serialPart.hidden = t !== 'serial';
    telnetPart.hidden = t !== 'telnet';
    for (const b of kind.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.type === t));
  }

  const quick = h('input', { class: 'quick', type: 'text', spellcheck: false, autocomplete: 'off', placeholder: 'nas admin@10.0.0.5 #Home', 'aria-label': 'Name, address and #group', oninput: () => {
    const q = parseQuick(quick.value);
    problem.textContent = '';
    if (!q) return;
    setType(q.type!);
    name.value = q.name ?? '';
    group.value = q.group ?? '';
    host.value = q.host ?? '';
    user.value = q.user ?? '';
    thost.value = q.host ?? '';
    tport.value = q.port ? String(q.port) : '';
    port.value = q.port ? String(q.port) : '';
    device.value = q.device ?? '';
    baud.value = q.baud ? String(q.baud) : '';
    framing.value = q.framing ?? '8N1';
  } });

  function submit(then?: 'connect' | 'key') {
    const base = { id: '', group: group.value.trim() };
    let out: Host;
    if (type === 'telnet') {
      const a = thost.value.trim();
      if (!a || /\s/.test(a)) return fail('Add an address, like 10.0.0.5', thost);
      out = { ...base, type, name: name.value.trim() || a, host: a, enter: tenter.value, echo: techo.checked, ...(tport.value && { port: Number(tport.value) }) };
      if (out.port && (out.port < 1 || out.port > 65535)) return fail('Ports go from 1 to 65535', tport);
    } else if (type === 'ssh') {
      const a = host.value.trim();
      if (!a) return fail('Add an address, like 10.0.0.5 or nas.local', host);
      if (/[\s;|&$`'"<>()]/.test(a) || a.startsWith('-')) return fail('That address has characters that can’t be used', host);
      out = { ...base, type, name: name.value.trim() || a, host: a, user: user.value.trim(), key: key.value.trim(), jump: jump.value.trim(), legacy: legacy.checked, ...(port.value && { port: Number(port.value) }) };
      if (out.port && (out.port < 1 || out.port > 65535)) return fail('Ports go from 1 to 65535', port);
    } else {
      const dev = device.value.trim();
      if (!dev) return fail('Choose a port, like COM4 or /dev/ttyUSB0', device);
      out = { ...base, type, name: name.value.trim() || dev, device: dev, framing: framing.value, flow: flow.value, enter: enter.value, echo: echo.checked, ...(baud.value && { baud: Number(baud.value) }) };
    }
    saved = () => o.save(out, then);
    d.close();
  }
  function fail(message: string, at: HTMLElement) {
    problem.textContent = message;
    at.focus();
  }

  let saved: (() => void) | undefined;
  const form = h('form', { onsubmit: (e: Event) => { e.preventDefault(); submit(); } },
    h('h2', {}, x ? `Edit ${x.name}` : 'Add a host'),
    x ? null : h('div', { class: 'quick-box' }, quick, h('small', {}, 'Type name, address and #group. For serial: ', h('code', {}, 'boiler COM4 9600 #School'), ' For telnet: ', h('code', {}, 'AHU panel telnet 10.0.0.9 #School'))),
    kind,
    h('div', { class: 'fields' }, field('Name', name, undefined, 'wide'), field('Group', group)),
    sshPart, serialPart, telnetPart, problem,
    h('div', { class: 'buttons' },
      x ? h('button', { type: 'button', class: 'danger', onclick: () => { saved = o.remove; d.close(); } }, 'Delete') : null,
      h('span', { class: 'gap' }),
      h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, 'Cancel'),
      h('button', { type: 'button', class: 'quiet', title: 'Ctrl+Enter', onclick: () => submit('connect') }, 'Save and connect'),
      h('button', { type: 'submit', class: 'primary' }, 'Save')),
    h('datalist', { id: 'groups' }, ...o.groups.map((g) => h('option', { value: g }))),
    h('datalist', { id: 'ports' }, ...o.ports.map((p) => h('option', { value: p.name }, p.label))));
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit('connect'); } });
  const d = dialog('sheet', x ? `Edit ${address(x)}` : 'Add a host', () => { o.done(); saved?.(); }, form);
  setType(type);
  (x ? name : quick).focus();
}
