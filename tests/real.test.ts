/** What a real PXC printed (firmware 3.2.4, BACnet), with the names and addresses changed. */
import { describe, expect, it } from 'vitest';
import { book, devices, facts, infoRows, reportTitle, start, wanted } from '../src/checkout';
import { PANEL_RULES, readSettings } from '../src/config';
import { compile, match } from '../src/highlight';
import { Panel, statusColor, statusWords } from '../src/panel';
import { enterKeys } from '../src/session';
import { keyNames } from '../src/claude';

const RULE = '-'.repeat(79);
const feed = (p: Panel, t: string) => p.feed(t.replace(/\n/g, '\r\n'));
const MENU = '\n>Log, Display, Command, Edit, Operation, Monitor, Alarm, Trend, Quit? ';
const LOGON = '18:28:09 01/01/2027 FRI Logged on successfully Field panel <7001>\n User: <high> <High default user account>\n';
const CONFIG = `01/01/2027 FRI           FIELD PANEL CONFIGURATION REPORT                 18:39
${RULE}
Field panel address      : 7001
Firmware revision        : B6E1240  EX36 V3.2.4 BACnet 4.3g

USB MODEM                : Available            Alarm
HMI                      : 115200 bps           Alarm      Report

Battery status           : Dead
Network Type             : BACnet Router between networks 7, 7001 (Alnnode)

Node name                : PXC01
Site name                : SITE1
BLN name                 : BACBLN
DNS Suffix               :
  IP Address             : 10.  0. 97. 37
  Netmask                : 255.255.255.  0
  Gateway Address        :   0.  0.  0.  0
MAC Address              : 00:11:22:33:44:55
Link Status              : Down

BACnet Device Settings
  Device Instance Number           : 7001
  Device Location                  : IT CLOSET

BACnet MSTP ALN Settings           : Enabled
  MSTP ALN Baud Rate               : 38400 bps

FLN Settings
  Fln Type                         : P1
  FLN #1                           : 4800 bps


End of report
`;

