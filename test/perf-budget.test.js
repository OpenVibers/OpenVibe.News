'use strict';
// Size budgets for openvibe.news's home page (roadmap WS-T task 1, openvibe-shared/perf-budget): the
// server as it runs (a fresh database), measured without a browser. Budgets sit a little above the
// measurement below; raising one is a decision to state in the commit.
//   node test/perf-budget.test.js
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { measure, check, format } = require('openvibe-shared/perf-budget');

const BUDGETS = {
    htmlRawKB: 58.5, // 58.5 openvibe-shared v4.534.0 (2026-12-26: measured 58.1, raised by pin-bump from 58); 58 openvibe-shared v4.531.0 (2026-12-26: measured 57.9, raised by pin-bump from 57); 57 openvibe-shared v4.518.0 (2026-12-25: measured 56.6, raised by pin-bump from 56.5); 56.5 openvibe-shared v4.492.0 (2026-12-23: measured 56.3, raised by pin-bump from 55); 55 openvibe-shared v4.479.0 (2026-12-21: measured 55, raised by pin-bump from 52.5); 52.5 Task 167 (2026-12-17: measured 52.1 with the home opening sentence and footer developer/llms.txt link; raised from 51.5); 51.5 openvibe-shared v4.422.0 (2026-12-13: measured 51.1, raised by pin-bump from 48); 48 openvibe-shared v4.405.0 (2026-12-11: measured 48, raised by pin-bump from 47); 47 openvibe-shared v4.345.0 (2026-11-28: measured 46.6, raised by pin-bump from 46.5); 46.5 openvibe-shared v4.285.0 (2026-11-16: measured 46.3, raised by pin-bump from 46); 46 openvibe-shared v4.249.0 (2026-11-14: measured 45.7, raised by pin-bump from 45.5); 45.5 openvibe-shared v4.248.0 (2026-11-14: measured 45.1, raised by pin-bump from 45); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 43.2 with openvibe-shared 4.93.2: content labels, glyph fallback, footer counts (2026-11-01); 42.5 with openvibe-shared 4.66.0: the mark with depth and motion, ov-fx loaded on request (2026-10-31); 41.5 with the phone pick blocks (2026-10-30); 36.2 Shared 4.15.1 footer; 33.2 on 2026-10-22: the front page's topics (12 cards), steps, questions (and their FAQPage and topics ItemList JSON-LD) and links; 24.4 with the home showcase (17.4 before it; fresh database)
    htmlBrotliKB: 12, // 12 openvibe-shared v4.531.0 (2026-12-26: measured 11.7, raised by pin-bump from 11.5); 11.5 openvibe-shared v4.479.0 (2026-12-21: measured 11.3, raised by pin-bump from 11); 11 openvibe-shared v4.422.0 (2026-12-13: measured 10.7, raised by pin-bump from 10.5); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 9.5 with the phone pick blocks (2026-10-30); 8.0 (2026-10-22 the richer front page); 6.3 (4.5 before the showcase)
    jsFiles: 7, // 7 openvibe-shared v4.583.0 (2026-12-30: measured 7, raised by pin-bump from 6); 6 openvibe-shared v4.576.0 (2026-12-29: measured 6, raised by pin-bump from 5: shell.firstPaint() adds theme-first.js in <head>, docs/first-paint.md); 5 (theme-loader, web-runtime, navbar, footer, boost: openvibe-shared/shell adds web-runtime, 2026-10-04)
    jsRawKB: 394.5, // 394.5: measured 394.1 with openvibe-shared 4.197.0 (2026-11-10: the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 376.4: measured 376.3 KB raw with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 375.1: measured 367.1 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsBrotliKB: 94, // 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 89.8: measured 89.7 KB brotli with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 89.5: measured 87.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssFiles: 5, // 5 openvibe-shared v4.576.0 (2026-12-29: measured 5, raised by pin-bump from 3: shell.firstPaint() links theme-season.css and theme-loader.css in <head>, the latter loaded by theme-loader.js before); 3 openvibe-shared v4.547.0 (2026-12-27: measured 3, raised by pin-bump from 2); 2 (news.css + showcase.css, home page 1 only)
    cssRawKB: 109.5, // 109.5 openvibe-shared v4.614.0 (2027-01-02: measured 109.1, raised by pin-bump from 109); 109 openvibe-shared v4.600.0 (2027-01-01: measured 108.7, raised by pin-bump from 108); 108 openvibe-shared v4.576.0 (2026-12-29: measured 107.7 with theme-season.css 0.9 and theme-loader.css 10.6, raised by pin-bump from 98.5); 98.5 openvibe-shared v4.559.0 (2026-12-28: measured 98.3, raised by pin-bump from 97); 97 openvibe-shared v4.554.0 (2026-12-27: measured 96.7, raised by pin-bump from 96.5); 96.5 openvibe-shared v4.549.0 (2026-12-27: measured 96.2, raised by pin-bump from 95.5); 95.5 openvibe-shared v4.547.0 (2026-12-27: measured 95.5, raised by pin-bump from 69); 69 openvibe-shared v4.518.0 (2026-12-25: measured 68.7, raised by pin-bump from 68.5); 68.5 openvibe-shared v4.515.0 (2026-12-24: measured 68.4, raised by pin-bump from 67.6); 67.6 plan card 52 review (2026-12-22: measured 67.6 with citation rows that wrap on touch, raised from 67.5); 67.5 plan card 52 (2026-12-21: measured 67.5 with 44 px citation tap areas on touch, raised from 67); 67 Task 126 (2026-12-16: measured 66.6 with the mobile AI-brief stack, raised from 66.5); 66.5, // 66.5 2026-12-16: measured 66.3 with 44 px topic links and the menu search ring (Task 67 #19, #2098); 66 openvibe-shared v4.345.0 (2026-11-28: measured 65.7, raised by pin-bump from 65.5); 65.5 rule-201 page top (News #327, 2026-11-18: measured 65.2, raised from 65); 65 openvibe-shared v4.291.0 (2026-11-17: measured 64.6, raised by pin-bump from 57.5); 57.5 openvibe-shared v4.284.0 (2026-11-16: measured 57.3, raised by pin-bump from 57); 57 openvibe-shared v4.256.0 (2026-11-14: measured 56.9, raised by pin-bump from 56); 56: 55.5 + 0.5 for the breadcrumb chevron drawn as a mask (design rule 169, 2026-11-14); 55.5 openvibe-shared v4.248.0 (2026-11-14: measured 55.2, raised by pin-bump from 53); 53 openvibe-shared v4.229.0 (2026-11-12: measured 52.7, raised by pin-bump from 44); 43.4 with the phone pick rules and the shipped fold (2026-10-30); 40.3 with openvibe-shared 4.48.0 (the site switcher on the mark, the menu's Start tab and quick tools; Kit's touch hit areas and the phone navbar fix, 4.44-4.47.3); 38.5 touch targets on phones (2026-10-29); 33.6 openvibe-shared 4.26.1 (hero visual); 28.1 with Shared 4.13.0 (2026-10-26); 22.2 on 2026-10-22 (the front page's numbers, brief cards, topics, outlets, questions and links); 18.2 with the front page aligned to the showcase (2026-10-15); 15.5 (5.2 before showcase.css)
    cssBrotliKB: 21, // 21 openvibe-shared v4.614.0 (2027-01-02: measured 20.6, raised by pin-bump from 20.5); 20.5 openvibe-shared v4.576.0 (2026-12-29: measured 20.1 with theme-season.css and theme-loader.css, raised by pin-bump from 18); 18 openvibe-shared v4.549.0 (2026-12-27: measured 17.6, raised by pin-bump from 17.5); 17.5 openvibe-shared v4.547.0 (2026-12-27: measured 17.4, raised by pin-bump from 12.5); 12.5 openvibe-shared v4.515.0 (2026-12-24: measured 12.4, raised by pin-bump from 12.3); 12.3 plan card 52 (2026-12-21: measured 12.3, raised from 12.2); 12.2 Task 126 (2026-12-16: measured 12.1); 12, // 12 openvibe-shared v4.291.0 (2026-11-17: measured 11.7, raised by pin-bump from 10.5); 10.5: measured 10.2 with the chevron mask and 4.248.0 (2026-11-14); 10 openvibe-shared v4.229.0 (2026-11-12: measured 9.6, raised by pin-bump from 9.5); 9.2 with the phone pick rules and the shipped fold (2026-10-30); 8.2 touch targets on phones (2026-10-29); 6.2 with Shared 4.13.0 (2026-10-26); 5.2 (2026-10-22); 3.9 (1.4 before showcase.css)
    externalFiles: 1,   // 0
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
    // A database of its own (not the shared dev PGlite in data/pglite, and not whatever the caller's
    // DATABASE_URL names), so the measurement is the server on a fresh database and the run leaves nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-budget-'));
    const pgliteDir = path.join(dir, 'pglite');
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            DATABASE_URL: '', DATABASE_DIRECT_URL: '', VALKEY_URL: '', NEWS_PGLITE_DIR: pgliteDir,
            NEWS_WORKER: 'off', OV_OAUTH_CLIENT_SECRET: 'test-secret', NEWS_FORM_SECRET: 'test-form-secret',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const base = `http://127.0.0.1:${port}`;
    try {
        let up = false;
        for (let i = 0; i < 150 && !up; i++) {
            up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
            if (!up) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(up, `the server did not start:\n${stderr}`);
        assert.ok(fs.existsSync(pgliteDir), 'the server did not use the isolated database (NEWS_PGLITE_DIR)');
        const m = await measure({ base });
        const over = check(m, BUDGETS);
        assert.deepStrictEqual(over, [], format(m, over));
        console.log(format(m));
        console.log('perf budget: all checks passed');
    } finally {
        child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
