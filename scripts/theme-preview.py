"""After npm run build: python scripts/theme-preview.py 38 41 8
Main window only, inclusive range: python scripts/theme-preview.py --range 0 99
Requires Python Playwright and its Chromium. All IPC and files are fixtures.
"""
import argparse
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'dist'

IPC = """
window.__TAURI_METADATA__ = {__currentWindow: {label:'main'}, __windows:[{label:'main'}]};
const files = ['Dolomites.mp4', 'Coastline.mov', 'Night train.mkv', 'Sunrise.mp4'];
const gpu = {available:true, ffmpegReady:true};
const status = {gpu, ffmpeg_found:true, ffprobe_found:true, ffmpeg_path:'ffmpeg',
  ffprobe_path:'ffprobe', ffmpeg_version:'7.1', ffprobe_version:'7.1'};
const stats = {totalRenders:4, totalSuccessful:4, totalFailed:0, totalStopped:0, totalRenderTime:260,
  renders:files.map((fileName,id)=>({fileName, id:String(id), inputPath:'C:/Video/'+fileName,
    outputFile:'web_'+fileName, outputPath:'C:/Video/web_'+fileName, status:'completed',
    video:{codec:'h264',bitrate:5,crf:21}, audio:{codec:'aac',bitrate:192},
    createdAt:'2026-10-10T12:00:00Z', renderTime:65, speed:2.5}))};
window.__TAURI_IPC__ = async ({cmd, callback, ...args}) => {
  const values = {
    load_settings: {theme:'procedural', language:'ru', recentVideos:{enabled:false},
      ...(location.search.includes('batch') && {screenAnimation:'none'})},
    check_gpu_compatibility:gpu, check_ffmpeg_status:status, search_ffmpeg_fast:status,
    get_cli_files:location.search.includes('queue') ? files.map(f=>'C:/Video/'+f) : [],
    detect_hardware_info:{cpu_vendor:'Intel',gpu_vendor:'NVIDIA'},
    load_statistics: JSON.stringify(stats), list_presets:[], get_logs_path:'logs',
    check_context_menu_status:{enabled:false,exe_valid:true}
  };
  if (cmd === 'get_render_input_metadata') {
    values[cmd] = args.inputPaths.map((_,i)=>({inputSizeBytes:(i+2)*123456789, durationSeconds:80+43*i}));
  }
  if (cmd === 'save_settings') window.saved = args.settings;
  if (cmd === 'run_ffmpeg_render') return;
  window['_'+callback](values[cmd] ?? null);
};
"""

def check_solids(page):
    failures = page.evaluate("""
      () => {
        const Y = rgb => {
          const [r, g, b] = rgb.match(/[0-9.]+/g).map(Number).map(n => n / 255)
            .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
          return .2126 * r + .7152 * g + .0722 * b + .05;
        };
        return [...document.querySelectorAll('button:enabled, option, .queue-detail-badge')]
          .filter(el => {
            const style = getComputedStyle(el);
            if (!style.backgroundColor.startsWith('rgb(') || style.backgroundImage !== 'none') return false;
            const ratio = Y(style.color) / Y(style.backgroundColor);
            return Math.max(ratio, 1 / ratio) < 4.5;
          }).map(el => [el.className, el.textContent, getComputedStyle(el).color,
            getComputedStyle(el).backgroundColor]);
      }
    """)
    assert not failures, failures


def open_app(browser, query, width=990, height=800):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    build = BUILD.resolve()

    def asset(route):
        url = urlparse(route.request.url)
        path = (build / (url.path.lstrip('/') or 'index.html')).resolve()
        if url.hostname == 'localhost' and build in path.parents and path.is_file():
            route.fulfill(path=path)
        else:
            route.abort()

    page.route('**/*', asset)
    page.add_init_script(IPC)
    page.goto('http://localhost/' + query)
    return page, errors


