import { describe, expect, it } from 'vitest';
import { PANEL_RULES } from '../src/config';
import { compile, match } from '../src/highlight';
import { csv, Panel, parseList, readable, Reader, Report, statusWords } from '../src/panel';
import { parseQuick } from '../src/quickadd';
import { FakePanel } from './fakepanel';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app's panel tools joined to a pretend panel, with output cut into small pieces as on a slow line. */
function bench(o: { enter?: boolean; mute?: () => boolean } = {}) {
  let shown = '';
  let hidden = false;
  let open = true;
  const all = { text: '' };
  const later: string[] = [];
  const panel: Panel = new Panel({
    send: (t) => later.push(t), hide: async (on) => { hidden = on; }, reveal: () => {}, open: () => open, enter: () => !!o.enter, changed: () => {},
  });
  Object.assign(panel.t, { reply: 400, idle: 0, settle: 10, tick: 20 });
  const pieces: string[] = [];
  const fake = new FakePanel((s) => { for (let i = 0; i < s.length; i += 7) pieces.push(s.slice(i, i + 7)); }, true);
  const pump = setInterval(() => {
    for (let i = 0; i < 40 && pieces.length; i++) { const s = pieces.shift()!; all.text += s; if (!hidden) shown += s; if (!o.mute?.()) panel.feed(s); }
    while (later.length) fake.input(later.shift()!);
  }, 1);
  const type = async (s: string) => { for (const c of s) { later.push(c); await sleep(4); } await sleep(40); };
  return { panel, fake, type, shown: () => shown, all, drop: () => { open = false; }, end: () => { clearInterval(pump); panel.close(); } };
}

describe('reading a panel', () => {
  it('knows a menu, its keys, and a question', () => {
    const r = new Reader();
    r.feed('\r\n>Log, Display, Command, Edit, Operation, Monitor, Alarm,\r\n Trend, Quit? ');
    expect(r.menu()?.get('quit')).toBe('Q');
    r.feed('\r\n>Fieldpanels, Ethernet, nodeNametable, flNdevice, Quit? ');
    expect([...r.menu()!.values()]).toEqual(['F', 'E', 'N', 'N', 'Q']);
    r.feed('F');
    expect(r.menu()).toBeUndefined();
    r.feed('\r\n>Point name : ------\b\b\b\b\b\b');
    expect(r.question()).toBe('Point name : ');
    r.feed('ABC\r\nABC (X) 1.0 -N- NONE\r\n');
    expect(r.question()).toBeUndefined();
  });
  it('reads report rows as the manual prints them', () => {
    const r = new Report();
    for (const l of ['Point name', '   :Suffix (Description) Value/State Status Priority', '------',
      'BLD990.AHU01.MAD (MIXED AIR DMPR) 11.0 -N- NONE', 'BLD990.AHU01.SAT (SUPPLY AIR TEMP) 200.0 DEG F *A* OPER', 'X.NODESC () OFF *A*-0- BN15',
      'BLD990.FLR01.RM101.TEC', ':ROOM TEMP (RM101 TEC RM TMP) (74.0 DEG F) -N- NONE', 'End of report']) r.line(l);
    expect(r.rows.map((x) => [x.point, x.value, x.status, x.priority])).toEqual([
      ['BLD990.AHU01.MAD', '11.0', '-N-', 'NONE'], ['BLD990.AHU01.SAT', '200.0 DEG F', '*A*', 'OPER'], ['X.NODESC', 'OFF', '*A*-0-', 'BN15'],
      ['BLD990.FLR01.RM101.TEC:ROOM TEMP', '74.0 DEG F', '-N-', 'NONE']]);
    expect(statusWords('*A*-0-')).toBe('Alarm, Out of service');
    expect(statusWords('*A3*')).toBe('Alarm');
  });
  it('colors status codes', () => {
    const rules = compile(PANEL_RULES, (n) => n);
    const menu = '>Log, Display, Monitor, Alarm,';
    expect(match(menu, rules).map((m) => [m.start, m.end])).toEqual([[0, menu.length]]);
    const t = 'OPER.ROOM (X) 1.0 *A*-O- OPER';
    expect(match(t, rules).map((m) => [t.slice(m.start, m.end), m.rule.color])).toEqual([['*A*', 'red'], ['-O-', 'yellow'], ['OPER', 'magenta']]);
  });
  it('lists, spreadsheets and speeds', () => {
    expect(parseList('Point name,Description\r\nA.B,Fan\n\n"C.D"\tPump\nA.B\nE')).toEqual([{ point: 'A.B', description: 'Fan' }, { point: 'C.D', description: 'Pump' }, { point: 'E', description: '' }]);
    expect(csv([['a', '-N-', '-4.5', '=1', 'x "y", z']])).toBe('\ufeffa,\'-N-,-4.5,\'=1,"x ""y"", z"\r\n');
    const b = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(readable(b('\r\n>Point, Application'))).toBe(1);
    expect(readable(b('\xf8\x80\x00\xfe~x'))).toBeLessThan(0.5);
  });
  it('one-line telnet hosts', () => {
    expect(parseQuick('AHU panel telnet 10.1.1.9 #School')).toMatchObject({ type: 'telnet', name: 'AHU panel', host: '10.1.1.9', group: 'School' });
    expect(parseQuick('telnet 10.1.1.9 2001')).toMatchObject({ type: 'telnet', host: '10.1.1.9', port: 2001 });
    expect(parseQuick('telnet://pxc.lan:2323/')).toMatchObject({ type: 'telnet', host: 'pxc.lan', port: 2323 });
    expect(parseQuick('telnet admin@10.0.0.5')).toMatchObject({ type: 'telnet', host: '10.0.0.5' });
  });
});

