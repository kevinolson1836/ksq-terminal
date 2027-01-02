import { describe, expect, it } from 'vitest';
import { PANEL_RULES } from '../src/config';
import { compile, match } from '../src/highlight';
import { Panel, parseList, readable, Reader, Report, statusWords } from '../src/panel';
import { parseQuick } from '../src/quickadd';
import { book, devices, facts, fileName, infoRows, matching, reportTitle, start, reset, takeOut } from '../src/checkout';
import { isHere, readNotes } from '../src/notes';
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
    expect(p.watched[0].readings.map((r) => parseFloat(r.text))).toEqual([70, 71.5]);
    p.stop();
  });
});

describe('changing a checkout', () => {
  const made = () => { const c = start('x'); c.points.push(...['a', 'b', 'c', 'd'].map((point) => ({ point, description: '', result: 'pass' as const, value: '1', status: '-N-', priority: 'NONE', note: 'n', at: 5 }))); return c; };
  const names = (c: { points: { point: string }[] }) => c.points.map((p) => p.point).join('');
  it('deletes points and puts them back in place', () => {
    const c = made();
    const back = takeOut(c, [c.points[1], c.points[3]]);
    expect(names(c)).toBe('ac');
    back(); back();
    expect(names(c)).toBe('abcd');
  });
  it('resets a result but not its note', () => {
    const c = made();
    const back = reset([c.points[0]]);
    expect(c.points[0]).toMatchObject({ result: '', value: '', at: 0, note: 'n' });
    c.points[0].note = 'new';
    back();
    expect(c.points[0]).toMatchObject({ result: 'pass', value: '1', at: 5, note: 'new' });
  });
  it('knows which panel a note is from', () => {
    const at = (name: string, instance: string, label: string) => ({ name, instance, label });
    expect(isHere(at('P1', '7', 'COM3'), at('p1', '7', 'COM5'))).toBe(true);
    expect(isHere(at('P1', '7', 'COM3'), at('P2', '7', 'COM3'))).toBe(false);
    expect(isHere(at('', '8', 'COM3'), at('', '7', 'COM3'))).toBe(false);
    expect(isHere(at('', '', 'AHU'), at('P1', '7', 'AHU'))).toBe(true);
    expect(readNotes([{ id: 'a', text: 'hi' }, { id: 1 }, null])).toHaveLength(1);
    expect(readNotes(null)).toEqual([]);
  });
});

describe('panel information', () => {
  it('knows which titles are about the panel', () => {
    expect(reportTitle('01/03/2009 SAT FIELD PANEL CONFIGURATION REPORT 00:55')).toBe('FIELD PANEL CONFIGURATION REPORT');
    expect(reportTitle('Ethernet Setup Report')).toBe('Ethernet Setup Report');
    for (const t of ['07/09/2008 WED  POINT LOG REPORT  14:22', 'End of report', 'Report cancelled', 'TREND REPORT', 'Battery report : OK']) expect(reportTitle(t)).toBeUndefined();
  });
  it('splits report lines', () => {
    expect(infoRows(['FLN Settings', '-----', 'IP Address : 10. 0. 2. 2', 'DNS Suffix :', 'MAC Address : 00:C0:E4:03:30:BD', '> 13933 OK Online Ready', 'Field panel     State', '(a long note that is not a heading, as it goes on and on)']))
      .toEqual([['FLN Settings'], ['IP Address', '10.0.2.2'], ['DNS Suffix', ''], ['MAC Address', '00:C0:E4:03:30:BD'], ['13933 (this panel)', 'OK', 'Online Ready'], ['Field panel', 'State'], ['(a long note that is not a heading, as it goes on and on)', '']]);
  });
  it('is picked up from the logon and the reports that are typed', async () => {
    const b = bench();
    let logons = 0;
    const p = new Panel(() => {}, { logon: () => logons++ });
    const f = new FakePanel((s) => p.feed(s));
    for (const c of 'HKO\rpanel\r') f.input(c);
    expect([p.instance, p.name, logons]).toEqual(['13933', '', 1]);
    for (const c of 'SHFD\r\rL\r\rQESDQQQANTL\r') f.input(c);
    expect(p.name).toBe('MOD220-55');
    expect(p.info.map((i) => i.title)).toEqual(['FIELD PANEL CONFIGURATION REPORT', 'FIELD PANEL LOG REPORT', 'Ethernet Setup Report', 'TEC LOG REPORT']);
    expect(Object.fromEntries(facts(p.info))).toMatchObject({ 'IP address': '10.0.2.2', 'MAC address': '00:C0:E4:03:30:BD', 'FLN baud rate': '19200 bps', Location: 'Penthouse' });
    expect(devices(p.info).slice(1)).toEqual([['BLD990.F2.Tec001', 'Auditorium Fans', '2021', 'Normal', '1 002', 'Normal'], ['BLD990.F2.Tec002', 'Hallway (N) Fans', '2021', 'Failed', '1 009', 'Failed']]);
    b.end();
  });
  it('leaves out the settings of another panel, and forgets a panel when the next one logs on', () => {
    const other: string[] = [];
    const p = new Panel(() => {}, { other: (n) => other.push(n) });
    const f = new FakePanel((s) => p.feed(s));
    for (const c of 'HKO\rpanel\rSHFD\r13934\r') f.input(c);
    expect([other, p.info.length]).toEqual([['13934'], 0]);
    for (const c of 'D\r\r') f.input(c);
    expect(p.info).toHaveLength(1);
    p.feed('\r\n14:20:04 07/09/2008 WED Logged on successfully Field panel\r\n<555>\r\n');
    expect([p.instance, p.name, p.info.length]).toEqual(['555', '', 0]);
  });
  it('names the file, fills the book and finds the right checkout', () => {
    const c = start('COM4', 'MOD220 / 55', '13778');
    c.points.push({ point: 'A', description: '', result: 'pass', value: '-4.50 DEG F', status: '-N-', priority: 'NONE', note: '', at: c.started }, { point: 'B', description: '', result: '', value: 'ON', status: '', priority: '', note: '', at: 0 });
    expect(fileName(c, new Date(2027, 0, 1, 23).getTime())).toBe('Checkout_MOD220_55_13778_2027-01-01.xlsx');
    expect(fileName(start('COM4'), new Date(2027, 0, 1).getTime())).toBe('Checkout_COM4_2027-01-01.xlsx');
    expect(book(c).points.map((p) => [p.result, p.value, p.units])).toEqual([['Pass', '-4.50', 'DEG F'], ['Not checked', 'ON', '']]);
    const d = { ...start('x', 'OTHER', '13778') };
    expect(matching('13778', '', [c, d])).toHaveLength(2);
    expect(matching('13778', 'other', [c, d])).toEqual([d]);
    expect(matching('', '', [c, d])).toEqual([]);
  });
});
