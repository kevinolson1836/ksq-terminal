"""Drives the real app: needs Linux, Xvfb, tauri-driver, WebKitWebDriver, socat and a test sshd on port 2222."""
import glob, json, os, shutil, subprocess, sys, time
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.options import ArgOptions

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('KSQ_APP', ROOT + '/src-tauri/target/release/ksq')
OUT = '/tmp/e2e'
HOME = OUT + '/home'
shutil.rmtree(HOME, ignore_errors=True); os.makedirs(HOME)
json.dump({'shell': '/bin/bash'}, open(HOME + '/settings.json', 'w'))
json.dump({'fontSize': 15, 'shell': '/bin/evil', 'logDir': '/evil'}, open(HOME + '/shared.json', 'w'))
A, B = OUT + '/ttyA', OUT + '/ttyB'
procs = [subprocess.Popen(['socat', f'pty,raw,echo=0,link={A}', f'pty,raw,echo=0,link={B}'])]
os.environ.update(KSQ_HOME=HOME, KSQ_EXTRA_PORT=A, HOME=OUT + '/user', PS1='$ ')
os.makedirs(OUT + '/user', exist_ok=True)
open(OUT + '/user/.bashrc', 'w').write("PS1='kevin@bench:~$ '\n")
procs.append(subprocess.Popen(['/tmp/td/bin/tauri-driver'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
time.sleep(1.5)
opts = ArgOptions(); opts.set_capability('browserName', 'wry'); opts.set_capability('tauri:options', {'application': APP})
t0 = time.time()
d = webdriver.Remote('http://127.0.0.1:4444', options=opts)
fails = 0

def ok(name, cond, extra=''):
    global fails
    fails += not cond
    print(('ok   ' if cond else 'FAIL ') + name, extra if not cond else '')
def js(s, *a): return d.execute_script(s, *a)
def until(f, sec=10):
    t = time.time()
    while time.time() - t < sec:
        try:
            v = f()
            if v: return v
        except Exception as e: v = e
        time.sleep(.1)
    return False
def screen(): return js("return [...document.querySelectorAll('.pane.shown .xterm-rows > div')].map(e=>e.textContent.replace(/\\u00a0/g,' ')).join('\\n')")
def shot(n): d.save_screenshot(f'{OUT}/{n}.png')
def press(key, *mods):
    c = ActionChains(d)
    for m in mods: c.key_down(m)
    c.send_keys(key)
    for m in reversed(mods): c.key_up(m)
    c.perform()
def type_(s): ActionChains(d).send_keys(s).perform()
def q(s): return d.find_elements('css selector', s)
def seen(t, sec=10): return until(lambda: t in screen(), sec)
def logs(): return {f: open(f).read() for f in glob.glob(HOME + '/logs/*/*.log')}
C, S = Keys.CONTROL, Keys.SHIFT

try:
    ok('starts with a local terminal', seen('kevin@bench'), screen())
    print('     first prompt after %.1f s (software drawing, test driver included)' % (time.time() - t0))
    type_('echo "10.20.0.14 online, retry 2, ERROR sensor offline"' + Keys.ENTER)
    ok('typing reaches the shell in order', until(lambda: screen().count('10.20.0.14 online') >= 2), screen())
    time.sleep(.5)
    cols = js("return [...document.querySelectorAll('.pane.shown .xterm-rows span')].map(e=>[e.textContent,getComputedStyle(e).color])")
    of = lambda color: ''.join(t for t, v in cols if v == color)
    ok('regex rules color the output', '10.20.0.14' in of('rgb(60, 196, 184)') and 'ERRORoffline' in of('rgb(240, 113, 107)') and 'retry' in of('rgb(227, 181, 86)'), cols)
    st = json.load(open(HOME + '/settings.json'))
    ok('installed settings apply, but not a shell or log folder', st['fontSize'] == 15 and st['shell'] == '/bin/bash' and st['logDir'] == '' and not os.path.exists(HOME + '/shared.json'), st)
    shot('1-local')

    press('n', C)
    ok('Ctrl+N opens the host form', until(lambda: q('dialog .quick')))
    type_('bench box tester@127.0.0.1:2222 #Test lab')
    shot('2-add')
    press(Keys.ENTER)
    ok('one line saves a host', until(lambda: json.load(open(HOME + '/hosts.json'))[0]['name'] == 'bench box'))
    h = json.load(open(HOME + '/hosts.json'))[0]
    ok('with its group, user and port', (h['group'], h['user'], h['host'], h['port']) == ('Test lab', 'tester', '127.0.0.1', 2222), h)
    for line in ['nas truenas_admin@10.0.0.5 #Homelab', 'proxmox root@10.0.0.6 #Homelab', 'Boiler AHU-3 COM4 9600 #School']:
        press('n', C); until(lambda: q('dialog .quick')); type_(line); press(Keys.ENTER); until(lambda: not q('dialog'))
    js("[...document.querySelectorAll('.host .row')].find(e=>e.textContent.includes('bench box')).click()")
    if seen('yes/no', 8): type_('yes' + Keys.ENTER)
    ok('SSH asks for the password', seen('password:'), screen())
    type_('hunter2pw' + Keys.ENTER)
    ok('SSH logs in', seen('tester@', 15), screen())
    type_('echo from-$USER' + Keys.ENTER)
    ok('SSH runs a command', seen('from-tester'), screen())
    shot('3-ssh')
    n = len(q('.tab')); press('w', C)
    ok('a live SSH tab needs a second Ctrl+W', len(q('.tab')) == n and q('.toast'))
    type_('exit 0' + Keys.ENTER)
    ok('an ended session offers to reconnect', seen('Press Enter to reconnect'), screen())
    press('w', C); ok('and then closes', until(lambda: len(q('.tab')) == n - 1))

    dev = os.open(B, os.O_RDWR | os.O_NOCTTY)
    press('s', C)
    ok('Ctrl+S opens the only serial port', until(lambda: q('.status select')), screen())
    ok('at the default speed', js("return document.querySelector('.status select')?.value") == '115200')
    until(lambda: 'Connected' in q('.status')[0].text)
    os.write(dev, b'Controller ready\r\nAHU-3 supply temp 55.2 F ok\r\n')
    ok('serial output shows', seen('supply temp'), screen())
    type_('status' + Keys.ENTER); time.sleep(.5)
    got = os.read(dev, 100); ok('serial typing arrives, ending in CR', got == b'status\r', got)
    js("const s=document.querySelector('.status select');s.value='9600';s.dispatchEvent(new Event('change'))"); time.sleep(.4)
    shot('4-serial')

    press('p', C, S); until(lambda: q('.palette')); type_('nas'); time.sleep(.2); shot('5-palette')
    ok('the finder filters', len(q('.palette li')) == 1, [e.text for e in q('.palette li')]); press(Keys.ESCAPE)
    press(',', C); ok('settings open', until(lambda: q('.settings'))); shot('6-look')
    js("[...document.querySelectorAll('.theme')].find(e=>e.textContent.includes('Dracula')).click()")
    ok('a theme changes the whole window', until(lambda: js("return getComputedStyle(document.body).backgroundColor") == 'rgb(40, 42, 54)'))
    for i, name in enumerate(['rules', 'sessions', 'shortcuts', 'sync']):
        js("document.querySelectorAll('.settings nav button')[arguments[0]].click()", i + 1); time.sleep(.2); shot(f'7-{name}')
    js("document.querySelectorAll('.settings nav button')[1].click()")
    js("[...document.querySelectorAll('.settings button')].find(e=>e.textContent=='Add a rule').click()"); time.sleep(.2)
    js("const r=document.querySelector('.rule:last-child .mono');r.value='(';r.dispatchEvent(new Event('input'))")
    ok('a broken regex is explained', q('.rule:last-child .problem')[0].text != '')
    press(Keys.ESCAPE); until(lambda: not q('dialog'))
    ok('settings are saved', until(lambda: json.load(open(HOME + '/settings.json'))['theme'] == 'dracula'))

    n = len(q('.tab')); press('l', C)
    ok('Ctrl+L opens a local terminal', until(lambda: len(q('.tab')) == n + 1) and seen('kevin@bench'))
    type_('seq 1 200000 | tail -1; seq 1 60000; echo all-done' + Keys.ENTER)
    t = time.time(); ok('heavy output stays in step', until(lambda: '60000' in screen(), 40), screen()[-300:]); print('     %.1f s' % (time.time() - t))
    time.sleep(.5)
    type_('for i in 1 2 3; do echo "$i caf\u00e9 \u6f22\u5b57 10.0.0.$i down"; done' + Keys.ENTER); time.sleep(1)
    cols = js("return [...document.querySelectorAll('.pane.shown .xterm-rows > div')].filter(e=>/^\\d caf/.test(e.textContent)).map(r=>[...r.querySelectorAll('span')].filter(e=>getComputedStyle(e).color=='rgb(139, 233, 253)').map(e=>e.textContent).join(''))")
    ok('colors land right after wide characters', cols == ['10.0.0.1', '10.0.0.2', '10.0.0.3'], cols)
    press('f', C, S); until(lambda: q('.findbar:not([hidden]) input')); type_('59999'); time.sleep(.5)
    ok('search finds old output', '59999' in screen(), screen()); shot('8-find'); press(Keys.ESCAPE)
    press(Keys.ARROW_LEFT, C); ok('Ctrl+Left changes tab', until(lambda: 'supply temp' in screen()))
    type_('last words'); time.sleep(.3)
    os.close(dev); procs[0].kill()
    ok('unplugging is noticed', seen('was disconnected'), screen())
finally:
    time.sleep(.5)
    d.quit(); time.sleep(1)
    for p in procs: p.kill()

L = logs(); text = '\n'.join(L.values())
ok('every session has a log', len(L) == 4, list(L))
ok('logs hold output', '10.20.0.14 online' in text and 'Controller ready' in text and 'from-tester' in text)
ok('logs hold typing', '>> echo from-$USER' in text and '>> status' in text)
ok('the SSH password is in no log', 'hunter2pw' not in text and '[hidden: password prompt]' in text)
ok('logs hold no control codes', '\x1b' not in text)
print(next(v for k, v in L.items() if 'bench' in k)); print(next(v for k, v in L.items() if 'tty' in k))
sys.exit(fails > 0)
