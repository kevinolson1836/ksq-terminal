/**
 * A pretend PXC with the menus, prompts and reports of the APOGEE BACnet field panel manual (125-3020).
 * By itself:  node tests/fakepanel.ts 2323          then connect to  telnet 127.0.0.1:2323
 *             node tests/fakepanel.ts /dev/pts/3 19200 /dev/pts/2   serial, unreadable unless the other side is at 19200
 * Logon: any initials, password "panel".
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';

interface Point { name: string; desc: string; value: string; unit: string; status: string; slots: Map<number, string> }
const TOP = 'Point, Application, Time, Message, Cancel, System, passWord, Bye';
const POINT = 'Log, Display, Command, Edit, Operation, Monitor, Alarm,\r\n Trend, Quit';
type State = { menu: string; keys: Record<string, () => void> } | { ask: string; then: (v: string) => void; hide?: boolean };

/** A field is shown with dashes, and the cursor goes back to its start. */
const FIELD = `${'-'.repeat(20)}${'\b'.repeat(20)}`;

export class FakePanel {
  points: Point[] = [
    ['BLD990.AHU01.MAD', 'MIXED AIR DMPR', '11.0', '', '-N-'], ['BLD990.AHU01.SAT', 'SUPPLY AIR TEMP', '55.2', 'DEG F', '-N-'],
    ['BLD990.AHU01.RFN', 'RETURN FAN', 'OFF', '', '*A*'], ['BLD990.AHU01.OAT', 'OUTSIDE AIR (N) TEMP', '-4.5', 'DEG F', '*F*'],
    ['BLD990.FLR01.RM101.TEC:ROOM TEMP', 'RM101 TEC RM TMP', '74.0', 'DEG F', '-N-'],
  ].map(([name, desc, value, unit, status]) => ({ name, desc, value, unit, status, slots: new Map() }));
  drift = true;
  /** Columns and priorities as firmware 3.2.4 prints them, rather than the manual. */
  real = false;
  received = '';
  /** What the point monitor watches, and how long it waits between passes. */
  monitored = ['BLD990.AHU01.SAT', 'BLD990.AHU01.MAD', 'BLD990.FLR01.RM101.TEC:ROOM TEMP'];
  every = 4000;
  private running?: ReturnType<typeof setInterval>;
  private state!: State;
  private typed = '';
  private out: (s: string) => void;
  constructor(out: (s: string) => void, loggedOn = false) { this.out = out; if (loggedOn) this.top(); else this.hello(); }

  private menu(menu: string, keys: Record<string, () => void>) { this.state = { menu, keys }; this.out(`\r\n>${menu}? `); }
  private ask(ask: string, then: (v: string) => void, hide = false) { this.state = { ask, then, hide }; this.typed = ''; this.out(`\r\n>${ask}${FIELD}`); }
  private again() { if ('menu' in this.state) this.out(`\r\n>${this.state.menu}? `); else this.out(`\r\n>${this.state.ask}${FIELD}`); }
  private say(s: string) { this.out(`\r\n${s}`); }

