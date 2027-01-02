"""Checkouts that outlive the app, and their Excel file, with the pretend panel: needs Linux, Xvfb, tauri-driver, WebKitWebDriver, socat, xdotool, python-xlib openpyxl and node."""
import glob, json, os, shutil, subprocess, sys, time
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.options import ArgOptions

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('KSQ_APP', ROOT + '/src-tauri/target/release/ksq')
OUT = '/tmp/e2e-checkout'
HOME = OUT + '/home'
shutil.rmtree(OUT, ignore_errors=True); os.makedirs(HOME); os.makedirs(OUT + '/user')
json.dump({'startLocal': False}, open(HOME + '/settings.json', 'w'))
A, B = OUT + '/ttyA', OUT + '/ttyB'
procs = [subprocess.Popen(['socat', f'pty,raw,echo=0,link={A}', f'pty,raw,echo=0,link={B}'])]
while not os.path.exists(B): time.sleep(.05)
STATE = OUT + '/state.json'
fake = lambda *a, **e: procs.append(subprocess.Popen(['node', ROOT + '/tests/fakepanel.ts', *a], env={**os.environ, **e}))
RAW = OUT + '/raw'
fake('2323', STATE=STATE, SWAP='3'); fake(B, '19200', A, RAW=RAW)
os.environ.update(KSQ_HOME=HOME, KSQ_EXTRA_PORT=A, HOME=OUT + '/user', KSQ_SAVE_TO=OUT)
time.sleep(2)
opts = ArgOptions(); opts.set_capability('browserName', 'wry'); opts.set_capability('tauri:options', {'application': APP})
fails = 0
def ok(name, cond, extra=''):
    global fails
    fails += not cond
    print(('ok   ' if cond else 'FAIL ') + name, extra if not cond else '')