describe('a real panel', () => {
  it('reads the point log, with its columns and the panel\'s own point', () => {
    const p = new Panel(() => {});
    feed(p, `\n>Point name                    :  ${'-'.repeat(43)}\n01/01/2027 FRI                   POINT LOG REPORT                         18:33
${RULE}
Search for <*:>

Point name
   :Suffix (Description)                      Value/State      Status  Priority
${RULE}
!PXC01
  :Address                                    7001             -N-       NONE

test.ao (test analog out)                     100.0 PCT        -N-       BN08
test.failed (failed test)                     ON               *A3P*     BN15
test.bare                                     72.5 DEG F       *PF*      NONE
a.very.long.system.name.for.a.point (and a long one)
                                              55.0 PCT         -N-       NONE

End of report
${MENU}`);
    expect(p.listed.map((r) => [r.point, r.description, r.value, r.status, r.priority])).toEqual([
      ['!PXC01:Address', '', '7001', '-N-', 'NONE'], ['test.ao', 'test analog out', '100.0 PCT', '-N-', 'BN08'], ['test.failed', 'failed test', 'ON', '*A3P*', 'BN15'],
      ['test.bare', '', '72.5 DEG F', '*PF*', 'NONE'], ['a.very.long.system.name.for.a.point', 'and a long one', '55.0 PCT', '-N-', 'NONE']]);
    expect([statusWords('*A3P*'), statusColor('*A3P*'), statusWords('*PF*'), statusColor('*PF*')]).toEqual(['Alarm, Proofing', 'red', 'Proofing, Failed', 'red']);
  });
  it('follows commands and releases in dashed fields, where a blank priority is 8', () => {
    const p = new Panel(() => {});
    const command = (pri: string, point = 'test.ao') => feed(p, `\n>Point name                    :  ${point}------\n>Current value = 0.0 PCT      New:  100---------------\n>BACnet Command Priority (8 - 16):  ${pri}------------------\nCommand successful\n${point} commanded to 100.0 PCT\n\n>Value, resetTotal, Quit? `);
    command('');
    command('10');
    command('10', 'other');
    expect(p.overrides.map((o) => [o.point, o.value, o.slot])).toEqual([['test.ao', '100.0 PCT', 8], ['test.ao', '100.0 PCT', 10], ['other', '100.0 PCT', 10]]);
    feed(p, '\n>Point name                    :  *-----\n>BACnet Command Priority (8 - 16):  10-----\n>Are you sure (Y/N)            :  Y\nPoint !PXC01:Address released\nPoint test.ao released\nPoint other released\nEnd of commanding\n');
    expect(p.overrides.map((o) => [o.point, o.slot])).toEqual([['test.ao', 8]]);
    feed(p, '\nOPER  priority slot (1-SMOKE)   :  8\n');
    expect(p.overrides).toHaveLength(1);
  });
  it('takes the panel\'s settings from its report', () => {
    const p = new Panel(() => {});
    feed(p, LOGON + CONFIG + MENU);
    expect([p.instance, p.name]).toEqual(['7001', 'PXC01']);
    expect(Object.fromEntries(facts(p.info))).toMatchObject({ 'IP address': '10.0.97.37', Netmask: '255.255.255.0', Gateway: '0.0.0.0', 'MAC address': '00:11:22:33:44:55', Firmware: 'B6E1240 EX36 V3.2.4 BACnet 4.3g',
      'FLN type': 'P1', 'FLN baud rate': '4800 bps', 'MS/TP ALN baud rate': '38400 bps', Battery: 'Dead', Link: 'Down' });
    expect(infoRows(p.info[0].lines)).toContainEqual(['HMI', '115200 bps', 'Alarm', 'Report']);
  });
  it('reads the field panel log, whose row looks like a prompt', () => {
    const p = new Panel(() => {});
    feed(p, `${LOGON}01/01/2027 FRI                FIELD PANEL LOG REPORT                      18:39\n${RULE}\n <"0" to "4194302">\n\n Field panel                                State\n${RULE}\n\n  <BACBLN>\n    <SITE1>\n>     7001                           OK     Online  Not ready\n\nEnd of report\n\n>Log, Display, Add, dElete, Modify, Config, Filesys, Quit? `);
    expect(infoRows(p.info[0].lines)).toEqual([['Field panel', 'State'], ['<BACBLN>'], ['<SITE1>'], ['7001 (this panel)', 'OK', 'Online', 'Not ready']]);
    expect(p.reader.menu()?.get('delete')).toBe('E');
    expect(devices(p.info)).toEqual([]);
  });
  it('follows the monitor, and says so when the panel logs off by itself', () => {
    let off = 0;
    const p = new Panel(() => {}, { logoff: () => off++ });
    const rows = (v: string) => `test.ao (test analog out)                     ${v} PCT         -N-       BN08\nDelaying...`;
    feed(p, `01/01/2027 FRI                 POINT MONITOR REPORT                       18:33\n${RULE}\nPoint name\n   :Suffix (Description)                      Value            State   Priority\n${RULE}\n${rows('90.0')}`);
    feed(p, `\n18:33:20 01/01/2027 FRI\n${rows('91.5')}`);
    expect([p.live, p.watched[0].history, p.watched[0].priority]).toEqual([true, [90, 91.5], 'BN08']);
    feed(p, '\nReport cancelled\n\n>Listpoints, Start, Add, Delete, rEmoveall, Quit? ');
    expect(p.live).toBe(false);
    feed(p, '\n18:44:18 01-01-2027 FRI Logged off successfully Field panel <7001>\n\n>Time, Message, Cancel, Hello? ');
    expect(off).toBe(1);
    feed(p, 'T\n>Display? D\nField panel 7002 19:46:32 01-01-2027 FRI\n');
    expect(p.instance).toBe('7002');
  });
  it('takes types and addresses from point definitions', () => {
    const p = new Panel(() => {});
    const def = (n: string, t: string, a: string) => `Point system name             : ${n}                                    \nInstance Number               : 0 (BAC_7001_AO_0)\nPoint name                    : ${n}\nPoint type                    : ${t}\nPoint address                 : ${a}\n   HOA switch number          : Not defined\n`;
    feed(p, `\n01/01/2027 FRI            POINT DISPLAY DEFINITION REPORT                 20:19\n${RULE}\nSearch for <*:>\nField panel name <7001>\n\n${def('test.ao', 'LAO', '7001 0 00 20')}\n${def('Test.Failed', 'L2SL', '7001 0 00 21')}\n\nEnd of report\n${MENU}`);
    expect([...p.defined.values()]).toEqual([{ point: 'test.ao', kind: 'LAO', address: '7001 0 00 20' }, { point: 'Test.Failed', kind: 'L2SL', address: '7001 0 00 21' }]);
    expect(p.info).toHaveLength(0);
    const c = start('x');
    c.points.push({ point: 'test.ao', description: '', result: '', value: '', status: '', priority: '', note: '', at: 0, kind: 'LAO', address: '7001 0 00 20' });
    expect(book(c).points[0]).toMatchObject({ kind: 'LAO', address: '7001 0 00 20' });
  });
  it('keeps its other reports, whatever their titles', () => {
    const head = (t: string) => `01/01/2027 FRI                    ${t}                          20:22`;
    for (const t of ['DB File Report', 'Drives List', 'HOA Switch to Local Point Mapping', 'NODE NAME TABLE REPORT', 'SYSTEM DESTINATIONS REPORT PRINTER REPORT']) expect(reportTitle(head(t))).toBe(t);
    for (const t of ['POINT PRIORITY ARRAY REPORT', 'POINT MONITOR REPORT', 'TREND LOG REPORT']) expect(reportTitle(head(t))).toBeUndefined();
    const p = new Panel(() => {});
    feed(p, `${LOGON}${head('NODE NAME TABLE REPORT')}\n${RULE}\n <"0" to "4194302">\n\n Field panel                              BACnet MAC Address\n${RULE}\n\n  <BACBLN>\n    <SITE1>\n>7001    PXC01                        0 10.0.97.37.186.192          \n\nEnd of report\n${CONFIG}${MENU}`);
    expect(infoRows(p.info[0].lines).at(-1)).toEqual(['7001 (this panel)', 'PXC01', '0 10.0.97.37.186.192']);
    expect(wanted(p.info).map((w) => w.name)).not.toContain('MS/TP devices');
  });
  it('knows menus with digits or without Quit', () => {
    const p = new Panel(() => {});
    feed(p, '\n>fln1, fln2, fln3, Wireless, Mstp, flnType, Quit? ');
    expect(p.reader.menu()?.size).toBe(7);
    feed(p, 'Q\n>Value, Total, Priorityarray, Definition, Unresolvedname? ');
    expect(p.reader.menu()?.get('unresolvedname')).toBe('U');
  });
  it('colors its codes, also with rules that were saved before', () => {
    const old = readSettings({ panelRules: [{ name: 'Alarm', pattern: String.raw`\*(?:A\d?|AC|F|T)\*`, color: 'red', on: true }, { name: 'Mine', pattern: 'x', color: 'blue', on: true }] }).panelRules;
    expect(old.map((r) => r.pattern)).toEqual([PANEL_RULES[1].pattern, 'x']);
    expect(match('test.failed (failed test)   ON   *A3P*     BN15', compile(PANEL_RULES, (n) => n)).map((m) => m.rule.color)).toEqual(['red', 'yellow']);
  });
  it('sends Enter however Claude writes it', () => {
    for (const t of ['a\\rb', 'a\\nb', 'a\nb', 'a\r\nb', 'a\\r\\nb', 'a\rb']) expect(enterKeys(t)).toBe('a\rb');
    expect(keyNames(enterKeys('plX\\r'))).toBe('plX⏎');
  });
});
