type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Makes an element. `onclick` and the like add listeners; anything else is a property or attribute. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k in el && !k.startsWith('aria') && k !== 'list' && k !== 'form') (el as unknown as Props)[k] = v;
    else el.setAttribute(k, String(v));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS: Record<string, string> = {
  plus: 'M8 3v10M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  gear: 'M8 5.6a2.4 2.4 0 100 4.8 2.4 2.4 0 000-4.8zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  shell: 'M2.5 4.5L6 8l-3.5 3.5M8 12h5.5',
  ssh: 'M2 3h12v4H2zM2 9h12v4H2zM4.5 5h.01M4.5 11h.01',
  serial: 'M2 5h12l-1.6 6H3.600zM5 7.400h.01M8 7.400h.01M11 7.400h.01M6.500 9h.01M9.500 9h.01',
  telnet: 'M2 4h12v8H2zM4.5 7h.01M7 7h.01M9.5 7h.01M5 14h6M8 12v2',
  split: 'M2 3h12v10H2zM8 3v10',
  spark: 'M8 2v12M2 8h12M4 4l8 8M12 4l-8 8',
  panel: 'M2 3h12v10H2zM10 3v10M11.5 5.500h1M11.5 8h1',
  edit: 'M3 13l.6-2.800L10.800 3 13 5.200 5.800 12.400z',
  chevron: 'M6 4l4 4-4 4',
};

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  svg.append(p);
  return svg;
}

export function logo(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '684 1055 426 421');
  svg.setAttribute('class', 'logo');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path fill="currentColor" fill-rule="evenodd" d="M692 1063H1102V1468H692ZM722 1093V1440H1072V1093Z"/><path fill="currentColor" d="M764 1129H819V1408H764ZM829 1287H913L1039 1411H955Z"/><path class="logo-arm" d="M829 1265 965 1128H1046L906 1265Z"/>';
  return svg;
}

let toastTimer = 0;
export function toast(text: string, opts: { bad?: boolean; action?: string; run?: () => void } = {}) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const el = h('div', { class: `toast${opts.bad ? ' bad' : ''}`, role: opts.bad ? 'alert' : 'status' }, h('span', {}, text),
    opts.action && h('button', { class: 'link', onclick: () => { el.remove(); opts.run?.(); } }, opts.action));
  // An open dialog covers the rest of the page, so the message goes inside it.
  (document.querySelector('dialog[open]') ?? document.body).append(el);
  toastTimer = window.setTimeout(() => el.remove(), opts.bad || opts.action ? 7000 : 3000);
}

/** Shows a dialog, and calls `done` when it closes for any reason. */
export function dialog(cls: string, label: string, done: () => void, ...children: Child[]): HTMLDialogElement {
  const d = h('dialog', { class: cls, 'aria-label': label }, ...children);
  d.addEventListener('close', () => { d.remove(); done(); });
  d.addEventListener('mousedown', (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  return d;
}
