import type { Action } from './config';

const mac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

/** A key press as text, such as "Ctrl+Shift+P". Empty while only Ctrl, Shift or Alt is down. */
export function combo(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, isMac = mac): string {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified'].includes(e.key)) return '';
  let key = e.key === ' ' ? 'Space' : e.key;
  // Shift changes the symbol on number and punctuation keys, so those are read by position.
  const codes: Record<string, string> = { Equal: '=', Minus: '-', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`' };
  if (e.shiftKey && (e.ctrlKey || e.metaKey || e.altKey)) key = codes[e.code] ?? (/^Digit\d$/.test(e.code) ? e.code.slice(5) : key);
  if (key.length === 1) key = key.toUpperCase();
  const parts: string[] = [];
  if (e.ctrlKey || (isMac && e.metaKey)) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  return [...parts, key].join('+');
}

export function actionFor(pressed: string, keys: Record<Action, string>): Action | undefined {
  if (!pressed) return undefined;
  return (Object.keys(keys) as Action[]).find((a) => keys[a] === pressed);
}

const ARROWS: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
export const showKey = (k: string) => k.split('+').map((p) => ARROWS[p] ?? p).join('+').replace(/\+$/, '++');
