import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';
import type { Rule } from './config';

export interface Compiled { re: RegExp; color: string }
export interface Hit { start: number; end: number; rule: Compiled }

export function compile(rules: Rule[], palette: (name: string) => string): Compiled[] {
  return rules.filter((r) => r.on && r.pattern).flatMap((r) => {
    try {
      return [{ re: new RegExp(r.pattern, r.ignoreCase ? 'giu' : 'gu'), color: palette(r.color) }];
    } catch {
      return []; // the settings page shows what is wrong with it
    }
  });
}

export function patternError(pattern: string): string {
  try {
    const re = new RegExp(pattern, 'u');
    return re.test('') ? 'This also matches nothing at all, so it would color nothing.' : '';
  } catch (e) {
    return String((e as Error).message).replace(/^Invalid regular expression: /, '');
  }
}

/** Matches in a line. Where two rules overlap, the one higher in the list wins. */
export function match(text: string, rules: Compiled[]): Hit[] {
  const hits: Hit[] = [];
  const taken = new Uint8Array(text.length);
  for (const rule of rules) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text), n = 0; m && n < 200; m = rule.re.exec(text), n++) {
      if (!m[0]) {
        rule.re.lastIndex++;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      if (taken.subarray(start, end).some(Boolean)) continue;
      taken.fill(1, start, end);
      hits.push({ start, end, rule });
    }
  }
  return hits;
}

const MAX_LINE = 2000;

/** Colors matches in the lines on screen. The output itself, copying and logs stay untouched. */
export class Highlighter {
  private rules: Compiled[] = [];
  private cache = new Map<string, Hit[]>();
  private drawn = new Map<number, { text: string; marker: IMarker; marks: IDecoration[] }>();
  private due = false;

  constructor(private term: Terminal) {
    const later = () => this.schedule();
    term.onWriteParsed(later);
    term.onScroll(later);
    term.onResize(() => { this.reset(); later(); });
    term.buffer.onBufferChange(() => { this.reset(); later(); });
  }

  /** Scrolling with the mouse wheel does not always raise onScroll, so the view calls this too. */
  schedule() {
    if (this.due) return;
    this.due = true;
    requestAnimationFrame(() => {
      this.due = false;
      this.draw();
    });
  }

  setRules(rules: Compiled[]) {
    this.rules = rules;
    this.cache.clear();
    this.reset();
    this.schedule();
  }

  /**
   * The colors go before their marker. xterm.js finds a color to remove by its marker's line, which is
   * gone once the marker is, and what stays behind makes it miss other lines' colors.
   */
  private drop(d: { marker: IMarker; marks: IDecoration[] } | undefined) {
    d?.marks.forEach((m) => m.dispose());
    d?.marker.dispose();
  }

  private reset() {
    for (const d of this.drawn.values()) this.drop(d);
    this.drawn.clear();
  }

  private find(text: string): Hit[] {
    let hits = this.cache.get(text);
    if (!hits) {
      hits = match(text, this.rules);
      if (this.cache.size > 2000) this.cache.clear();
      this.cache.set(text, hits);
    }
    return hits;
  }

  private draw() {
    const b = this.term.buffer.active;
    if (b.type !== 'normal' || !this.rules.length) return;
    const cols = this.term.cols;
    let first = b.viewportY;
    while (first > 0 && b.getLine(first)?.isWrapped && b.viewportY - first < 20) first--;
    const last = Math.min(b.length, b.viewportY + this.term.rows);

    // Markers follow their line when old scrollback is dropped, so positions are read back from them.
    const kept = new Map<number, { text: string; marker: IMarker; marks: IDecoration[] }>();
    for (const d of this.drawn.values()) {
      if (d.marker.isDisposed) continue;
      if (d.marker.line < first || d.marker.line >= last) this.drop(d);
      else kept.set(d.marker.line, d);
    }
    this.drawn = kept;

    const cursor = b.baseY + b.cursorY;
    for (let y = first; y < last; ) {
      let end = y + 1;
      while (end < b.length && end - y < 20 && b.getLine(end)?.isWrapped) end++;
      let text = '';
      for (let r = y; r < end; r++) text += b.getLine(r)!.translateToString(r === end - 1);
      text = text.slice(0, MAX_LINE);
      const old = this.drawn.get(y);
      if (old?.text !== text) {
        this.drop(old);
        this.drawn.delete(y);
        const hits = this.find(text);
        if (hits.length) {
          const marker = this.term.registerMarker(y - cursor);
          if (marker) this.drawn.set(y, { text, marker, marks: this.mark(y, end, text, hits, marker, cursor, cols) });
        }
      }
      y = end;
    }
  }

  private mark(y: number, end: number, text: string, hits: Hit[], marker: IMarker, cursor: number, cols: number): IDecoration[] {
    // Characters and cells differ once a line has wide characters, so those lines are walked.
    let cell = (i: number) => i;
    if (/[^\x20-\x7e]/.test(text)) {
      const map: number[] = [];
      const b = this.term.buffer.active;
      for (let r = y; r < end; r++) {
        const line = b.getLine(r)!;
        for (let x = 0; x < cols; x++) {
          const c = line.getCell(x);
          if (!c || c.getWidth() === 0) continue;
          for (let k = 0; k < (c.getChars().length || 1); k++) map.push((r - y) * cols + x);
        }
      }
      cell = (i) => map[i] ?? (end - y) * cols;
    }
    const out: IDecoration[] = [];
    const rows = new Map<number, IMarker>([[0, marker]]);
    for (const h of hits) {
      const from = cell(h.start);
      const to = cell(h.end - 1) + 1;
      for (let row = Math.floor(from / cols); row * cols < to; row++) {
        let m = rows.get(row);
        if (!m) {
          const extra = this.term.registerMarker(y + row - cursor);
          if (!extra) continue;
          marker.onDispose(() => extra.dispose());
          rows.set(row, (m = extra));
        }
        const x = Math.max(from, row * cols) - row * cols;
        const width = Math.min(to, (row + 1) * cols) - row * cols - x;
        const d = this.term.registerDecoration({ marker: m, x, width, foregroundColor: h.rule.color, layer: 'top' });
        if (d) out.push(d);
      }
    }
    return out;
  }
}