describe('with a panel', () => {
  it('tracks what is commanded and releases it', async () => {
    const b = bench();
    await b.type('PCVBLD990.AHU01.MAD\r7.0\r8\rVBLD990.AHU01.MAD\r9\r10\rVBLD990.AHU01.RFN\rON\r8\rQ');
    expect(b.panel.overrides.map((o) => [o.point, o.value, o.slot])).toEqual([['BLD990.AHU01.MAD', '7.0', 8], ['BLD990.AHU01.MAD', '9', 10], ['BLD990.AHU01.RFN', 'ON', 8]]);
    await b.panel.release(b.panel.overrides[0]);
    expect([...b.fake.points[0].slots]).toEqual([[10, '9']]);
    expect(b.panel.overrides).toHaveLength(2);
    await b.type('ORBLD990.AHU01.RFN\r8\rQ');
    expect(b.panel.overrides.map((o) => o.slot)).toEqual([10]);
    b.end();
  });
  it('reads in the background and returns to the same menu', async () => {
    const b = bench();
    await sleep(20);
    const before = b.shown();
    const rows = await b.panel.read('BLD990*');
    expect(rows).toHaveLength(5);
    expect(rows[3]).toMatchObject({ description: 'OUTSIDE AIR (N) TEMP', value: '-4.5 DEG F' });
    expect(b.panel.atTop).toBe(true);
    expect(b.shown()).toBe(before);
    expect(await b.panel.read('NOPE').catch((e) => e.message)).toBe('Point not found');
    await sleep(30);
    expect(b.panel.atTop).toBe(true);
    b.end();
  });
  it('watches, and never types into a question or while logged off', async () => {
    const b = bench();
    b.panel.every = 0.05;
    b.panel.watched = [{ point: 'BLD990.AHU01.SAT', rows: [] }, { point: 'NOPE', rows: [] }];
    b.panel.watch(true);
    await sleep(900);
    expect(b.panel.watched[0].rows[0].history.length).toBeGreaterThan(1);
    expect(b.panel.watched[1].error).toBe('Point not found');
    b.panel.watch(false);
    for (let i = 0; i < 40 && b.panel.busy; i++) await sleep(20);
    await b.type('PC');
    b.panel.watch(true);
    b.fake.received = '';
    await sleep(200);
    expect(b.fake.received).toBe('');
    expect(b.panel.note).toMatch(/main menu/);
    b.end();
  });
  it('gives up when the panel goes quiet, closes, or asks something unknown', async () => {
    let mute = false;
    const b = bench({ mute: () => mute });
    await sleep(20);
    mute = true;
    expect(await b.panel.read('X').catch((e) => e.message)).toMatch(/stopped answering/);
    mute = false;
    b.end();
    const c = bench();
    await c.type('PCVBLD990.AHU01.MAD\r1\r8\rQ');
    c.panel.overrides = [{ ...c.panel.overrides[0], slot: undefined }];
    expect(await c.panel.release(c.panel.overrides[0]).catch((e) => e.message)).toMatch(/isn't known/);
    expect(c.panel.overrides).toHaveLength(1);
    expect(c.fake.points[0].slots.size).toBe(1);
    c.drop();
    expect(await c.panel.read('X').catch((e) => e.message)).toBe('Not connected');
    c.end();
  });
});
