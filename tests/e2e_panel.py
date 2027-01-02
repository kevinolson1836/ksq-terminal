"""Drives the real app against the pretend panel: needs Linux, Xvfb, tauri-driver, WebKitWebDriver, socat, xdotool, python-xlib and node."""
import glob, json, os, shutil, subprocess, sys, time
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
RAW = OUT + '/raw'
fake('2323', STATE=STATE); fake(B, '19200', A, RAW=RAW)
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
typed = ''
def type_(s):
    global typed
    typed += s.replace(Keys.ENTER, '\r')
    ActionChains(d).send_keys(s).perform()
def q(s): return d.find_elements('css selector', s)
def text(s): return js("return document.querySelector(arguments[0])?.innerText ?? ''", s)
def click(words, within='body'): return js("const b=[...document.querySelectorAll(arguments[1]+' button')].find(e=>e.textContent.trim().startsWith(arguments[0])&&e.offsetParent&&!e.disabled);b?.click();return !!b", words, within)
def put(sel, v): js("const e=document.querySelector(arguments[0]);e.value=arguments[1];e.dispatchEvent(new Event('input'))", sel, v)
def slots(): return dict(json.load(open(STATE))['slots'])
def received(): return json.load(open(STATE))['received'].replace('\r\n', '\r')  # telnet sends Enter as CR LF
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
    typed = ''
    ok('telnet connects', seen('Hello?'), screen())
    type_('h'); seen('initials'); type_('KO' + E); seen('password'); type_('panel' + E)
    ok('logs on', seen('Bye?'), screen())
    js("window.__TAURI_INTERNALS__.invoke('clip_write',{text:'https://example.com'})"); time.sleep(.4); press('v', C)
    ok('a paste at a menu is held back', until(lambda: 'Not pasted' in text('.toast')) and received() == typed, (text('.toast'), received()))
    js("window.__TAURI_INTERNALS__.invoke('clip_write',{text:'BLD990.AHU01.SAT'})"); time.sleep(.4); type_('pl'); seen('Point name'); press('v', C)
    ok('but not at a question', seen('Point name : BLD990.AHU01.SAT'), screen()); typed += 'BLD990.AHU01.SAT'; type_(E); seen('End of report'); type_('q'); time.sleep(.3)
    type_('pcv'); seen('Point name'); type_('BLD990.AHU01.MAD' + E); seen('New:'); type_('7.0' + E); seen('Priority'); type_('8' + E)
    ok('a commanded point is counted', until(lambda: '1 overridden' in text('.status')), text('.status'))
    seen('resetTotal'); type_('v'); time.sleep(.3); type_('BLD990.AHU01.RFN' + E); time.sleep(.3); type_('ON' + E); time.sleep(.3); type_('8' + E)
    until(lambda: '2 overridden' in text('.status')); type_('q'); time.sleep(.3); type_('l'); time.sleep(.3); type_('BLD990.AHU01*' + E); seen('End of report')
    press('e', C, S); ok('the list shows both', until(lambda: 'MAD' in text('.tools') and 'RFN' in text('.tools')), text('.tools')); time.sleep(.5); shot('2-overrides')
    colors = js("return [...document.querySelectorAll('.pane.shown .xterm-rows span')].map(e=>[e.textContent,getComputedStyle(e).color])")
    of = lambda c: ''.join(t for t, v in colors if v == c)
    red = of('rgb(240, 113, 107)')
    ok('alarm and failed are red', '*A*' in red and '*F*' in red, colors)

    click('Watch', '.tools-nav'); ok('watch says how to start', 'P, M, S' in text('.tools'), text('.tools'))
    js("document.querySelector('.pane.shown textarea').focus()"); type_('m'); time.sleep(.3); type_('s')
    ok('the monitor shows up', until(lambda: 'Live' in text('.tools') and 'DEG F' in text('.tools')), text('.tools'))
    ok('with trends', until(lambda: len(q('.spark')) >= 2, 20), text('.tools')); time.sleep(.3); shot('3-watch')
    trace = q('.trace')[-1]; ActionChains(d).move_to_element_with_offset(trace, -int(trace.size['width'] / 2) + 3, 0).perform()
    first = until(lambda: text('.tip')); ok('pointing at a graph shows the value there', first and any(c.isdigit() for c in first) and ':' in first, first); time.sleep(5)
    ok('and it stays through the next pass', bool(text('.tip')) and len(q('.dot')) == 1, text('.tools')); shot('3-hover')
    ActionChains(d).move_to_element(q('.tools-nav')[0]).perform(); ok('until the mouse leaves', until(lambda: not q('.tip')))
    # Looks at the color of each character, since the terminal may split a code over several spans.
    lost = js("""const plain=getComputedStyle(document.querySelector('.pane.shown .xterm-rows')).color, out=[];
      for(const r of document.querySelectorAll('.pane.shown .xterm-rows > div')){let t='',c=[];
        for(const e of r.childNodes){const k=e.nodeType==1?getComputedStyle(e).color:plain;for(const x of e.textContent){t+=x;c.push(k)}}
        const m=/\\*[AF]\\*|-N-/.exec(t);if(m&&c.slice(m.index,m.index+3).includes(plain))out.push(t)}
      return out""")
    ok('every status keeps its color while it scrolls', not lost and '*F*' in screen(), lost)
    ok('an overridden point says OPER', 'OPER' in text('.tools'), text('.tools'))
    click('Checkout', '.tools-nav'); click('Add points', '.tools'); until(lambda: q('dialog textarea')); click('Use the last report', 'dialog')
    ok('the list can come from the last point log', until(lambda: js("return document.querySelector('dialog textarea').value.split('\\n').length") == 4)); shot('4-load')
    click('Add points', 'dialog'); until(lambda: not q('dialog')); ok('the value is the live one', until(lambda: '7.0' in text('.reading')), text('.reading'))
    click('Pass', '.tools'); ok('pass records the value', until(lambda: '1 of 4' in text('.tools')), text('.tools'))
    put('.now input', 'Sensor reads high, "check" wiring'); click('Fail', '.tools')
    ok('fail too', until(lambda: '2 of 4' in text('.tools') and '1 failed' in text('.tools')), text('.tools')); shot('5-checkout')
    js("document.querySelector('.pane.shown textarea').focus()"); time.sleep(5)
    ok('the panel got only what was typed', received() == typed, (received(), typed))
    type_('#'); click('Watch', '.tools-nav'); ok('stopping it is noticed', until(lambda: 'stopped' in text('.tools')), text('.tools'))
    js("document.querySelector('.pane.shown textarea').focus()"); type_('q'); time.sleep(.2); type_('q'); time.sleep(.3)

    js("document.querySelector('.pane.shown textarea').focus()"); time.sleep(.3)
    type_('b'); ok('logging off with overrides asks first', until(lambda: '2 points still overridden' in text('dialog')), screen()); shot('6-leave')
    click('Stay connected', 'dialog'); until(lambda: not q('dialog')); typed = typed[:-1]; ok('staying sends nothing', 'Are you sure' not in screen() and received() == typed, (received(), typed))
    press('w', C); ok('so does closing the tab', until(lambda: q('dialog .over-list')))
    press(Keys.ESCAPE); until(lambda: not q('dialog'))
    wid = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', 'K-Square'], capture_output=True, text=True).stdout.split()
    if wid: close_window(int(wid[-1]))
    ok('and closing the window', until(lambda: 'Quit anyway' in text('dialog')), wid)
    click('Stay connected', 'dialog'); until(lambda: not q('dialog'))
    for n in ['BLD990.AHU01.MAD', 'BLD990.AHU01.RFN']:
        for k in ['p', 'o', 'r', n + E, '8' + E, 'q', 'q']: type_(k); time.sleep(.3)
    ok('releasing by hand empties the list', until(lambda: 'overridden' not in text('.status')) and all(not v for v in slots().values()), slots())
    ok('and still nothing else was sent', received() == typed, (received(), typed))
