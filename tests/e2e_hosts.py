"""Hosts, tabs, splits, keys and logs in the real app. Needs what e2e.py needs, with the test user "tester" (password hunter2pw)."""
import glob, json, os, shutil, subprocess, sys, time
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.options import ArgOptions

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('KSQ_APP', ROOT + '/src-tauri/target/release/ksq')
OUT = '/tmp/e2e-hosts'; HOME = OUT + '/home'
shutil.rmtree(OUT, ignore_errors=True); os.makedirs(HOME); os.makedirs(OUT + '/user')
json.dump({'shell': '/bin/bash', 'startLocal': False}, open(HOME + '/settings.json', 'w'))
json.dump([{'id': 'a', 'type': 'ssh', 'name': 'bench', 'group': 'Lab', 'host': '127.0.0.1', 'port': 2222, 'user': 'tester'},
           {'id': 'b', 'type': 'ssh', 'name': 'other', 'group': 'Lab', 'host': '127.0.0.1', 'port': 2222, 'user': 'nobody1'}], open(HOME + '/hosts.json', 'w'))
for i in range(1, 15):
    f = f'{HOME}/logs/2026-11-{i:02}'; os.makedirs(f); open(f + '/08-30-00_bench.log', 'w').write('# bench\n# SSH tester@127.0.0.1:2222\n# Started\n')
