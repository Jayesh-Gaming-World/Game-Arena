// NODE_PATH points at Playwright, as in tools/shadow-performance.cjs.
// node tools/shadow-mobile.cjs <preview-url> <commit-sha>
const { chromium } = require('playwright');
const fs = require('node:fs'), assert = require('node:assert/strict');
const site = new URL(process.argv[2]);
const local = site.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(site.hostname);
assert(local || (site.protocol === 'https:' && site.hostname.endsWith('.vercel.app')));
const url = site.origin, revision = process.argv[3];
assert.match(revision, /^[a-f0-9]{40}$/);
const games = { basketball: 'basketball', bullseye: 'bullseye', galaxy: 'galaxy-blitz', turbo: 'turbo-rush', bowling: 'strike-zone', cricket: 'cricket-smash', penalty: 'penalty-kings', hyperpuck: 'hyper-puck' };
const out = fs.mkdtempSync(process.env.ARENA_BROWSER_CHANNEL === 'chromium'
    ? './phone-' : local ? '/tmp/local-phone-' : '/tmp/shadow-phone-'), results = [];
console.log('Screenshots and results:', out);
async function run() {
    const browser = await chromium.launch({ channel: process.env.ARENA_BROWSER_CHANNEL || 'chrome', headless: process.env.ARENA_BROWSER_CHANNEL === 'chromium' });
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
        await context.addInitScript(origin => {
            if (location.origin === origin) {
                localStorage.setItem('mini-basketball-name', 'ArenaTester');
                localStorage.setItem('arena-continue-as-guest', '1');
            }
        }, url);
        const auth = await context.newPage();
        await auth.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        if (new URL(auth.url()).origin !== url)
            console.log('Sign in to Vercel in the new Chrome window if prompted.');
        await auth.locator('meta[name="arena-build"]').waitFor({ state: 'attached', timeout: 300000 });
        const response = await context.request.get(url + '/api/version');
        assert(response.ok(), 'Version endpoint returned ' + response.status());
        const build = await response.json();
        assert.equal(build.revision, revision, 'Unexpected build revision');
        for (const [game, slug] of Object.entries(games))
            for (const [orientation, width, height] of [['portrait', 390, 844], ['landscape', 844, 390]]) {
                const p = await context.newPage(), id = game + '-' + orientation, row = { game, orientation, revision, errors: [], pass: false };
                results.push(row);
                p.on('response', response => {
                    const endpoint = new URL(response.url());
                    if (endpoint.origin === url && endpoint.pathname.startsWith('/api/wallet/') &&
                        response.request().method() === 'POST' && !response.ok())
                        row.errors.push(endpoint.pathname + ' returned ' + response.status());
                });
                p.on('pageerror', e => row.errors.push(e.message));
                p.setDefaultTimeout(13000);
                const button = name => p.getByRole('button', { name, exact: typeof name === 'string' });
                const tap = name => button(name).tap();
                const shot = phase => p.screenshot({ path: out + '/' + id + '-' + phase + '.jpg', quality: 83, timeout: 5000 });
                const drag = async (selector, x1, y1, x2, y2) => {
                    const node = p.locator(selector).first();
                    await node.scrollIntoViewIfNeeded();
                    await p.waitForTimeout(220);
                    const b = await node.boundingBox(), c = await context.newCDPSession(p);
                    try {
                        for (let i = 0; i <= 12; i++) {
                            const x = b.x + b.width * (x1 + (x2 - x1) * i / 12), y = b.y + b.height * (y1 + (y2 - y1) * i / 12);
                            assert(x >= 0 && x < width && y >= 0 && y < height, 'Gesture outside viewport');
                            await c.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y, id: 1 }] });
                            await p.waitForTimeout(36);
                        }
                        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    }
                    finally {
                        await c.detach();
                    }
                };
                // Hold the actual profile request for the first tap in each orientation.
                // A second, unrelated visit must still wait for a fully restored guest.
                let release;
                const pending = new Promise(resolve => { release = resolve; });
                try {
                    if (game === 'basketball')
                        await p.route(url + '/api/me', async (route) => {
                            await pending;
                            await route.continue();
                        }, { times: 1 });
                    await p.setViewportSize({ width, height });
                    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
                    assert.equal(await p.locator('meta[name="arena-build"]').getAttribute('content'), encodeURIComponent(build.id));
                    const tile = p.locator('#arena-tile-' + slug);
                    await tile.waitFor();
                    if (game !== 'basketball') {
                        await p.locator('#arena-signin').waitFor();
                        await p.locator('#arena-cookie, #arena-cookie-link').first().waitFor();
                        if (await p.locator('#arena-cookie').isVisible()) {
                            await tap('Decline cookies');
                            await p.locator('#arena-cookie').waitFor({ state: 'hidden' });
                        }
                    }
                    await shot('lobby');
                    await tile.tap();
                    release();
                    await p.locator("#game-screen").waitFor();
                    if (game === 'cricket')
                        await tap(/^start match$/i);
                    await p.waitForFunction(g => performance.getEntriesByName('arena:' + g + ':playable').length > 0, game, { timeout: 90000 });
                    await p.locator('#game-body canvas').first().waitFor();
                    if (['basketball', 'bullseye', 'bowling'].includes(game)) await tap('Start game');
                    await shot('initial');
                    const nav = await p.locator('#arena-nav').boundingBox();
                    assert(nav && nav.height <= 48 && nav.x >= 0 && nav.x + nav.width <= width, 'Mobile header must fit one row');
                    await tap('Game menu');
                    const menu = p.locator('#arena-game-menu');
                    await menu.waitFor();
                    for (const name of ['How to play', 'Leaderboard', 'Challenges', 'Settings', 'Feedback', ...(game === 'cricket' ? ['Match setup'] : [])])
                        assert(await menu.getByRole('button', { name, exact: true }).isVisible(), 'Missing ' + name);
                    for (const control of await menu.getByRole('button').all()) {
                        const b = await control.boundingBox();
                        assert(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height &&
                            b.height >= 44, 'Menu control clipped or too small');
                    }
                    assert(await menu.locator('#arena-player-badge').evaluate(e =>
                        e.scrollWidth <= e.clientWidth && e.firstElementChild.scrollWidth <= e.firstElementChild.clientWidth &&
                        e.firstElementChild.scrollHeight <= e.firstElementChild.clientHeight), 'Test guest name clipped');
                    await shot('menu');
                    if (game === 'basketball') {
                        assert.equal(await p.locator('#hoops-player').count(), 0);
                        const edit = menu.locator('#arena-player-badge');
                        const field = p.locator('#settings-name-input');
                        await edit.tap();
                        await field.fill('Discard');
                        await tap('Cancel');
                        await tap('Game menu');
                        await edit.tap();
                        assert.equal(await field.inputValue(), 'ArenaTester');
                        await field.fill('Arena Fan');
                        await tap('Save name');
                        await field.waitFor({ state: 'hidden' });
                        await button('Lock power').waitFor();
                        await tap('Game menu');
                        await menu.getByRole('button', { name: 'Edit guest name, Arena Fan' }).waitFor();
                    }
                    await tap('Close menu');
                    await menu.waitFor({ state: 'hidden' });
                    await tap('Game menu');
                    await tap('How to play');
                    await menu.waitFor({ state: 'hidden' });
                    const helpTitle = p.getByText(/^How to play .+/i).first();
                    await helpTitle.waitFor();
                    await tap(game === 'hyperpuck' ? /^got it$/i : /^close$/i);
                    // A fading help dialog can still cover the lane after Roll becomes tappable.
                    await helpTitle.waitFor({ state: 'hidden' });
                    await button('Game menu').waitFor();
                    assert.equal(await p.locator('#arena-cookie').count(), 0, 'Cookie prompt covers play');
                    const checkField = async () => {
                        const box = await p.locator('#game-body canvas').first().boundingBox();
                        assert(box && box.width > 100 && box.height > 100, 'Missing game surface');
                        const visible = Math.max(0, Math.min(height, box.y + box.height) - Math.max(0, box.y));
                        const fraction = visible / box.height;
                        row.minVisible = Math.min(row.minVisible ?? 1, fraction);
                        if (orientation === 'landscape')
                            assert(fraction >= 0.94, 'Playfield clipped: ' + Math.round(100 * fraction) + '% visible');
                    };
                    await checkField();
                    switch (game) {
                        case 'basketball': {
                            const checkHoops = async () => {
                                const court = await p.locator('#game-body canvas').first().boundingBox();
                                const controls = await p.locator('#hoops-controls').boundingBox();
                                assert(controls.y >= court.y + court.height * 0.65 &&
                                    controls.y + controls.height <= court.y + court.height + 1,
                                    'Shot controls must stay inside the bottom of the court');
                                assert(Math.abs(controls.x + controls.width / 2 - court.x - court.width / 2) < 2,
                                    'Shot controls must be centered');
                            };
                            await checkHoops();
                            await tap('Maximize');
                            await button('Minimize').waitFor();
                            await checkHoops();
                            assert(await p.locator('#game-max-basketball').evaluate(el => el.scrollHeight <= el.clientHeight + 1),
                                'Maximized court requires scrolling');
                            await tap('Aim left');
                            await tap('Aim right');
                            await tap('Lock power');
                            const accuracy = await p.locator('#hoops-accuracy-marker').boundingBox();
                            const power = await p.locator('#hoops-power-marker').boundingBox();
                            assert(accuracy.x < width / 2 && power.x > width / 2, 'Meters must flank the court');
                            await shot('hoops-accuracy');
                            await tap('Shoot');
                            await button('Lock power').waitFor();
                            await tap('Minimize');
                            await button('Maximize').waitFor();
                            break;
                        }
                        case 'bullseye':
                            await p.locator('#bullseye-stage canvas').first().tap();
                            await p.locator('#bullseye-hud').getByText(/2\s*\/\s*5/).waitFor();
                            break;
                        case 'galaxy':
                            await tap(/^launch$/i);
                            await p.locator('#galaxy-flying').waitFor();
                            await drag('#galaxy-stage canvas', .3, .57, .67, .5);
                            break;
                        case 'turbo':
                            await tap(/^start race$/i);
                            await button('Boost').waitFor();
                            await p.waitForTimeout(3000);
                            await tap('Steer left');
                            await tap('Boost');
                            await drag('#turbo-stage canvas', .5, .45, .63, .45);
                            break;
                        case 'bowling':
                            await tap('Roll ball');
                            await p.locator('#bowling-roll').getByText(/Rolling/).waitFor();
                            break;
                        case 'hyperpuck':
                            await tap('Drop the puck');
                            await p.locator('#hyperpuck-stage[data-hp-playing="true"]').waitFor();
                            await drag('#hyperpuck-stage canvas', .4, .67, .63, .56);
                            break;
                        case 'penalty':
                            await tap(/^start shootout$/i);
                            await p.locator('#penalty-shoot').waitFor();
                            await drag('#penalty-stage canvas', .49, .67, .62, .31);
                            await button('Redraw').waitFor();
                            await p.waitForTimeout(350);
                            await tap('Shoot');
                            await button('Redraw').waitFor({ state: 'hidden' });
                            break;
                        case 'cricket':
                            await drag('#cricket-aim > :first-child', .5, .5, .78, .3);
                            await p.getByText('AIM SET', { exact: true }).waitFor();
                            await tap('Face first ball');
                            await tap('Drive');
                            await button('Next ball').waitFor({ timeout: 30000 });
                            break;
                    }
                    await shot('playing');
                    await checkField();
                    await p.locator('#arena-nav [aria-label="Game Arena"]').tap();
                    // A live game asks whether to pause or quit. A completed game can exit directly.
                    const quit = button('Quit game');
                    await quit.or(tile).first().waitFor();
                    if (await quit.isVisible()) await quit.tap();
                    await tile.waitFor();
                    assert.equal(row.errors.length, 0, row.errors.join('; '));
                    row.pass = true;
                }
                catch (e) {
                    row.error = e.message.slice(0, 900);
                    await shot('failure').catch(() => { });
                }
                finally {
                    release();
                    console.log(id, row.pass ? 'PASS' : row.error);
                    fs.writeFileSync(out + '/results.json', JSON.stringify(results, null, 2));
                    await p.close();
                }
            }
        console.table(results.map(({ game, orientation, pass }) => ({ game, orientation, pass })));
        if (results.some(r => !r.pass))
            process.exitCode = 1;
    }
    finally {
        await browser.close();
    }
}
run().catch(e => {
    const message = e.message.slice(0, 600);
    fs.writeFileSync(out + '/startup-error.txt', message);
    console.error(message);
    process.exitCode = 1;
});