  hello() { this.menu('Time, Message, Cancel, Hello', { H: () => this.ask('Enter user initials : ', () => this.ask('Enter user password : ', (p) => {
    if (p !== 'panel') { this.say('Logon failed'); return this.hello(); }
    this.say(`14:20:04 07/09/2008 WED Logged on successfully Field panel <${this.instance}>`);
    this.say('User: <KSQ> <Technician>');
    this.top();
  }, true)) }); }
  node = 'MOD220-55';
  instance = 13933;
  private report(title: string, lines: string[], then: () => void) {
    this.say(`01/03/2009 SAT      ${title}      00:55`);
    for (const l of lines) this.say(l);
    this.say('End of report');
    then();
  }
  private names() { return [`Node name : ${this.node}`, 'Site name : SCHOOL', 'BLN name : BLN1']; }
  private ip() { return ['DNS Suffix :', 'DHCP : Disabled', 'IP Address : 10. 0. 2. 2', 'Netmask : 255.255.255. 0', 'Gateway Address : 10. 0. 2.250']; }
  private device() { return ['BACnet Device Settings', `Device Instance Number : ${this.instance}`, 'Device Location : Penthouse', 'Device Description : BACnet PXC-Modular', 'COV Poll Rate (sec) : 30']; }
  private system() { this.menu('Diagnostics, Users, dSt, Bacnet, Error_msgs, Hardware, Text, Quit', { Q: () => this.top(), H: () => this.hardware() }); }
  private hardware() { this.menu('Fieldpanels, Ethernet, nodeNametable, Disks, Reportprinter,\r\n Licensemanager, Quit', { Q: () => this.system(), F: () => this.fieldpanels(), E: () => this.ethernet() }); }
  private fieldpanels() { this.menu('Log, Display, Add, dElete, Modify, Config, Filesys, Quit', {
    Q: () => this.hardware(),
    L: () => this.ask('First field panel : ', () => this.ask('Last field panel : ', () => this.report('FIELD PANEL LOG REPORT',
      ['Field panel     State', '-'.repeat(40), '<BLN>', `> ${this.instance} OK Online Ready`, '  13934 OK Online Ready'], () => this.fieldpanels()))),
    D: () => this.ask('Here, Printer : H', () => this.ask('Field panel : ', (v) => this.report('FIELD PANEL CONFIGURATION REPORT',
      [`Field panel address : ${v || this.instance}`, 'Firmware revision : B6E1265 EX36 V3.4 BACnet 4.3g', 'Battery status : OK', ...this.names(), ...this.ip(), 'MAC Address : 00:C0:E4:03:30:BD', 'Link Status : Up',
        ...this.device().map((l) => (v && /Instance/.test(l) ? `Device Instance Number : ${v}` : l)), 'FLN Settings', 'Fln Type : MSTP', 'MSTP FLN Baud Rate : 19200 bps'], () => this.fieldpanels()))),
  }); }
  private ethernet() { this.menu('ipSettings, Bbmd, sNmp, Telnet, Webserver, Quit', { Q: () => this.hardware(), S: () => this.menu('Display, Modify, Quit', {
    Q: () => this.ethernet(), D: () => this.report('Ethernet Setup Report', ['Apogee Names', ...this.names(), 'IP Settings', ...this.ip(), ...this.device()], () => this.ethernet()),
  }) }); }
  private application() { this.menu('Ppcl, flNdevice, Schedule, Quit', { Q: () => this.top(), N: () => this.menu('Tec, Uc, Quit', { Q: () => this.application(), T: () => this.menu('Log, Display, Quit', {
    Q: () => this.application(), L: () => this.ask('TEC name : ', () => this.report('TEC LOG REPORT', ['TEC Name (Description)   Application   Address   Status',
      'BLD990.F2.Tec001 (Auditorium Fans)  2021 -N- 1 002 -N-', 'BLD990.F2.Tec002 (Hallway (N) Fans)    2021 *F* 1 009 *F*'], () => this.application())) }) }) }); }
  private top() { this.menu(TOP, { S: () => this.system(), A: () => this.application(), P: () => this.point(), B: () => this.ask('Are you sure (Y/N) : ', (v) => (/^y/i.test(v) ? this.hello() : this.top())) }); }
  private point() { this.menu(POINT, {
    L: () => this.ask('Point name : ', (v) => this.log(v)), C: () => this.command(), O: () => this.operation(), M: () => this.monitor(), D: () => this.menu('Value, Total, Priorityarray, Definition, Unresolvedname', { D: () => this.menu('Name, Address', { N: () => this.ask('Point name : ', (v) => this.ask('Field panel : ', () => this.ask('Here, Printer : ', () => this.report('POINT DISPLAY DEFINITION REPORT',
      this.find(v).flatMap((p, i) => [`Point system name             : ${p.name}`, `Point type                    : ${p.unit ? 'LAI' : 'LAO'}`, `Point address                 : ${this.instance} 0 00 ${20 + i}`, '']), () => this.point())))) }) }), Q: () => this.top(),
  }); }
  private find(v: string) { const re = new RegExp(`^${v.replace(/[.]/g, '\\.').replace(/\*/g, '.*') || '.*'}$`, 'i'); return this.points.filter((p) => re.test(p.name)); }

  private monitor() { this.menu('Listpoints, Start, Add, Delete, rEmoveall, Quit', { Q: () => this.point(), S: () => {
    const pass = () => {
      this.say('12:22pm 09/15/2008 MON');
      this.say('Point name');
      this.say('         :Suffix       (Description)      Value/State    Status Priority');
      this.print(this.points.filter((p) => this.monitored.includes(p.name)));
      this.say('Delaying...');
    };
    pass();
    this.running = setInterval(pass, this.every);
  } }); }
  end() { clearInterval(this.running); this.running = undefined; }