open(OUT + '/user/.bashrc', 'w').write("PS1='local:~$ '\n")
os.environ.update(KSQ_HOME=HOME, HOME=OUT + '/user')
drv = subprocess.Popen([os.environ.get('TAURI_DRIVER', '/tmp/td/bin/tauri-driver')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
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
def q(s): return d.find_elements('css selector', s)
def text(s): return js("return document.querySelector(arguments[0])?.innerText ?? ''", s)
def screen(s='.pane.focus'): return js("return [...document.querySelectorAll(arguments[0]+' .xterm-rows > div')].map(e=>e.textContent.replace(/\\u00a0/g,' ')).join('\\n')", s)
def seen(t, sec=12): return until(lambda: t in screen(), sec)
def shot(n): d.save_screenshot(f'{OUT}/{n}.png')
def type_(s): ActionChains(d).send_keys(s).perform()
def press(key, *mods):
    c = ActionChains(d)
    for m in mods: c.key_down(m)
    c.send_keys(key)
    for m in reversed(mods): c.key_up(m)
    c.perform()
def row(name): return next(e for e in q('.host .row') if name in e.get_attribute('textContent'))
def button(words, within): return next(e for e in q(within + ' button') if e.get_attribute('textContent').strip().startswith(words) and e.is_displayed())
def right(e): ActionChains(d).context_click(e).perform(); until(lambda: q('.menu'))
def tap(s, i=0):
    def go(): q(s)[i].click(); return True
    return until(go, 3)
def tabs(): return len(q('.tab'))
C, S, E = Keys.CONTROL, Keys.SHIFT, Keys.ENTER

try:
    ok('hosts are listed', until(lambda: len(q('.host .row')) == 2, 20), js('return document.body.innerText')); shot('0-start')
    row('bench').click(); time.sleep(.7)
    ok('one click only picks a host', tabs() == 0 and 'on' in row('bench').get_attribute('class').split())
    ActionChains(d).double_click(row('bench')).perform()
    ok('two clicks connect, once', until(lambda: tabs() == 1) and not time.sleep(.5) and tabs() == 1)
    if seen('yes/no', 8): type_('yes' + E)
    ok('it asks for a password', seen('password:'), screen()); type_('hunter2pw' + E); seen('tester@')
    tap('.tab .icon-button')
    ok('the x closes a live tab at once', until(lambda: tabs() == 0, 3), text('.toast'))

    right(row('bench')); shot('1-menu')
    ok('right-click has the host actions', all(w in text('.menu') for w in ['Connect', 'Edit', 'Logs', 'Set up passwordless login', 'Delete']), text('.menu'))
    press(Keys.ESCAPE); ok('Escape closes the menu', until(lambda: not q('.menu'), 2))
    right(row('bench')); button('Edit', '.menu').click()
    ok('Edit opens its settings', until(lambda: text('dialog h2') == 'Edit bench')); shot('2-edit')
    button('Set up passwordless login', 'dialog').click()
    ok('key setup asks for the password in a tab', seen('password:', 20), screen())
    type_('wrong' + E); ok('a wrong password can be tried again', until(lambda: screen().count('password:') >= 2, 15), screen())
    type_('hunter2pw' + E)
    ok('and reports success', until(lambda: 'now lets you in without a password' in text('.toast'), 30), text('.toast') + screen()); shot('3-key')
    ok('its tab closes', until(lambda: tabs() == 0))
    ok('the key stays private', os.stat(OUT + '/user/.ssh/id_ed25519').st_mode & 0o777 == 0o600)
    button('Connect', '.toast').click()
    ok('connecting needs no password', seen('tester@') and 'password' not in screen(), screen())
    right(row('bench')); button('Set up', '.menu').click()
    ok('doing it again changes nothing', until(lambda: 'already lets you in' in text('.toast'), 20) and tabs() == 1, text('.toast'))

    press('s', C, S); until(lambda: q('.palette')); shot('4-split-list'); type_('new local' + E)
    ok('a split shows two terminals', until(lambda: len(q('.pane.shown')) == 2), len(q('.pane.shown')))
    ok('the new one has the keys', seen('local:~$')); type_('echo right-side' + E); seen('right-side')
    ok('a split is one tab, with a bar over each terminal', tabs() == 1 and [e.get_attribute('textContent') for e in q('.head')] == ['bench', 'Local'] and q('.tab')[0].get_attribute('textContent') == 'bench | Local', (tabs(), text('.heads')))
    ok('the bars line up with the terminals', all(abs(h.rect['x'] - (p.rect['x'] - 10)) < 2 and abs(h.rect['width'] - p.rect['width'] - 15) < 2 for h, p in zip(q('.head'), q('.pane.shown'))), [e.rect for e in q('.head')])
    a, b = [e.rect for e in q('.pane.shown')]
    ok('side by side and even', abs(a['width'] - b['width']) < 3 and a['x'] + a['width'] < b['x'] and a['y'] == b['y'], (a, b))
    ActionChains(d).move_to_element(q('.pane.shown')[0]).click().perform()
    ok('a click moves the keys', until(lambda: 'tester@' in screen())); type_('echo left-side' + E)
    ok('typing goes there', seen('left-side') and 'left-' not in screen('.pane.shown:not(.focus)'), screen())
    cols = lambda: js("return [...document.querySelectorAll('.pane.shown .xterm-screen')].map(e=>e.offsetWidth)"); w = cols()
    ActionChains(d).drag_and_drop_by_offset(q('.divider')[0], 120, 0).perform(); time.sleep(.4)
    ok('the divider resizes both', cols()[0] > w[0] + 80 and cols()[1] < w[1] - 80, (w, cols())); shot('5-split')
    press('l', C); ok('a new tab stands alone', until(lambda: len(q('.pane.shown')) == 1) and tabs() == 2)
    tap('.tab-name'); ok('the split comes back with its tab', until(lambda: len(q('.pane.shown')) == 2))
    right(q('.tab')[1]); button('Show beside', '.menu').click()
    ok('an open tab can join', until(lambda: len(q('.pane.shown')) == 3) and tabs() == 1); shot('6-three')
    press('x', C, S); ok('and leave', until(lambda: len(q('.pane.shown')) == 1) and tabs() == 2)
    tap('.tab-name'); until(lambda: len(q('.pane.shown')) == 2)
    tap('.head .icon-button'); ok('the x on a bar closes one and leaves the other', until(lambda: len(q('.pane.shown')) == 1 and tabs() == 2) and seen('right-side'), screen())
    ok('at full width', q('.pane.shown')[0].rect['width'] > 800, q('.pane.shown')[0].rect)

    side = lambda: js("return document.querySelector('.side').offsetWidth"); w = side()
    ActionChains(d).drag_and_drop_by_offset(q('.grip')[0], 90, 0).perform(); time.sleep(.3)
    ok('the sidebar resizes', abs(side() - w - 90) < 4 and js("return localStorage.getItem('side')") == str(side()), (w, side())); shot('6b-side')
    ActionChains(d).double_click(q('.grip')[0]).perform(); ok('and resets', until(lambda: side() == w), side())
    n = len([f for f in glob.glob(HOME + '/logs/*/*.log') if open(f).read().startswith('# bench\n')])
    right(row('bench')); button('Logs', '.menu').click()
    ok('logs show the last 10', until(lambda: len(q('.log-row')) == 10) and f'Last 10 of {n}' in text('dialog'), text('dialog')); shot('7-logs')
    button('Show all', 'dialog').click(); ok('or all of them', len(q('.log-row')) == n, (len(q('.log-row')), n))
    js("const [a,b]=document.querySelectorAll('dialog input');a.value='2026-11-03';b.value='2026-11-05';b.dispatchEvent(new Event('input'))")
    ok('or those between two dates', len(q('.log-row')) == 3, text('dialog')); shot('8-dates'); press(Keys.ESCAPE)

    press(',', C); until(lambda: q('.theme')); js("[...document.querySelectorAll('.theme')].find(e=>e.textContent.includes('Monokai')).click()")
    ok('Monokai applies', until(lambda: js("return getComputedStyle(document.body).backgroundColor") == 'rgb(39, 40, 34)')); time.sleep(.2); shot('9-monokai')
finally:
    time.sleep(.3); d.quit(); time.sleep(1); drv.terminate()
L = '\n'.join(open(f).read() for f in glob.glob(HOME + '/logs/*/*.log'))
ok('no SSH password is in a log', 'hunter2pw' not in L)
sys.exit(fails > 0)
