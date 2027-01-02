"""TV cold boot regression. Exercise the actual packaged HTML with no other responses."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from tv_home import build

bundle = build()
assert bundle.startswith('<!doctype html>\n')
assert bundle.endswith('<!-- aura-tv-v1 complete -->\n')
assert '<script src=' not in bundle and 'fonts.googleapis.com' not in bundle
origin = 'https://gnaidu05.github.io/Iptv/webstb/'
url = origin + '?app=1&ott=1&player=24&xstream=1&tv=1'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'))
    for mode in ('offline', 'stalled', 'slow CPU'):
        page = browser.new_page(viewport={'width': 1280, 'height': 720})
        errors, pending = [], []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.add_init_script('window.AuraShell={diag:function(){}}')
        if mode == 'slow CPU':
            dev = page.context.new_cdp_session(page)
            dev.send('Emulation.setCPUThrottlingRate', {'rate': 6})

        def serve(route):
            if route.request.url == url and route.request.is_navigation_request():
                return route.fulfill(content_type='text/html; charset=utf-8', body=bundle)
            if mode == 'offline':
                return route.abort('internetdisconnected')
            pending.append(route)  # leave every optional request unresolved

        page.route('**/*', serve)
        page.goto(url, wait_until='commit', timeout=5000)
        page.wait_for_function("window.auraHomeReady && document.querySelector('#tvbar button')", timeout=5000)
        elapsed = page.evaluate('Math.round(performance.now())')
        assert page.evaluate("TV && NATIVE_APP && CH.length>100 && OTT.some(m=>m.partner) && partners.names().length===5")
        assert page.locator('#boot').is_hidden()
        assert page.locator('#tvFeature h1').is_visible()
        page.keyboard.press('ArrowDown')
        assert page.locator('#tvrows .sel').is_visible()
        page.locator('[data-act=settings]').click(timeout=3000)
        assert page.locator('#help').is_visible()
        page.keyboard.press('Escape')
        page.locator('[data-act=browse]').click(timeout=3000)
        assert page.locator('#tvrows .sel').is_visible()
        assert not errors, errors
        print(mode, elapsed, 'ms to Home. Remote, Settings, Live TV passed.', flush=True)
        for route in pending:
            route.abort()
        page.close()
    browser.close()
