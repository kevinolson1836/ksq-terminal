import { h } from './dom';

export interface Entry { label: string; run: () => void; bad?: boolean; key?: string }

let shut: (() => void) | undefined;

/** Letting go of the right button can arrive as a click on what is under the menu, and that isn't meant. */
export const menuOpen = () => !!shut;

/** A right-click menu. `false` leaves an entry out, and `null` draws a line. */
export function menu(at: MouseEvent, entries: (Entry | null | false)[]) {
  shut?.();
  const back = document.activeElement as HTMLElement | null;
  const el = h('div', { class: 'menu', role: 'menu' }, ...entries.filter((e) => e !== false).map((e) => (e === null ? h('hr')
    : h('button', { class: e.bad ? 'bad' : '', role: 'menuitem', onclick: () => { close(true); e.run(); } }, h('span', {}, e.label), e.key ? h('kbd', {}, e.key) : null))));
  const buttons = [...el.querySelectorAll('button')];
  const outside = (e: Event) => { if (!el.contains(e.target as Node)) close(false); };
  function close(focus: boolean) {
    if (shut !== mine) return;
    shut = undefined;
    el.remove();
    window.removeEventListener('keydown', keys, true);
    window.removeEventListener('mousedown', outside, true);
    window.removeEventListener('wheel', outside, true);
    window.removeEventListener('blur', gone);
    if (focus && back?.isConnected) back.focus();
  }
  const gone = () => close(false);
  const mine = gone;
  shut = mine;
  // Every key belongs to the menu while it is open, and none to the terminal behind it.
  const keys = (e: KeyboardEvent) => {
    e.stopImmediatePropagation();
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') buttons[(i + 1) % buttons.length].focus();
    else if (e.key === 'ArrowUp') buttons[((i < 0 ? 0 : i) - 1 + buttons.length) % buttons.length].focus();
    else if (e.key === 'Escape' || e.key === 'Tab') close(true);
    else if (e.key === 'Enter' || e.key === ' ') (buttons[i] ?? buttons[0]).click();
    e.preventDefault();
  };
  document.body.append(el);
  // The menu key has no mouse position of its own, so it opens at the item.
  const r = (at.target as HTMLElement).getBoundingClientRect();
  const x = at.clientX || r.left + 24;
  const y = at.clientY || r.bottom;
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4))}px`;
  window.addEventListener('keydown', keys, true);
  window.addEventListener('mousedown', outside, true);
  window.addEventListener('wheel', outside, true);
  window.addEventListener('blur', gone);
  buttons[0]?.focus();
}
