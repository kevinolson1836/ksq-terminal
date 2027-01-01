import { describe, expect, it } from 'vitest';
import { between } from '../src/logsdialog';
import { applyShared, defaults, readHosts, readSettings, shareable, DEFAULT_RULES } from '../src/config';
import { compile, match, patternError } from '../src/highlight';
import { actionFor, combo } from '../src/keys';
import { parseQuick } from '../src/quickadd';

describe('one-line hosts', () => {
  const cases: [string, object][] = [
    ['truenas truenas_admin@truenas.local #Homelab', { type: 'ssh', name: 'truenas', user: 'truenas_admin', host: 'truenas.local', group: 'Homelab' }],
    ['10.0.0.5', { type: 'ssh', name: '10.0.0.5', host: '10.0.0.5', user: '', group: '' }],
    ['Main switch admin@10.1.1.2:2222 #District 47', { name: 'Main switch', host: '10.1.1.2', port: 2222, group: 'District 47' }],
    ['ssh -p x', { host: 'x' }],
    ['ssh kevin@nas.lan -p 2200', { name: 'nas.lan', user: 'kevin', port: 2200 }],
    ['pi raspberry', { name: 'pi', host: 'raspberry' }],
    ['proxmox', { name: 'proxmox', host: 'proxmox' }],
    ['v6 root@[fe80::1]:22', { host: 'fe80::1', port: 22 }],
    ['fe80::1', { host: 'fe80::1' }],
    ['AHU 3 com4 9600 7e1 #Boiler room', { type: 'serial', name: 'AHU 3', device: 'COM4', baud: 9600, framing: '7E1', group: 'Boiler room' }],
    ['/dev/ttyUSB0', { type: 'serial', name: '/dev/ttyUSB0', device: '/dev/ttyUSB0' }],
  ];
  it.each(cases)('%s', (text, want) => expect(parseQuick(text)).toMatchObject(want));
  it.each(['', '  ', '#Homelab', 'a@b:99999', 'root@'])('rejects "%s"', (t) => expect(parseQuick(t)).toBeNull());
});

describe('settings', () => {
  it('ignores bad values', () => {
    const s = readSettings({ theme: 5, fontSize: 900, rules: [{ pattern: 'x' }, 3], keys: { local: 'Alt+L', nope: 'A' }, sidebar: 'up' });
    expect(s.theme).toBe('ksquare');
    expect(s.fontSize).toBe(40);
    expect(s.rules).toHaveLength(1);
    expect(s.keys.local).toBe('Alt+L');
    expect(s.sidebar).toBe('left');
    expect(readSettings(null)).toEqual(defaults());
  });
  it('a shared file cannot choose a program to run or where logs go', () => {
    const mine = { ...defaults(), shell: 'mine', logDir: 'here' };
    const s = applyShared(mine, { shell: 'evil.exe', logDir: 'x', log: false, syncUrl: 'https://evil', theme: 'nord', hosts: [1] });
    expect(s).toMatchObject({ shell: 'mine', logDir: 'here', log: true, theme: 'nord', syncUrl: mine.syncUrl });
    expect(shareable(mine)).not.toHaveProperty('shell');
  });
  it('skips broken hosts', () => expect(readHosts([{ type: 'ssh' }, { type: 'ssh', host: 'a' }, null, { type: 'x' }])).toHaveLength(1));
});

describe('colors', () => {
  const rules = compile(DEFAULT_RULES, (n) => n);
  const found = (t: string) => match(t, rules).map((h) => [t.slice(h.start, h.end), h.rule.color]);
  it('finds the usual things', () => {
    expect(found('2026-12-31 17:20:01 ERROR 10.0.0.5:22 refused')).toEqual([['ERROR', 'red'], ['refused', 'red'], ['10.0.0.5:22', 'cyan'], ['2026-12-31 17:20:01', 'blue']]);
    expect(found('link up 00:1a:2B:3c:4d:5e')).toEqual([['up', 'green'], ['00:1a:2B:3c:4d:5e', 'magenta']]);
    expect(found('999.1.1.1 update terror')).toEqual([]);
  });
  it('the higher rule wins an overlap', () => {
    const r = compile([{ name: '', pattern: 'abc', color: 'a', on: true }, { name: '', pattern: 'bcd', color: 'b', on: true }], (n) => n);
    expect(match('abcd', r)).toHaveLength(1);
  });
  it('survives empty matches and mistakes', () => {
    const r = compile([{ name: '', pattern: 'x*', color: 'a', on: true }, { name: '', pattern: '(', color: 'b', on: true }], (n) => n);
    expect(match('axxa', r)).toHaveLength(1);
    expect(patternError('(')).not.toBe('');
    expect(patternError('ok')).toBe('');
  });
});

describe('keys', () => {
  const press = (key: string, code: string, mods = '') => combo({ key, code, ctrlKey: mods.includes('c'), shiftKey: mods.includes('s'), altKey: mods.includes('a'), metaKey: mods.includes('m') }, mods.includes('m'));
  it('names them', () => {
    expect(press('l', 'KeyL', 'c')).toBe('Ctrl+L');
    expect(press('P', 'KeyP', 'cs')).toBe('Ctrl+Shift+P');
    expect(press('=', 'Equal', 'c')).toBe('Ctrl+=');
    expect(press('+', 'Equal', 'cs')).toBe('Ctrl+Shift+=');
    expect(press('t', 'KeyT', 'm')).toBe('Ctrl+T');
    expect(press('Control', 'ControlLeft', 'c')).toBe('');
  });
  it('finds actions, and has no two defaults the same', () => {
    const k = defaults().keys;
    expect(actionFor('Ctrl+L', k)).toBe('local');
    expect(actionFor('Ctrl+Z', k)).toBeUndefined();
    expect(new Set(Object.values(k)).size).toBe(Object.values(k).length);
  });
});

describe('logs of one host', () => {
  it('filters by day, with both ends included', () => {
    const logs = ['2027-01-01 10:00:00', '2026-12-31 23:59:59', '2026-12-30 00:00:00'].map((started) => ({ started, path: '', size: 0 }));
    const at = (from: string, to: string) => between(logs, from, to).map((l) => l.started.slice(8, 10));
    expect(at('', '')).toEqual(['01', '31', '30']);
    expect(at('2026-12-31', '')).toEqual(['01', '31']);
    expect(at('2026-12-30', '2026-12-31')).toEqual(['31', '30']);
  });
});
