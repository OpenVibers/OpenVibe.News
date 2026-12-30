'use strict';
/**
 * Numbered citation links ([1], [2] after a paragraph) on a story and an AI brief, in a real Chrome (plan card 52,
 * UX-03; the Dec 17 recheck #1078 measured 28×28 px on a brief at 390 px, and a story's were the digit's size). On
 * a touch phone each is 44×44 px and a tap at the middle of each edge lands on that link (not a neighbour), the
 * paragraph's lines don't spread, and the page doesn't scroll sideways. A paragraph and a perspective citing ten
 * sources (440 px of tap areas against 358 px of text at 390 px) wrap their numbers onto a second row instead, and the
 * timeline's citations get the same tap areas. At 1280 px with a mouse, Tab reaches a citation with a visible ring and
 * Enter brings its report row into view. Paper and Vibe. Taps and keys are real input events (test/helpers/chrome.js).
 * OV_SHOTS=<dir> also writes the 390 and 1280 px shots.
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const h = require('openvibe-shared/browser-harness');
const c = require('./helpers/chrome');
c.needChrome('citation-targets-chrome');
const { boot, launchReports } = require('./helpers/boot');

const run = (output) => ({ status: 201, run: { id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7E1', status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });

// Every citation link on the page: its box and the paragraph around it.
function measure() {
    const links = [...document.querySelectorAll('.cites a')];
    return {
        scroll: document.documentElement.scrollWidth - window.innerWidth,
        links: links.map((a) => {
            const r = a.getBoundingClientRect();
            // Inside the viewport across: the page clips sideways overflow, so a number past the edge has no scroll to reach it.
            const inside = r.left >= 0 && r.right <= document.documentElement.clientWidth;
            return { text: a.textContent, w: r.width, h: r.height, inside, box: [r.left, r.right].map(Math.round) };
        }),
        // Groups whose numbers wrap onto more than one row of tap areas (a long citation list on a phone).
        wrapped: [...document.querySelectorAll('.cites')].filter((s) => s.getBoundingClientRect().height > 45).map((s) => ({ in: s.parentElement.tagName.toLowerCase(), n: s.querySelectorAll('a').length })),
        // A cited paragraph's height in lines: a whole number unless a tall tap area spread a line. A group that wraps
        // onto a second row of 44 px tap areas needs that row's height, so only single-row groups are held to it.
        lines: [...document.querySelectorAll('.cites')].filter((s) => s.getBoundingClientRect().height <= 45).map((s) => { const p = s.parentElement, cs = getComputedStyle(p); return (p.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight); }),
    };
}

// Citation i in the middle of the screen: where to tap it (the middle of each edge, 1 px in, and the centre). A touch
// event carries whole pixels, and a wrapped group's rows meet on a half pixel (448.5): 1 px in from there is 447.5, which
// the event rounds onto the edge the row below shares. So each point is 1 px in from the box's whole-pixel edges.
function aim(i) {
    const a = document.querySelectorAll('.cites a')[i];
    a.scrollIntoView({ block: 'center' });
    const r = a.getBoundingClientRect();
    const top = Math.ceil(r.top) + 1, bottom = Math.floor(r.bottom) - 1, left = Math.ceil(r.left) + 1, right = Math.floor(r.right) - 1;
    const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    return { pts: [[cx, top], [cx, bottom], [left, cy], [right, cy], [cx, cy]], box: [r.left, r.top, r.right, r.bottom].map(Math.round) };
}

// Every click (a tap makes one) is noted with the citation it reached, if any, and goes nowhere, so the page holds still.
function noteTaps() {
    window.__taps = [];
    document.addEventListener('click', (e) => {
        const el = e.target, a = el.closest && el.closest('a');
        window.__taps.push({ i: [...document.querySelectorAll('.cites a')].indexOf(a), what: `${el.tagName.toLowerCase()}.${el.className || ''} ${(el.textContent || '').slice(0, 20)}` });
        e.preventDefault();
    }, true);
}

const shoot = async (p, file) => fs.writeFileSync(file, Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

(async () => {
    const t = await boot({ ai: true });
    let browser;
    try {
        const launch = launchReports(t.sources);
        // Seven more outlets, so a paragraph and a perspective can cite ten sources (review of #526: a nine-number
        // group was one 396 px box in 358 px of text and its last numbers ran off the screen).
        const more = [];
        // Unrelated headlines: each stays a one-report cluster, so the brief sweep below still makes exactly one brief.
        const titles = ['Harbour ferry timetable changes for winter', 'Regional orchestra names a new conductor', 'City library extends its weekend hours', 'Farmers report an early apple harvest', 'Marathon route closes riverside roads', 'Museum reopens its restored glass gallery', 'Rail operator orders quieter freight wagons'];
        titles.forEach((title, k) => {
            const i = k + 4;
            t.sources.addSource(`outlet-${i}`, { name: `Outlet ${i}` });
            more.push(t.sources.addItem({ source_key: `outlet-${i}`, title, url: `https://outlet-${i}.example/story-${i}`, summary: null, authors: [], published_at: `2026-09-2${k % 3}T0${k}:15:00Z` }));
        });
        await t.pull();
        const clusterId = (await t.db().prepare("SELECT cluster_id, count(*) AS n FROM news_source_items WHERE status = 'active' GROUP BY cluster_id ORDER BY n DESC").get()).cluster_id;
        const made = await t.api('/stories', { json: { cluster: clusterId, headline: 'Europa Clipper leaves for Jupiter' } });
        assert.strictEqual(made.status, 201, made.text);
        const storyId = made.json().story.id;
        const items = [launch.a, launch.b, launch.c, ...more];
        for (const it of items) {
            const r = await t.api(`/stories/${storyId}/sources`, { json: { item: it.id } });
            assert.ok(r.status === 200 || r.status === 201, r.text);
        }
        const per = await t.api(`/stories/${storyId}/perspectives`, { json: { label: 'Launch-day coverage', description: 'Every report from the launch.' } });
        assert.strictEqual(per.status, 201, per.text);
        for (const it of items) {
            const r = await t.api(`/stories/${storyId}/sources/${it.id}/perspective`, { method: 'PUT', json: { perspective: per.json().perspective.id } });
            assert.strictEqual(r.status, 200, r.text);
        }
        const tl = await t.api(`/stories/${storyId}/timeline`, { json: { occurred_on: '2026-09-22', text: 'Europa Clipper lifts off from Kennedy Space Center.', source: 1 } });
        assert.strictEqual(tl.status, 201, tl.text);
        const all = items.map((_, i) => i + 1).join(', ');
        const body = ['NASA launched Europa Clipper toward the icy moon Europa on a Falcon Heavy rocket from Florida. [1, 2]', 'The probe reaches Jupiter in 2030 and will fly past Europa dozens of times. [2]', 'Scientists want to know whether the ocean under the ice could support life. [1, 2, 3]', `Outlets around the world carried the launch live. [${all}]`].join('\n\n');
        const rev = await t.api(`/stories/${storyId}/revisions`, { json: { body, expected_revision: 0 } });
        assert.strictEqual(rev.status, 201, rev.text);
        const pub = await t.api(`/stories/${storyId}/publish`, { json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        t.ai.setNext(run({ headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2030.', citations: [0, 1] }], timeline: [], citations: [0, 1], gaps: [] }));
        assert.strictEqual(await t.ctx.briefs.sweep(), 1);
        const pages = { story: `/stories/${pub.json().story.slug}`, brief: `/briefs/${clusterId}` };

        browser = await c.start();
        const shots = process.env.OV_SHOTS;
        for (const theme of ['paper', 'vibe']) {
            for (const [name, url] of Object.entries(pages)) {
                const phone = await browser.newContext();
                const p = await h.openPage(browser, phone, { width: 390, height: 844 });
                await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
                await p.goto(`${t.base}${url}?ov-try=${theme}`, { quietMs: 150 });
                assert.strictEqual(p.state.doc && p.state.doc.status, 200);
                await c.until(p, "document.readyState === 'complete'", { why: `${name} loaded` });
                assert.ok(await p.evaluate("matchMedia('(pointer: coarse)').matches"), 'the phone page has a coarse pointer');
                const m = await p.evaluate(`(${measure})()`);
                const where = `${name} ${theme} 390 touch`;
                assert.ok(m.links.length >= 2, `${where}: citations drawn (${m.links.length})`);
                assert.ok(m.scroll <= 0, `${where}: no sideways scroll (${m.scroll}px)`);
                await p.evaluate(`(${noteTaps})()`);
                let taps = 0;
                for (const [i, l] of m.links.entries()) {
                    assert.ok(l.inside, `${where}: citation ${l.text} sits outside the 390 px screen (${l.box})`);
                    assert.ok(l.w >= 44 && l.h >= 44, `${where}: citation ${l.text} is ${l.w.toFixed(1)}×${l.h.toFixed(1)} px, under 44×44`);
                    const { pts, box } = await p.evaluate(`(${aim})(${i})`);
                    for (const [x, y] of pts) await c.tap(p, x, y);
                    await c.until(p, `window.__taps.length >= ${taps + pts.length}`, { timeout: 5000, why: `${where}: each tap on citation ${l.text} makes a click` });
                    const hits = await p.evaluate(`window.__taps.slice(${taps})`);
                    taps += pts.length;
                    assert.strictEqual(hits.length, pts.length, `${where}: citation ${l.text}: one click for each tap`);
                    const miss = pts.map(([x, y], k) => (hits[k].i === i ? null : `${x},${y} → ${hits[k].what}`)).filter(Boolean);
                    assert.deepStrictEqual(miss, [], `${where}: citation ${l.text}: a tap at its edge lands on something else (${box})`);
                }
                if (name === 'story') {
                    // Ten numbers in the paragraph and in the perspective wrap onto a second row; the timeline's one fits.
                    assert.deepStrictEqual(m.wrapped, [{ in: 'p', n: 10 }, { in: 'li', n: 10 }], `${where}: the ten-number groups wrap (${JSON.stringify(m.wrapped)})`);
                    assert.strictEqual(await p.evaluate("document.querySelectorAll('.timeline .cites a').length"), 1, `${where}: the timeline entry is cited`);
                }
                if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.evaluate("document.querySelector('.cites').scrollIntoView({ block: 'nearest' })"); await shoot(p, path.join(shots, `${name}-390-${theme}.png`)); }
                m.lines.forEach((n) => assert.ok(Math.abs(n - Math.round(n)) < 0.05, `${where}: a cited paragraph is ${n.toFixed(2)} lines tall: the tap areas spread its lines`));
                await p.close();
                await phone.dispose();

                const desk = await browser.newContext();
                const d = await h.openPage(browser, desk, { width: 1280, height: 800 });
                await d.send('Emulation.setFocusEmulationEnabled', { enabled: true });
                await d.goto(`${t.base}${url}?ov-try=${theme}`, { quietMs: 150 });
                assert.strictEqual(d.state.doc && d.state.doc.status, 200);
                await c.until(d, "document.readyState === 'complete'", { why: `${name} loaded` });
                const target = (await d.evaluate("document.querySelector('.cites a').getAttribute('href')")).slice(1);
                // Tab from the top of the page until the first citation has the focus.
                let reached = false;
                for (let k = 0; k < 300 && !reached; k++) {
                    await c.press(d, 'Tab');
                    reached = await d.evaluate("document.activeElement === document.querySelector('.cites a')");
                }
                assert.ok(reached, `${name} ${theme} 1280: Tab reaches the first citation`);
                const ring = await d.evaluate("(() => { const a = document.activeElement, s = getComputedStyle(a); return a.matches(':focus-visible') && ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none'); })()");
                assert.ok(ring, `${name} ${theme} 1280: a focused citation shows a ring`);
                if (shots) await shoot(d, path.join(shots, `${name}-1280-${theme}.png`));
                await c.press(d, 'Enter');
                await c.until(d, `location.hash === ${JSON.stringify(`#${target}`)}`, { why: `${name} ${theme} 1280: Enter follows the citation` });
                const row = await d.evaluate(`(() => { const r = document.getElementById(${JSON.stringify(target)}).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; })()`);
                assert.ok(row.top >= 0 && row.bottom <= row.h, `${name} ${theme} 1280: Enter shows report row #${target} (${row.top}..${row.bottom})`);
                await d.close();
                await desk.dispose();
            }
        }
        c.say('citation-targets-chrome: story and brief citations are 44 px tap areas on a phone and keyboard links at 1280, in Paper and Vibe');
    } finally {
        if (browser) await browser.close().catch(() => {});
        await t.close();
    }
})().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
});