finally:
    try: d.quit()
    except Exception: pass
    time.sleep(1)
L = '\n'.join(open(f).read() for f in glob.glob(HOME + '/logs/*/*.log'))
ok('the log has the panel password and both commands', '>> panel' in L and 'commanded to 7.0' in L and 'BLD990.AHU01.MAD released' in L, L)
d = webdriver.Remote('http://127.0.0.1:4444', options=opts)
try:
    until(lambda: q('.empty')); press('s', C); until(lambda: 'Connected' in text('.status'))
    type_('x' + E + E + E + E + E); ok('unreadable text offers the speed finder', until(lambda: 'speed may be wrong' in text('.toast')), text('.toast')); shot('7-garbage')
    sent = len(open(RAW).read()); click('Find the speed', '.toast'); seen('press Enter'); time.sleep(2)
    ok('the finder waits for you', len(open(RAW).read()) == sent, open(RAW).read())
    n = 0
    while 'Speed found' not in screen() and n < 9: n += 1; type_(E); time.sleep(.9 if n < 6 else 1.6)
    shot('8-finding'); ok('one Enter for each press', len(open(RAW).read()) == sent + n, (open(RAW).read(), n))
    ok('the finder lands on 19200', until(lambda: 'Speed found: 19200' in screen(), 15), screen())
    ok('and sets it', js("return document.querySelector('.status select').value") == '19200'); time.sleep(.3); shot('9-found')
    seen('Bye?'); type_('p'); ok('the panel works from there', seen('Operation'), screen())
finally:
    d.quit(); time.sleep(.5)
    for p in procs: p.kill()
sys.exit(fails > 0)
