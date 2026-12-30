'use strict';
/**
 * Follow a topic (OpenVibe.Network #1555): a topic's page carries a Follow link beside its title, to
 * <Network>/my?topic=<slug>#notifications, where Network asks with its Follow button (or offers the sign-in first).
 * The link is the same for every reader, an anonymous one included, and only a slug Network takes gets one.
 * In a real headless Chrome: at 390 px with touch and at 1280 px with a keyboard, Paper and Vibe, the link sits beside
 * the title, is at least 44×44 px, says what it does in its tooltip, and the page does not scroll sideways; a tap and
 * Enter both reach it. Taps and keys are real input events (test/helpers/chrome.js).
 *
 * OV_SHOTS=<dir> also writes the 390 and 1280 px shots.
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('openvibe-shared/browser-harness');
const c = require('./helpers/chrome');
c.needChrome('topic-follow-chrome');
const { boot } = require('./helpers/boot');

const shoot = async (p, file) => fs.writeFileSync(file, Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

// The Follow link, the title beside it and the page's width.
function measure() {
    const a = document.querySelector('.topic-head .topic-follow');
    const t = document.querySelector('.topic-head h1');
    if (!a || !t) return null;
    const r = a.getBoundingClientRect(), tr = t.getBoundingClientRect(), s = getComputedStyle(a);
    return {
        href: a.getAttribute('href'), title: a.getAttribute('title') || '', text: a.textContent.trim(),
        glyph: !!a.querySelector('svg[aria-hidden="true"]'),
        w: r.width, h: r.height, left: r.left, right: r.right, cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2),
        inside: r.left >= 0 && r.right <= document.documentElement.clientWidth,
        // Beside the title: on its row (their middles within the title's height) and after it.
        beside: r.left >= tr.right && Math.abs((r.top + r.bottom) / 2 - (tr.top + tr.bottom) / 2) <= tr.height / 2,
        scroll: document.documentElement.scrollWidth - window.innerWidth,
        ink: s.color, paper: s.backgroundColor, page: getComputedStyle(document.body).backgroundColor,
    };
}

// Every click is noted with the link it reached and goes nowhere, so the page holds still.
function noteClicks() {
    window.__clicks = [];
    document.addEventListener('click', (e) => {
        const a = e.target.closest && e.target.closest('a');
        window.__clicks.push(a && a.classList.contains('topic-follow') ? a.href : `elsewhere: ${e.target.tagName}`);
        e.preventDefault();
    }, true);
}

(async () => {
    const t = await boot();
    let browser;
    try {
        const page = await t.get('/topics/space');
        assert.strictEqual(page.status, 200);
        const want = /<a class="topic-follow" href="(http[^"]+)"/.exec(page.text);
        assert.ok(want, 'an anonymous reader gets the Follow link on a topic page');
        const href = new URL(want[1].replace(/&amp;/g, '&'));
        assert.strictEqual(`${href.pathname}${href.search}${href.hash}`, '/my?topic=space#notifications', 'it opens the topic on Network\'s notifications');
        assert.strictEqual(href.origin, new URL(t.network.url).origin, 'on OpenVibe.Network (OV_NETWORK_URL)');
        assert.match(page.headers.get('cache-control') || '', /public/, 'the anonymous page stays one cached page for all');

        // A slug Network refuses (it takes a-z, 0-9 and dashes): the page serves, without a link that could only fail.
        const odd = await t.ctx.topics.create({ slug: '日本 news', name: 'Japan news' });
        const oddPage = await t.get(`/topics/${encodeURIComponent(odd.topic.slug)}`);
        assert.strictEqual(oddPage.status, 200, oddPage.text);
        assert.ok(!oddPage.text.includes('topic-follow'), 'no Follow link for a slug Network does not take');

        browser = await c.start();
        const shots = process.env.OV_SHOTS;
        for (const theme of ['paper', 'vibe']) {
            for (const width of [390, 1280]) {
                const where = `${theme} ${width}`;
                const ctx = await browser.newContext();
                const p = await h.openPage(browser, ctx, { width, height: width === 390 ? 844 : 800 });
                if (width === 390) await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
                else await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });
                await p.goto(`${t.base}/topics/space?ov-try=${theme}`, { quietMs: 150 });
                assert.strictEqual(p.state.doc && p.state.doc.status, 200, where);
                await c.until(p, "document.readyState === 'complete'", { why: `${where}: the topic page loaded` });
                const m = await p.evaluate(`(${measure})()`);
                assert.ok(m, `${where}: the Follow link is beside the title`);
                assert.strictEqual(m.text, 'Follow', `${where}: it says Follow`);
                assert.ok(m.glyph, `${where}: with the shared glyph, hidden from screen readers`);
                assert.match(m.title, /notice on OpenVibe\.Network when something new on Space is published/, `${where}: the tooltip says what it does`);
                assert.ok(m.w >= 44 && m.h >= 44, `${where}: the link is ${m.w.toFixed(1)}×${m.h.toFixed(1)} px, under 44×44`);
                assert.ok(m.inside, `${where}: the link is on the screen (${m.left}..${m.right})`);
                assert.ok(m.beside, `${where}: the link sits on the title's row, after it`);
                assert.ok(m.scroll <= 0, `${where}: no sideways scroll (${m.scroll}px)`);
                assert.notStrictEqual(m.ink, m.paper, `${where}: the link's words show on its own colour`);
                if (shots) { fs.mkdirSync(shots, { recursive: true }); await shoot(p, path.join(shots, `topic-follow-${width}-${theme}.png`)); }
                await p.evaluate(`(${noteClicks})()`);
                if (width === 390) {
                    assert.ok(await p.evaluate("matchMedia('(pointer: coarse)').matches"), `${where}: a coarse pointer`);
                    await c.tap(p, m.cx, m.cy);
                } else {
                    let reached = false;
                    for (let k = 0; k < 60 && !reached; k++) {
                        await c.press(p, 'Tab');
                        reached = await p.evaluate("document.activeElement === document.querySelector('.topic-follow')");
                    }
                    assert.ok(reached, `${where}: Tab reaches the Follow link`);
                    const ring = await p.evaluate("(() => { const a = document.activeElement, s = getComputedStyle(a); return a.matches(':focus-visible') && ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none'); })()");
                    assert.ok(ring, `${where}: the focused link shows a ring`);
                    await c.press(p, 'Enter');
                }
                await c.until(p, 'window.__clicks.length >= 1', { timeout: 5000, why: `${where}: the Follow link is reached` });
                assert.deepStrictEqual(await p.evaluate('window.__clicks'), [href.href], `${where}: it goes to the topic on Network`);
                await p.close();
                await ctx.dispose();
            }
        }
        c.say('topic-follow-chrome: a topic page has a 44 px Follow link to Network beside its title, at 390 and 1280, in Paper and Vibe');
    } finally {
        if (browser) await browser.close().catch(() => {});
        await t.close();
    }
})().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
});
