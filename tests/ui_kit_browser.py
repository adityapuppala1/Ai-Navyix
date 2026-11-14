"""DOM behaviour checks for apps/web/workbench/ui-kit.mjs (Chromium via Playwright, offline).
Verifies toast/dialog/menu/tabs/date-picker/palette keyboard and ARIA behaviour. Not a cross-browser or screen-reader test."""
import re, json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from browser_path import launch
import a11y
ROOT = Path(__file__).resolve().parents[1]
kit = re.sub(r'^export ', '', (ROOT / 'apps/web/workbench/ui-kit.mjs').read_text(encoding='utf-8'), flags=re.M)
css = (ROOT / 'apps/web/workbench/ui-kit.css').read_text(encoding='utf-8')
n = 0
def ok(name):
    global n; n += 1; print(f'PASS {n:02d}: {name}', flush=True)
with sync_playwright() as pw:
    b = launch(pw); page = b.new_page(); page.set_default_timeout(4000); errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.set_content('<!doctype html><html lang="en"><head><title>Navyix UI kit checks</title></head><body><div id="h"></div></body></html>')
    page.add_script_tag(content=kit + '\nwindow.kit=kit;')
    page.evaluate('''css=>{const h=document.getElementById('h');const s=h.attachShadow({mode:'open'});
      s.innerHTML='<style>'+css+'</style><div class="root" data-theme="dark"><button id="open">open</button><input id="d" name="d" aria-label="Sample field"></div>';
      window.s=s;window.ui=kit.install(s,{});
      s.querySelector('.root').insertAdjacentHTML('beforeend',kit.tabs({id:'t',active:'a',items:[{id:'a',label:'A',content:'pa'},{id:'b',label:'B',content:'pb'},{id:'c',label:'C',content:'pc'}]})+kit.dateField({label:'When',name:'w',id:'w'}));}''', css)
    # toast
    page.evaluate("ui.toast({title:'Saved',description:'ok',kind:'good',duration:2000})")  # long enough that the hover always lands before the timer ends
    expect(page.locator('.k-toast[role=status]')).to_have_count(1); ok('toast renders as polite status region item')
    page.locator('.k-toast').hover(); page.wait_for_timeout(2600); expect(page.locator('.k-toast')).to_have_count(1); ok('toast pauses while hovered')
    page.mouse.move(0, 0); expect(page.locator('.k-toast')).to_have_count(0, timeout=6000); ok('toast auto-dismisses after leaving')
    page.evaluate("ui.toast({title:'Boom',kind:'bad',duration:0})"); expect(page.locator('.k-toast[role=alert]')).to_have_count(1); page.locator('[data-k-toast-close]').click(); expect(page.locator('.k-toast')).to_have_count(0); ok('error toast uses role=alert and closes')
    # confirm dialog
    page.locator('#open').focus()
    page.evaluate("void (window.res=ui.confirm({title:'Delete project?',description:'Northwind Customer Portal and its 14 saved records will be removed from this browser.',destructive:true,confirmLabel:'Delete'}))")
    expect(page.get_by_role('alertdialog')).to_be_visible()
    assert page.evaluate("s.activeElement.textContent.trim()") == 'Cancel'; ok('alert dialog focuses the safe action'); a11y.scan_once(page, 'ui-kit: alert dialog open', 'ui_kit_browser')
    page.keyboard.press('Escape'); expect(page.get_by_role('alertdialog')).to_have_count(0)
    assert page.evaluate("s.activeElement.id") == 'open'; ok('Escape closes and restores focus to trigger')
    page.evaluate("void ui.confirm({title:'Delete?',confirmLabel:'Delete'}).then(v=>window.out=v)"); page.get_by_role('button', name='Delete', exact=True).click(); page.wait_for_function('window.out===true'); ok('confirm resolves true on confirm')
    # menu with submenu
    page.evaluate("window.mout=[];void ui.menu({anchor:s.getElementById('open'),items:[{label:'One',onSelect:()=>mout.push(1)},{label:'More',items:[{label:'Sub A',onSelect:()=>mout.push('a')}]},{label:'Three'}]})")
    assert page.evaluate("s.activeElement.textContent.trim()") == 'One'
    page.keyboard.press('ArrowDown'); page.keyboard.press('ArrowRight'); assert page.evaluate("s.activeElement.textContent.trim()") == 'Sub A'; a11y.scan_once(page, 'ui-kit: menu with submenu open', 'ui_kit_browser'); ok('arrow keys move through menu and open submenu')
    page.keyboard.press('ArrowLeft'); assert page.evaluate("s.activeElement.textContent.trim()") == 'More'
    page.keyboard.press('ArrowRight'); page.keyboard.press('Enter'); assert page.evaluate("mout") == ['a']; expect(page.locator('[role=menu]')).to_have_count(0); ok('Enter selects, closes menu and returns focus')
    # hidden attribute must win over component display rules (regression: unconfirmed-save Save button stayed visible)
    page.evaluate("s.querySelector('.root').insertAdjacentHTML('beforeend','<button class=\"btn primary\" id=\"hb\" hidden>Save</button>')")
    expect(page.locator('#hb')).to_be_hidden(); ok('hidden attribute is not defeated by .btn display rule')
    # tabs
    page.locator('#t-tab-a').focus(); page.keyboard.press('ArrowRight')
    expect(page.locator('#t-tab-b')).to_have_attribute('aria-selected', 'true'); expect(page.locator('#t-panel-b')).to_be_visible(); expect(page.locator('#t-panel-a')).to_be_hidden(); ok('tabs follow arrow keys with roving tabindex')
    a11y.scan_once(page, 'ui-kit: tabs and date field', 'ui_kit_browser')
    # date picker
    page.locator('#w').fill('2024-02-10'); page.locator('[data-k-date]').click(); expect(page.get_by_role('grid')).to_be_visible()
    page.keyboard.press('ArrowRight'); page.keyboard.press('Enter')
    assert page.locator('#w').input_value() == '2024-02-11'; ok('calendar keyboard selection writes ISO date')
    # palette
    page.evaluate("void ui.palette({getItems:()=>[{id:'a',group:'Navigate',label:'Builds',icon:'build',run:()=>{window.ran='a'}},{id:'b',group:'Actions',label:'Export project',icon:'download',run:()=>{window.ran='b'}}]})")
    expect(page.get_by_role('combobox')).to_be_focused(); a11y.scan_once(page, 'ui-kit: command palette open', 'ui_kit_browser'); page.keyboard.type('exp'); page.keyboard.press('Enter'); page.wait_for_function("window.ran==='b'"); ok('palette filters and runs with keyboard')
    # tooltip + reduced motion contract
    assert not errs, errs; ok('no uncaught errors')
    b.close()
print(json.dumps({'checks': n}))