def js(s, *a): return d.execute_script(s, *a)
def boot():
    global d, drv
    drv = subprocess.Popen([os.environ.get('TAURI_DRIVER', '/tmp/td/bin/tauri-driver')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(2)
    d = webdriver.Remote('http://127.0.0.1:4444', options=opts)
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

def keys(s):
    for k in s.split(' '): type_({'~': E}.get(k, k)); time.sleep(.25)
def focus(): js("document.querySelector('.pane.shown textarea').focus()")
def connect():
    global typed
    js("[...document.querySelectorAll('.host .row')].find(e=>e.textContent.includes('AHU')).click()")
    typed = ''; seen('Hello?')
def logon(): keys('h'); type_('KO' + E); seen('password'); type_('panel' + E); seen('Bye?')
def page(name): click(name, '.tools-nav'); time.sleep(.2)

json.dump([{'id': 'a', 'type': 'telnet', 'name': 'AHU', 'group': '', 'host': '127.0.0.1', 'port': 2323}], open(HOME + '/hosts.json', 'w'))
boot()
try:
    until(lambda: q('.host .row')); connect(); logon()
    tap = lambda: js("document.querySelector('.tools-button').click()"); tap(); until(lambda: q('.tools-nav')); ok('the button opens the panel tools', q('.tools')[0].is_displayed())
    js("document.querySelector('.tools-nav .icon-button').click()"); ok('and the x closes them', until(lambda: not q('.tools')[0].is_displayed())); tap()
    page('Panel'); ok('the instance number comes with the logon', until(lambda: '13933' in text('.facts')), text('.tools')); shot('1-panel')
    focus(); keys('s h f d ~ ~'); ok('the panel name and settings come with the report', until(lambda: all(w in text('.facts') for w in ['MOD220-55', '10.0.2.2', '00:C0:E4:03:30:BD', '19200'])), text('.tools'))
    keys('c'.replace('c', 'l ~ ~') + ' q e s d q q q a n t l ~ q'); ok('the other reports too', until(lambda: len(q('details.report')) == 4), text('.tools'))
    js("document.querySelector('details.report').open=true"); shot('2-panel')
    keys('p l'); type_('BLD990.AHU01*' + E); seen('End of report')
    keys('d d n'); type_('BLD990.AHU01*' + E); time.sleep(.3); type_(E); time.sleep(.3); type_(E); seen('DEFINITION'); time.sleep(.3)
    page('Checkout'); click('Add points', '.tools'); until(lambda: q('dialog textarea')); click('Use the last report', 'dialog'); click('Add points', 'dialog'); until(lambda: not q('dialog'))
    ok('the checkout has the panel name and number', 'MOD220-55 · 13933' in text('.which'), text('.which'))
    ok('with each point\'s type and address', 'LAO · 13933 0 00 20' in text('.now'), text('.now'))
    click('Pass', '.tools'); until(lambda: '1 of 4' in text('.tools')); put('.now input', '=reads high, "check" wiring'); click('Fail', '.tools'); until(lambda: '2 of 4' in text('.tools')); shot('3-checkout')
    rows = lambda: js("return [...document.querySelectorAll('.pick .point')].map(e=>e.textContent.split('.').pop())")
    marks = lambda: js("return [...document.querySelectorAll('.pick .mark')].map(e=>e.textContent).join('|')")
    some = lambda: js("return [...document.querySelectorAll('.pick.sel .point')].map(e=>e.textContent.split('.').pop())")
    def row(i, *mods):
        c = ActionChains(d)
        for m in mods: c.key_down(m)
        c.click(q('.pick')[i])
        for m in mods: c.key_up(m)
        c.perform(); time.sleep(.15)
    def right(i): ActionChains(d).context_click(q('.pick')[i]).perform(); until(lambda: q('.menu'))
    start = rows(); row(0); row(2, S); ok('Shift selects a range', some() == start[:3] and '3 selected' in text('.tools'), some())
    row(1, C); ok('Ctrl takes one out', some() == [start[0], start[2]], some())
    right(2); ok('the menu works on all of them', 'Delete 2 points' in text('.menu') and 'Edit' not in text('.menu'), text('.menu')); shot('3-menu')
    click('Delete', '.menu'); ok('delete', until(lambda: rows() == [start[1], start[3]]), rows())
    click('Undo', '.toast'); ok('undo puts them back in order', until(lambda: rows() == start), rows())
    row(3); ok('a plain click selects one', some() == [start[3]], some()); press('a', C); ok('Ctrl+A selects all', until(lambda: len(some()) == 4), some())
    right(0); click('Reset', '.menu'); ok('reset unchecks', until(lambda: marks() == '|||'), marks()); click('Undo', '.toast'); ok('and can be undone', until(lambda: marks() == '✓|✗||'), marks())
    row(3); right(3); click('Edit', '.menu'); until(lambda: q('dialog input')); shot('3-edit')
    put('dialog input', 'BLD990.AHU01.MAD'); click('Save', 'dialog'); ok('a name that is there already is refused', 'already in' in text('dialog'), text('dialog'))
    put('dialog input', 'BLD990.AHU01.OAT'); put('dialog .two label:last-child input', '13933 1 02 03'); click('Save', 'dialog'); until(lambda: not q('dialog')); time.sleep(1)
    ok('an edited address stays', '13933 1 02 03' in text('.now'), text('.now'))
    right(0); click('Add points below', '.menu'); until(lambda: q('dialog textarea')); put('dialog textarea', 'X.NEW'); click('Add points', 'dialog'); ok('points go in below', until(lambda: rows()[1] == 'NEW'), rows())
    row(1); press(Keys.DELETE); ok('the Delete key works', until(lambda: rows() == start), rows()); row(2)
    page('Notes'); js("document.querySelector('.note-form textarea').focus()"); ActionChains(d).send_keys('valve sticks at 40').perform(); press(E, S); ActionChains(d).send_keys('ask dan' + E).perform()
    ok('a note is added', until(lambda: len(q('.memo')) == 1 and 'ask dan' in text('.memo')), text('.tools'))
    ActionChains(d).send_keys('second' + E).perform(); until(lambda: len(q('.memo')) == 2); js("document.querySelector('.memo .what').click()"); ActionChains(d).send_keys(' one' + E).perform()
    ok('and changed', until(lambda: 'second one' in text('.memo')), text('.tools')); shot('3-notes'); page('Checkout')
    ok('the panel got only what was typed', received() == typed, (received(), typed))
    time.sleep(.6)
    subprocess.run(['pkill', '-9', '-x', 'ksq']); drv.kill(); subprocess.run(['pkill', '-f', 'WebKitWebDriver --port=4445']); time.sleep(1.5); boot()
    until(lambda: q('.host .row')); connect(); logon()
    press('e', C, S); ok('after a crash it goes on where it was', until(lambda: '2 of 4 checked, 1 failed' in text('.tools')) and 'RFN' in text('.now'), text('.tools'))
    ok('the panel information is still there', (page('Panel'), '10.0.2.2' in text('.facts'))[1], text('.tools'))
    page('Notes'); ok('and the notes', 'valve sticks at 40' in text('.tools') and 'second one' in text('.tools') and 'Other' not in text('.tools'), text('.tools'))
    page('Checkout'); click('Save as Excel', '.tools'); f = until(lambda: glob.glob(OUT + '/*.xlsx'))
    ok('the file is named after the panel', f and os.path.basename(f[0]) == time.strftime('Checkout_MOD220-55_13933_%Y-%m-%d.xlsx'), f)
    import openpyxl
    w = openpyxl.load_workbook(f[0]); a = w['Checkout']; rows = [[c.value for c in r] for r in a.iter_rows()]
    at = next(i for i, r in enumerate(rows) if r[0] == 'Point'); pts = rows[at + 1:]
    ok('with a page each for points, panel and FLN devices', w.sheetnames == ['Checkout', 'Panel info', 'FLN devices'], w.sheetnames)
    ok('the points are right', [r[2:4] for r in pts][0] == ['LAO', '13933 0 00 20'] and [r[4] for r in pts] == ['Pass', 'Fail', 'Not checked', 'Not checked'] and pts[1][5] == 55.5 and pts[1][6] == 'DEG F' and pts[1][9] == '=reads high, "check" wiring' and a.cell(at + 3, 10).data_type == 's', pts)
    info = {r[0].value: r[1].value for r in w['Panel info'].iter_rows()}
    ok('the panel page has its settings', info.get('IP Address') == '10.0.2.2' and info.get('MAC Address') == '00:C0:E4:03:30:BD' and info.get('Fln Type') == 'MSTP' and info.get('Device Location') == 'Penthouse', info)
    ok('the FLN page has its devices', w['FLN devices']['A2'].value == 'BLD990.F2.Tec001' and w['FLN devices'].max_row == 3)
    press('w', C); press('w', C); until(lambda: not q('.tab')); connect();
    press('e', C, S); page('Checkout'); focus(); logon()
    ok('another panel puts the checkout away', until(lambda: 'No checkout open' in text('.which')) and 'put away' in text('.toast'), text('.tools') + text('.toast')); shot('4-other')
    page('Notes'); ok('its notes show as another panel\'s', 'MOD220-55' in text('.tools') and 'valve sticks' in text('.tools'), text('.tools')); page('Checkout')
    click('Saved', '.tools'); ok('and it can be picked from the list', until(lambda: '2 of 4 checked, 1 failed' in text('dialog')), text('dialog')); shot('5-saved')
    js("document.querySelector('.saved').click()"); ok('opening it again', until(lambda: 'MOD220-55' in text('.which') and not q('dialog')), text('.which'))
finally:
    try: d.quit()
    except Exception: pass
    time.sleep(.5); drv.kill()
    for p in procs: p.kill()
ok('one file holds it', len(glob.glob(HOME + '/checkouts/*.json')) == 1, os.listdir(HOME + '/checkouts'))
sys.exit(fails > 0)
