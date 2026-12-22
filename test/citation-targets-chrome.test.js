'use strict';
/**
 * Numbered citation links ([1], [2] after a paragraph) on a story and an AI brief, in a real Chrome (plan card 52,
 * UX-03; the Dec 17 recheck #1078 measured 28×28 px on a brief at 390 px, and a story's were the digit's size). On
 * a touch phone each is 44×44 px and a tap at the middle of each edge lands on that link (not a neighbour), the
 * paragraph's lines don't spread, and the page doesn't scroll sideways. A paragraph and a perspective citing ten
 * sources (440 px of tap areas against 358 px of text at 390 px) wrap their numbers onto a second row instead, and the
 * timeline's citations get the same tap areas. At 1280 px with a mouse, Tab reaches a citation with a visible ring and
 * Enter brings its report row into view. Paper and Vibe. Skipped without Chrome.
 * OV_SHOTS=<dir> also writes the 390 and 1280 px shots.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, launchReports } = require('./helpers/boot');

let playwright = null;
for (const m of ['playwright', 'playwright-core', process.env.PLAYWRIGHT_MODULE].filter(Boolean)) {
    try { playwright = require(m); break; } catch { /* the next one */ }
}
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
if (process.env.OV_SKIP_BROWSER === '1' || !playwright || !fs.existsSync(CHROME)) {
    console.log('citation-targets-chrome: skipped (no Chrome; set CHROME_BIN and PLAYWRIGHT_MODULE)');
    process.exit(0);
}
const run = (output) => ({ status: 201, run: { id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7E1', status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });

// Every citation link on the page: its box, whether its edges hit it, and the paragraph around it.
function measure() {
    const links = [...document.querySelectorAll('.cites a')];
    return {
        scroll: document.documentElement.scrollWidth - window.innerWidth,
        links: links.map((a) => {
            a.scrollIntoView({ block: 'center' });
            const r = a.getBoundingClientRect();
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2; // the middle of each edge, 1 px in, and the centre
            const pts = [[cx, r.top + 1], [cx, r.bottom - 1], [r.left + 1, cy], [r.right - 1, cy], [cx, cy]];
            const miss = pts.map(([x, y]) => [x, y, document.elementFromPoint(x, y)]).filter(([, , e]) => !e || !(e === a || a.contains(e)))
                .map(([x, y, e]) => `${Math.round(x)},${Math.round(y)} → ${e ? `${e.tagName.toLowerCase()}.${e.className || ''} ${(e.textContent || '').slice(0, 20)}` : 'nothing'}`);
            // Inside the viewport across: the page clips sideways overflow, so a number past the edge has no scroll to reach it.
            const inside = r.left >= 0 && r.right <= document.documentElement.clientWidth;
            return { text: a.textContent, w: r.width, h: r.height, miss, inside, box: [r.left, r.top, r.right, r.bottom].map(Math.round) };
        }),
        // Groups whose numbers wrap onto more than one row of tap areas (a long citation list on a phone).
        wrapped: [...document.querySelectorAll('.cites')].filter((s) => s.getBoundingClientRect().height > 45).map((s) => ({ in: s.parentElement.tagName.toLowerCase(), n: s.querySelectorAll('a').length })),
        // A cited paragraph's height in lines: a whole number unless a tall tap area spread a line. A group that wraps
        // onto a second row of 44 px tap areas needs that row's height, so only single-row groups are held to it.
        lines: [...document.querySelectorAll('.cites')].filter((s) => s.getBoundingClientRect().height <= 45).map((s) => { const p = s.parentElement, cs = getComputedStyle(p); return (p.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight); }),
    };
}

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

        browser = await playwright.chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const shots = process.env.OV_SHOTS;
        for (const theme of ['paper', 'vibe']) {
            for (const [name, url] of Object.entries(pages)) {
                const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
                const p = await phone.newPage();
                assert.strictEqual((await p.goto(`${t.base}${url}?ov-try=${theme}`, { waitUntil: 'load' })).status(), 200);
                assert.ok(await p.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the phone context has a coarse pointer');
                const m = await p.evaluate(measure);
                const where = `${name} ${theme} 390 touch`;
                assert.ok(m.links.length >= 2, `${where}: citations drawn (${m.links.length})`);
                assert.ok(m.scroll <= 0, `${where}: no sideways scroll (${m.scroll}px)`);
                for (const l of m.links) {
                    assert.ok(l.inside, `${where}: citation ${l.text} sits outside the 390 px screen (${l.box})`);
                    assert.ok(l.w >= 44 && l.h >= 44, `${where}: citation ${l.text} is ${l.w.toFixed(1)}×${l.h.toFixed(1)} px, under 44×44`);
                    assert.deepStrictEqual(l.miss, [], `${where}: citation ${l.text}: a tap at its edge lands on something else (${l.box})`);
                }
                if (name === 'story') {
                    // Ten numbers in the paragraph and in the perspective wrap onto a second row; the timeline's one fits.
                    assert.deepStrictEqual(m.wrapped, [{ in: 'p', n: 10 }, { in: 'li', n: 10 }], `${where}: the ten-number groups wrap (${JSON.stringify(m.wrapped)})`);
                    assert.ok(await p.locator('.timeline .cites a').count() === 1, `${where}: the timeline entry is cited`);
                }
                if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.locator('.cites').first().scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(shots, `${name}-390-${theme}.png`) }); }
                m.lines.forEach((n) => assert.ok(Math.abs(n - Math.round(n)) < 0.05, `${where}: a cited paragraph is ${n.toFixed(2)} lines tall: the tap areas spread its lines`));
                await phone.close();

                const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
                const d = await desk.newPage();
                await d.goto(`${t.base}${url}?ov-try=${theme}`, { waitUntil: 'load' });
                const first = d.locator('.cites a').first();
                const target = (await first.getAttribute('href')).slice(1);
                await first.focus();
                const ring = await first.evaluate((a) => { const s = getComputedStyle(a); return a.matches(':focus-visible') && ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none'); });
                assert.ok(ring, `${name} ${theme} 1280: a focused citation shows a ring`);
                if (shots) await d.screenshot({ path: path.join(shots, `${name}-1280-${theme}.png`) });
                await d.keyboard.press('Enter');
                await d.waitForFunction((id) => location.hash === `#${id}`, target);
                const row = await d.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; }, target);
                assert.ok(row.top >= 0 && row.bottom <= row.h, `${name} ${theme} 1280: Enter shows report row #${target} (${row.top}..${row.bottom})`);
                await desk.close();
            }
        }
        console.log('citation-targets-chrome: story and brief citations are 44 px tap areas on a phone and keyboard links at 1280, in Paper and Vibe');
    } finally {
        if (browser) await browser.close();
        await t.close();
    }
})().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
});
