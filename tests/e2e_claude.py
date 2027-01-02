"""The developer link, with the official MCP client in the place of Claude Code, and the pretend panel: needs Linux, Xvfb, tauri-driver, WebKitWebDriver, socat, xdotool, python-xlib mcp and node."""
import glob, json, os, shutil, subprocess, sys, time
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.options import ArgOptions

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.environ.get('KSQ_APP', ROOT + '/src-tauri/target/release/ksq')
OUT = '/tmp/e2e-claude'
HOME = OUT + '/home'
shutil.rmtree(OUT, ignore_errors=True); os.makedirs(HOME); os.makedirs(OUT + '/user')
json.dump({'startLocal': False, 'devClaude': True}, open(HOME + '/settings.json', 'w'))
A, B = OUT + '/ttyA', OUT + '/ttyB'
procs = [subprocess.Popen(['socat', f'pty,raw,echo=0,link={A}', f'pty,raw,echo=0,link={B}'])]
while not os.path.exists(B): time.sleep(.05)
STATE = OUT + '/state.json'
fake = lambda *a, **e: procs.append(subprocess.Popen(['node', ROOT + '/tests/fakepanel.ts', *a], env={**os.environ, **e}))
RAW = OUT + '/raw'
fake('2323', STATE=STATE, REAL='1'); fake(B, '19200', A, RAW=RAW)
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

import asyncio, threading
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
def mcp(*calls):
    """Starts the link as Claude Code does, from the file the app wrote, and makes some calls."""
    async def go():
        c = json.load(open(HOME + '/claude-mcp.json'))['mcpServers']['ksq-terminal']
        async with stdio_client(StdioServerParameters(command=c['command'], args=c['args'], env={**os.environ, **c['env']})) as (r, w):
            async with ClientSession(r, w) as s:
                await s.initialize()
                if calls == ('tools',): return [t.name for t in (await s.list_tools()).tools]
                out = []
                for name, args in calls:
                    x = await s.call_tool(name, args); out.append((x.model_dump(by_alias=True)['isError'], x.content[0].text))
                return out
    return asyncio.run(go())
def one(name, **args): return mcp((name, args))[0]

json.dump([{'id': 'a', 'type': 'telnet', 'name': 'AHU', 'group': '', 'host': '127.0.0.1', 'port': 2323}], open(HOME + '/hosts.json', 'w'))
os.makedirs(OUT + '/user/.local/bin'); f = OUT + '/user/.local/bin/claude'; open(f, 'w').write('#!/bin/sh\necho "started with $@"; exec cat\n'); os.chmod(f, 0o755)
boot()
try:
    until(lambda: q('.host .row')); ok('the Claude area shows when it is switched on', until(lambda: q('.claude')[0].is_displayed()))
    ok('the tools are listed', mcp('tools') == ['list_tabs', 'read_tab', 'type_in_tab'])
    connect(); ok('no tab is on to begin with', 'No tab is switched on' in one('list_tabs')[1]); ok('so nothing can be read', one('read_tab', tab='x')[0])
    click('Let Claude use AHU', '.claude'); until(lambda: 'Can use AHU' in text('.claude')); tab = json.loads(one('list_tabs')[1])[0]
    ok('a tab that was switched on can be typed in', tab['name'] == 'AHU' and tab['can_type'], tab); tab = tab['tab']
    r = one('type_in_tab', tab=tab, text='hCLD\rpanel\r', why='Logging on'); ok('it logs on and gets the answer', not r[0] and 'Logged on successfully' in r[1] and r[1].rstrip().endswith('Bye?') and '\x1b' not in r[1], r)
    r = one('type_in_tab', tab=tab, text='plBLD990.AHU01*\r', why='Listing the AHU points'); ok('it can log points', 'BLD990.AHU01.SAT' in r[1], r)
    ok('the person sees what it typed and why', 'plBLD990.AHU01*⏎' in text('.claude') and 'Listing the AHU points' in text('.claude') and 'POINT LOG' in screen(), text('.claude')); shot('1-working')
    r = one('type_in_tab', tab=tab, text='lBLD990.AHU01.SAT\\r', why='Enter spelled out'); ok('a spelled-out Enter is pressed, not typed', 'End of report' in r[1] and '\\' not in received(), (r, received()[-40:]))
    r = one('type_in_tab', tab=tab, text='lBLD990.AHU01.SAT', enter=True, why='Enter as an option'); ok('so is Enter as an option', 'End of report' in r[1], r)
    r = one('read_tab', tab=tab, lines=5); ok('it can read', 'End of report' in r[1], r)
    one('type_in_tab', tab=tab, text='cvBLD990.AHU01.MAD\r7\r8\rqq', why='Commanding a test point'); ok('commands count as overrides', until(lambda: '1 overridden' in text('.status')))
    r = one('type_in_tab', tab=tab, text='b', why='Logging off'); ok('logging off with overrides is refused', r[0] and 'BLD990.AHU01.MAD' in r[1], r)
    n = len(received()); res = []; t = threading.Thread(target=lambda: res.append(one('type_in_tab', tab=tab, text='z' * 400, why='A long text'))); t.start()
    until(lambda: len(received()) > n + 20); click('Stop Claude', '.claude'); t.join(20)
    ok('Stop works halfway', res and res[0][0] and 'stopped' in res[0][1] and len(received()) < n + 300, (res, len(received()) - n)); shot('2-stopped')
    ok('and takes the tab away', one('type_in_tab', tab=tab, text='p', why='x')[0] and len(received()) < n + 300)
    click('Open Claude Code', '.claude'); ok('Claude Code opens beside the tab, already connected', until(lambda: len(q('.pane.shown')) == 2) and seen('--mcp-config') and 'claude-mcp.json' in screen().replace('\n', ''), screen()); time.sleep(.3); shot('3-beside')
    press(',', C); until(lambda: q('.settings')); click('Developer', '.settings-nav'); time.sleep(.3); shot('4-settings')
    js("document.querySelector('.page input[type=checkbox]').click()"); until(lambda: not q('.claude')[0].is_displayed())
    ok('switching it off closes the link', 'link is off' in one('list_tabs')[1] and not os.path.exists(HOME + '/dev-link.json'))
finally:
    try: d.quit()
    except Exception: pass
    time.sleep(.5); drv.kill()
    for p in procs: p.kill()
L = '\n'.join(open(f).read() for f in glob.glob(HOME + '/logs/*/*.log'))
ok('the log tells Claude from the person', '[Claude types "plBLD990.AHU01*\\r": Listing the AHU points]' in L, L[:1500])
sys.exit(fails > 0)
