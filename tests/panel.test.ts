import { describe, expect, it } from 'vitest';
import { PANEL_RULES } from '../src/config';
import { compile, match } from '../src/highlight';
import { csv, Panel, parseList, readable, Reader, Report, statusWords } from '../src/panel';
import { parseQuick } from '../src/quickadd';
import { FakePanel } from './fakepanel';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app's panel tools listening to a pretend panel, with output cut into small pieces as on a slow line. */
function bench() {
  const panel = new Panel(() => {});
  const pieces: string[] = [];
  const fake = new FakePanel((s) => { for (let i = 0; i < s.length; i += 7) pieces.push(s.slice(i, i + 7)); }, true);
  fake.every = 60;
  const pump = setInterval(() => { for (let i = 0; i < 40 && pieces.length; i++) panel.feed(pieces.shift()!); }, 1);
  const type = async (s: string) => { for (const c of s) { fake.input(c); await sleep(4); } await sleep(40); };
  return { panel, fake, type, end: () => { clearInterval(pump); fake.end(); panel.stop(); } };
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
    expect(r.prompt()).toBe('Point name : ');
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
  it('tracks what is commanded and released', async () => {
    const b = bench();
    await b.type('PCVBLD990.AHU01.MAD\r7.0\r8\rVBLD990.AHU01.MAD\r9\r10\rVBLD990.AHU01.RFN\rON\r8\rQ');
    expect(b.panel.overrides.map((o) => [o.point, o.value, o.slot])).toEqual([['BLD990.AHU01.MAD', '7.0', 8], ['BLD990.AHU01.MAD', '9', 10], ['BLD990.AHU01.RFN', 'ON', 8]]);
    await b.type('ORBLD990.AHU01.RFN\r8\rQ');
    expect(b.panel.overrides.map((o) => [o.value, o.slot])).toEqual([['7.0', 8], ['9', 10]]);
    b.end();
  });
  it('follows the point monitor, pass by pass', async () => {
    const b = bench();
    await b.type('PMS');
    await sleep(250);
    expect(b.panel.live).toBe(true);
    expect(b.panel.watched.map((w) => w.point)).toEqual(['BLD990.AHU01.MAD', 'BLD990.AHU01.SAT', 'BLD990.FLR01.RM101.TEC:ROOM TEMP']);
    expect(b.panel.watched[1].history.length).toBeGreaterThan(2);
    expect(b.panel.watched[0].history.every((v) => v === 11)).toBe(true);
    await b.type('#');
    expect(b.panel.live).toBe(false);
    expect(b.panel.watched).toHaveLength(3); // the last values stay
    await b.type('S');
    await sleep(100);
    expect(b.panel.live).toBe(true);
    b.end();
  });
  it('remembers what a typed point log said, for the checkout', async () => {
    const b = bench();
    await b.type('PLBLD990.AHU01*\r');
    expect(b.panel.reading('bld990.ahu01.oat')).toMatchObject({ value: '-4.5 DEG F', status: '*F*' });
    expect(b.panel.listed).toHaveLength(4);
    expect(b.panel.watched).toHaveLength(0);
    b.end();
  });
  it('reads a monitor that redraws in place', () => {
    const p = new Panel(() => {});
    for (const v of ['70.0', '71.5']) p.feed(`\x1b[2J\x1b[H12:22pm 09/15/2008 MON\x1b[2;1HA.B (ROOM) ${v} DEG F -N- NONE\x1b[3;1HDelaying...`);
    expect(p.watched[0].history).toEqual([70, 71.5]);
    p.stop();
  });
});
