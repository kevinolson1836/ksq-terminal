"""Drives the real app against the pretend panel: needs Linux, Xvfb, tauri-driver, WebKitWebDriver, socat, xdotool, python-xlib and node."""
import csv, glob, json, os, shutil, subprocess, sys, time
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.options import ArgOptions

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('KSQ_APP', ROOT + '/src-tauri/target/release/ksq')
OUT = '/tmp/e2e-panel'
HOME = OUT + '/home'
shutil.rmtree(OUT, ignore_errors=True); os.makedirs(HOME); os.makedirs(OUT + '/user')
json.dump({'startLocal': False}, open(HOME + '/settings.json', 'w'))
A, B = OUT + '/ttyA', OUT + '/ttyB'
procs = [subprocess.Popen(['socat', f'pty,raw,echo=0,link={A}', f'pty,raw,echo=0,link={B}'])]
while not os.path.exists(B): time.sleep(.05)
STATE = OUT + '/state.json'
fake = lambda *a, **e: procs.append(subprocess.Popen(['node', ROOT + '/tests/fakepanel.ts', *a], env={**os.environ, **e}))
fake('2323', STATE=STATE); fake(B, '19200', A)
os.environ.update(KSQ_HOME=HOME, KSQ_EXTRA_PORT=A, HOME=OUT + '/user', KSQ_SAVE_TO=OUT)
procs.append(subprocess.Popen([os.environ.get('TAURI_DRIVER', '/tmp/td/bin/tauri-driver')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
time.sleep(2)
opts = ArgOptions(); opts.set_capability('browserName', 'wry'); opts.set_capability('tauri:options', {'application': APP})
d = webdriver.Remote('http://127.0.0.1:4444', options=opts)
fails = 0
def ok(name, cond, extra=''):
    global fails
    fails += not cond
    print(('ok   ' if cond else 'FAIL ') + name, extra if not cond else '')
def js(s, *a): return d.execute_script(s, *a)
def until(f, sec=10):
    t = time.time(); v = False
    while time.time() - t < sec:
        try:
            v = f()
            if v: return v
        except Exception: pass
        time.sleep(.1)
    return False
def screen(): return js("return [...document.querySelectorAll('.pane.shown .xterm-rows > div')].map(e=>e.textContent.replace(/\\u00a0/g,' ')).join('\\n')")
def seen(t, sec=10): return until(lambda: t in screen(), sec)
def shot(n): d.save_screenshot(f'{OUT}/{n}.png')
def press(key, *mods):
    c = ActionChains(d)
    for m in mods: c.key_down(m)
    c.send_keys(key)
    for m in reversed(mods): c.key_up(m)
    c.perform()
def type_(s): ActionChains(d).send_keys(s).perform()
def q(s): return d.find_elements('css selector', s)
def text(s): return js("return document.querySelector(arguments[0])?.innerText ?? ''", s)
def click(words, within='body'): return js("const b=[...document.querySelectorAll(arguments[1]+' button')].find(e=>e.textContent.trim().startsWith(arguments[0])&&e.offsetParent&&!e.disabled);b?.click();return !!b", words, within)
def put(sel, v): js("const e=document.querySelector(arguments[0]);e.value=arguments[1];e.dispatchEvent(new Event('input'))", sel, v)
def slots(): return dict(json.load(open(STATE)))
def close_window(wid):
    from Xlib import X, display, protocol
    x = display.Display(); w = x.create_resource_object('window', wid)
    w.send_event(protocol.event.ClientMessage(window=w, client_type=x.intern_atom('WM_PROTOCOLS'), data=(32, [x.intern_atom('WM_DELETE_WINDOW'), X.CurrentTime, 0, 0, 0]))); x.flush()
C, S, E = Keys.CONTROL, Keys.SHIFT, Keys.ENTER

try:
    ok('starts', until(lambda: q('.empty')))
    press('n', C); until(lambda: q('dialog .quick')); type_('AHU panel telnet 127.0.0.1:2323 #School'); time.sleep(.2); shot('1-add')
    press(E); h = until(lambda: json.load(open(HOME + '/hosts.json'))[0])
    ok('one line saves a telnet host', h and (h['type'], h['host'], h['port']) == ('telnet', '127.0.0.1', 2323), h)
    js("[...document.querySelectorAll('.host .row')].find(e=>e.textContent.includes('AHU panel')).click()")
    ok('telnet connects', seen('Hello?'), screen())
    type_('h'); seen('initials'); type_('KO' + E); seen('password'); type_('panel' + E)
    ok('logs on', seen('Bye?'), screen())
    type_('pcv'); seen('Point name'); type_('BLD990.AHU01.MAD' + E); seen('New:'); type_('7.0' + E); seen('Priority'); type_('8' + E)
    ok('a commanded point is counted', until(lambda: '1 overridden' in text('.status')), text('.status'))
    seen('resetTotal'); type_('v'); time.sleep(.3); type_('BLD990.AHU01.RFN' + E); time.sleep(.3); type_('ON' + E); time.sleep(.3); type_('8' + E)
    until(lambda: '2 overridden' in text('.status')); type_('q'); time.sleep(.3); type_('l'); time.sleep(.3); type_('BLD990.AHU01*' + E); seen('End of report')
    press('e', C, S); ok('the list shows both', until(lambda: 'MAD' in text('.tools') and 'RFN' in text('.tools')), text('.tools')); time.sleep(.5); shot('2-overrides')
    colors = js("return [...document.querySelectorAll('.pane.shown .xterm-rows span')].map(e=>[e.textContent,getComputedStyle(e).color])")
    of = lambda c: ''.join(t for t, v in colors if v == c)
    red = of('rgb(240, 113, 107)')
    ok('alarm and failed are red', '*A*' in red and '*F*' in red, colors)

    type_('q'); time.sleep(.3)
    click('Watch', '.tools-nav'); put('.tools form input', 'BLD990.AHU01.SAT'); before = screen()
    click('Add', '.tools'); ok('a watched value appears', until(lambda: 'DEG F' in text('.tools')), text('.tools'))
    js("const s=document.querySelector('.tools select');s.value='5';s.dispatchEvent(new Event('change'))")
    put('.tools form input', 'BLD990.AHU01.MAD'); click('Add', '.tools')
    ok('and gets a trend', until(lambda: q('.spark'), 20), text('.tools')); time.sleep(.5); shot('3-watch')
    ok('reading stays out of the terminal', screen() == before, screen())
    until(lambda: 'OPER' in text('.tools')); ok('an overridden point says OPER', 'OPER' in text('.tools'), text('.tools'))

    click('Checkout', '.tools-nav'); click('Add points', '.tools'); until(lambda: q('dialog textarea'))
    put("dialog input[type='text']", 'BLD990.AHU01*'); click('Read', 'dialog')
    ok('the list can come from the panel', until(lambda: js("return document.querySelector('dialog textarea').value.split('\\n').length") == 4)); shot('4-load')
    click('Add points', 'dialog'); until(lambda: not q('dialog'))
    click('Pass', '.tools'); ok('pass records the value', until(lambda: '1 of 4' in text('.tools')), text('.tools'))
    put('.now input', 'Sensor reads high, "check" wiring'); click('Fail', '.tools')
    ok('fail too', until(lambda: '2 of 4' in text('.tools') and '1 failed' in text('.tools')), text('.tools')); shot('5-checkout')
    click('Save CSV', '.tools'); f = until(lambda: glob.glob(OUT + '/checkout_*.csv'))
    rows = list(csv.reader(open(f[0], encoding='utf-8-sig'))) if f else []
    ok('the CSV is right', len(rows) == 5 and rows[1][2:6] == ['Pass', '7.0', 'Normal', 'OPER'] and rows[2][2] == 'Fail' and rows[2][6] == 'Sensor reads high, "check" wiring' and rows[3][2] == 'Not checked', rows)

    js("document.querySelector('.pane.shown textarea').focus()"); time.sleep(.3)
    type_('b'); ok('logging off with overrides asks first', until(lambda: '2 points still overridden' in text('dialog')), screen()); shot('6-leave')
    click('Stay connected', 'dialog'); until(lambda: not q('dialog')); ok('staying sends nothing', 'Are you sure' not in screen())
    press('w', C); ok('so does closing the tab', until(lambda: q('dialog .over-list')))
    press(Keys.ESCAPE); until(lambda: not q('dialog'))
    wid = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', 'K-Square'], capture_output=True, text=True).stdout.split()
    if wid: close_window(int(wid[-1]))
    ok('and closing the window', until(lambda: 'Quit anyway' in text('dialog')), wid)
    click('Release all', 'dialog')
    time.sleep(3)
    ok('release all really releases', all(not v for v in slots().values()), slots())
finally:
    try: d.quit()
    except Exception: pass
    time.sleep(1)
L = '\n'.join(open(f).read() for f in glob.glob(HOME + '/logs/*/*.log'))
ok('the log has the panel password and both commands', '>> panel' in L and 'commanded to 7.0' in L and 'BLD990.AHU01.MAD released' in L, L)
ok('the log has no watch traffic', L.count('POINT LOG REPORT') == 1, L.count('POINT LOG REPORT'))

d = webdriver.Remote('http://127.0.0.1:4444', options=opts)
try:
    until(lambda: q('.empty')); press('s', C); until(lambda: 'Connected' in text('.status'))
    type_('x' + E + E + E + E + E); ok('unreadable text offers the speed finder', until(lambda: 'speed may be wrong' in text('.toast')), text('.toast')); shot('7-garbage')
    click('Find the speed', '.toast'); time.sleep(.4); shot('8-finding')
    ok('the finder lands on 19200', until(lambda: 'Speed found: 19200' in screen(), 15), screen())
    ok('and sets it', js("return document.querySelector('.status select').value") == '19200'); time.sleep(.3); shot('9-found')
    seen('Bye?'); type_('p'); ok('the panel works from there', seen('Operation'), screen())
finally:
    d.quit(); time.sleep(.5)
    for p in procs: p.kill()
sys.exit(fails > 0)