  private log(v: string) {
    const rows = this.find(v);
    if (!rows.length) { this.say('Point not found'); return this.ask('Point name : ', (x) => this.log(x)); }
    this.say('07/09/2008 WED               POINT LOG REPORT              14:22');
    this.say('Point name');
    this.say('         :Suffix       (Description)      Value/State    Status Priority');
    this.say('-'.repeat(75));
    this.print(rows);
    this.say('End of report');
    this.point();
  }
  private print(rows: Point[]) {
    for (const p of rows) {
      if (this.drift && p.name.endsWith('SAT') && !p.slots.size) p.value = (parseFloat(p.value) + 0.3).toFixed(1);
      const slot = [...p.slots.keys()].sort((a, b) => a - b)[0];
      const pri = slot === undefined ? 'NONE' : slot === 8 && !this.real ? 'OPER' : `BN${String(slot).padStart(2, '0')}`;
      const value = `${slot === undefined ? p.value : p.slots.get(slot)}${p.unit ? ` ${p.unit}` : ''}`;
      const [name, sub] = p.name.split(':');
      if (this.real) {
        const end = `${value.padEnd(17)}${p.status.padEnd(10)}${pri}`;
        if (sub) { this.say(name); this.say(`  :${sub} (${p.desc})`.padEnd(46) + end); } else this.say(`${name} (${p.desc})`.padEnd(46) + end);
      } else if (sub) { this.say(name); this.say(`         :${sub}    (${p.desc}) (${value})    ${p.status}   ${pri}`); }
      else this.say(`${name} (${p.desc})   ${value}    ${p.status}   ${pri}`);
    }
  }
  private command() { this.menu('Value, resetTotal, Quit', { Q: () => this.point(), V: () => this.ask('Point name : ', (v) => {
    const p = this.find(v)[0];
    if (!p || v.includes('*')) { this.say('Point not found'); return this.command(); }
    this.ask(`Current value = ${p.value} New: `, (x) => this.ask('BACnet Command Priority (8 - 16) : ', (s) => {
      p.slots.set(Number(s) || 8, x);
      this.say(`${p.name} commanded to ${x}`);
      this.command();
    }));
  }) }); }
  private operation() { this.menu('Enable, Disable, Status, Release, Quit', { Q: () => this.point(), R: () => this.ask('Point name : ', (v) => {
    const p = this.find(v)[0];
    if (!p) { this.say('Point not found'); return this.operation(); }
    this.ask('BACnet Command Priority (8 - 16) : ', (s) => { p.slots.delete(Number(s) || 8); this.say(`Point ${p.name} released`); this.operation(); });
  }) }); }

  input(text: string) {
    this.received += text;
    for (const c of text) {
      if (c === '\n' || c === '\0') continue;
      if (this.running) {
        if (c === '#') { this.end(); this.say('Report cancelled'); this.monitor(); }
        continue;
      }
      if (c === '#') { this.out(c); this.top(); continue; }
      const s = this.state;
      if ('menu' in s) {
        if (c === '\r') { this.again(); continue; }
        this.out(c);
        const f = s.keys[c.toUpperCase()];
        if (f) f(); else this.again();
      } else if (c === '\r') s.then(this.typed.trim());
      else if (c === '\b' || c === '\x7f') { if (this.typed) { this.typed = this.typed.slice(0, -1); this.out('\b \b'); } }
      else { this.typed += c; this.out(s.hide ? '?' : c); }
    }
  }
}

if (process.argv[1]?.endsWith('fakepanel.ts')) {
  const [where, baud, appSide] = process.argv.slice(2);
  const note = (p: FakePanel) => () => { if (process.env.STATE) fs.writeFileSync(process.env.STATE, JSON.stringify({ slots: p.points.map((x) => [x.name, [...x.slots]]), received: p.received })); };
  let visits = 0;
  if (/^\d+$/.test(where)) {
    net.createServer((c) => {
      visits++;
      c.on('error', () => {});
      c.write(Buffer.from([255, 251, 1, 255, 251, 3]));
      const p = new FakePanel((s) => c.write(s, 'latin1'));
      p.real = !!process.env.REAL;
      // SWAP makes the second visitor meet another panel, as when the cable is moved.
      if (process.env.SWAP === String(visits)) { p.instance = 20001; p.node = 'PXC-OTHER'; }
      c.on('close', () => p.end());
      c.on('data', (d) => { p.input(strip(d)); note(p)(); });
    }).listen(Number(where), '127.0.0.1', () => console.log('ready'));
  } else {
    const fd = fs.openSync(where, fs.constants.O_RDWR | fs.constants.O_NOCTTY);
    // Apps can set a speed in a way that stty reports as 0, so this asks the system itself.
    const ask = "import fcntl,os,struct,sys; f=os.open(sys.argv[1],os.O_RDWR|os.O_NOCTTY); print(struct.unpack('=4IB19s2I',fcntl.ioctl(f,0x802C542A,bytes(44)))[7])";
    const right = () => execFileSync('python3', ['-c', ask, appSide]).toString().trim() === baud;
    const p = new FakePanel((s) => { const b = Buffer.from(s, 'latin1'); fs.writeSync(fd, right() ? b : b.map((x) => (x * 37 + 129) | 128)); }, true);
    const buf = Buffer.alloc(1000);
    let raw = '';
    const read = () => fs.read(fd, buf, 0, 1000, null, (e, n) => {
      if (e) return process.exit();
      raw += buf.toString('latin1', 0, n);
      if (process.env.RAW) fs.writeFileSync(process.env.RAW, raw);
      if (right()) p.input(buf.toString('latin1', 0, n)); else fs.writeSync(fd, Buffer.from([0xf8, 0x80, 0xff, 0x9c, 0xe0, 0x00]));
      note(p)();
      read();
    });
    read();
    console.log('ready');
  }
}

function strip(d: Buffer): string {
  const out: number[] = [];
  for (let i = 0; i < d.length; i++) {
    if (d[i] !== 255) out.push(d[i]);
    else if (d[i + 1] === 250) { while (i < d.length && d[i] !== 240) i++; } else i += 2;
  }
  return Buffer.from(out).toString('latin1');
}