def export_range(browser, start, end, output, mono, tone=None):
    page, errors = open_app(browser, '?batch', 946, 681)
    page.add_style_tag(content='*, *::before, *::after { animation: none !important; transition: none !important }')
    for seed in range(start, end + 1):
        if tone and (seed - start) % 100 == 0:
            print(f'{seed} / {end}', flush=True)
        if tone == 'light' and seed % 2 == 0:
            continue
        target = output / f'{seed}.png'
        if target.exists():
            continue
        page.locator('.header-nav-btn').nth(3).evaluate('el => el.click()')
        field = page.locator('#theme-seed')
        field.wait_for()
        if mono and not page.locator('#appearance-heading + .setting-row input[type=checkbox]').is_checked():
            page.locator('#appearance-heading + .setting-row input[type=checkbox]').check()
        field.fill(str(seed))
        field.evaluate('el => el.form.requestSubmit()')
        # Odd AMOLED seeds are dark too. Check the applied palette before capture.
        matches = not tone or page.locator('html').get_attribute('data-theme') == tone
        page.locator('.back-button').evaluate('el => el.click()')
        page.locator('.empty-state').wait_for()
        page.locator('.preset-compact-select:enabled').wait_for()
        if errors:
            raise RuntimeError(errors)
        if not matches:
            continue
        temp = target.with_suffix('.tmp')
        temp.write_bytes(page.screenshot(type='png'))
        temp.replace(target)
        if not tone and (seed % 100 == 0 or seed == end):
            print(target, flush=True)
    page.close()


def preview(browser, seed, output, queue, mono=False):
    page, errors = open_app(browser, '?queue' if queue else '')
    nav = page.locator('.header-nav-btn')
    nav.nth(3).click()
    if mono:
        page.locator('#appearance-heading + .setting-row input[type=checkbox]').check()
    field = page.locator('#theme-seed')
    if not queue:
        initial = field.input_value()
        page.locator('.theme-seed button').last.click()
        assert initial != field.input_value()
    field.fill(str(seed))
    field.press('Enter')
    page.wait_for_function('window.saved?.theme === "procedural"')
    assert field.input_value() == str(seed)
    assert page.evaluate('!saved.randomTheme && !saved.sessionTheme')
    primary = page.evaluate("document.documentElement.style.getPropertyValue('--fill-primary')")

    def capture(name):
        page.mouse.move(2, 2)
        page.wait_for_timeout(600)
        assert page.evaluate("document.documentElement.style.getPropertyValue('--fill-primary')") == primary
        assert not errors, errors
        check_solids(page)
        page.screenshot(path=output / f"{seed}-{'mono-' if mono else ''}{name}.png")

    if not queue:
        capture('settings')
        field.focus()
        page.keyboard.press('Tab')
        assert page.locator('.theme-seed button').first.evaluate(
            "el => getComputedStyle(el).outlineStyle !== 'none'")
        page.locator('#app-theme').click()
        page.keyboard.press('Escape')
    page.locator('.back-button').click()
    page.locator('.queue-item' if queue else '.empty-state').first.wait_for()
    capture('queue' if queue else 'main')
    if queue:
        page.locator('.ctrl-btn').first.click()
        capture('processing')
        page.locator('.ctrl-btn').nth(1).click()
        capture('paused')
    else:
        nav.first.hover()
        page.wait_for_timeout(300)
        check_solids(page)
        page.mouse.down()
        page.wait_for_timeout(300)
        check_solids(page)
        page.mouse.move(2, 2)
        page.mouse.up()
        for index, name in enumerate(['video', 'audio']):
            nav.nth(index).click()
            page.locator('.settings-window').wait_for()
            capture(name)
            page.locator('.back-button').click()
        nav.nth(2).click()
        page.locator('.history-item').first.wait_for()
        capture('statistics')
        page.locator('.stats-overlay').click(position={'x': 5, 'y': 5})
        page.locator('.preset-icon-btn').first.click()
        page.locator('.preset-dialog').wait_for()
        capture('dialog')
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('seeds', type=int, nargs='*')
    parser.add_argument('--range', type=int, nargs=2, metavar=('FIRST', 'LAST'))
    parser.add_argument('--mono', action='store_true')
    tones = parser.add_mutually_exclusive_group()
    for tone in ('dark', 'light'):
        tones.add_argument('--' + tone, dest='tone', action='store_const', const=tone,
                           help=f'Only export {tone} themes with --range')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.tone and not args.range:
        parser.error('--dark and --light require --range')
    if bool(args.seeds) == bool(args.range):
        parser.error('Specify individual seeds or --range FIRST LAST')
    if args.range and not 0 <= args.range[0] <= args.range[1] <= 4294967295:
        parser.error('Expected 0 <= FIRST <= LAST <= 4294967295')
    if not (BUILD / 'index.html').is_file():
        parser.error('Run npm run build first')
    if not args.output:
        args.output = BUILD / 'theme-preview' if args.seeds else ROOT / ('theme-images-mono' if args.mono else 'theme-images')
        if args.tone:
            args.output /= args.tone
    args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        chromium = pw.chromium.launch()
        if args.range:
            export_range(chromium, *args.range, args.output, args.mono, args.tone)
            print(args.output)
        for code in args.seeds:
            for filled in [False, True]:
                preview(chromium, code, args.output, filled, args.mono)
        chromium.close()
