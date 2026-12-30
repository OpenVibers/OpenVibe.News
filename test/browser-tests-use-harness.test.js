'use strict';
// Browser guard: no test loads a browser driver of its own (Playwright, Puppeteer). Such a test skips wherever the
// driver is not installed, CI included, so it looks green there and checks nothing; citation-targets-chrome did that
// until it moved to test/helpers/chrome.js (openvibe-shared/browser-harness), where OV_REQUIRE_BROWSER=1 makes a
// missing Chrome an error. Source only: nothing found here is executed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Keep the spelling split so this guard does not report its own examples.
const DRIVERS = ['play' + 'wright', 'play' + 'wright-core', '@play' + 'wright/test', 'puppe' + 'teer', 'puppe' + 'teer-core'];
const ENV = 'PLAY' + 'WRIGHT_MODULE';
const NAME = DRIVERS.map((d) => d.replace(/[/@-]/g, '\\$&')).join('|');
// A driver's name as a whole string literal (required, imported, or listed to be required in a loop), or the variable
// that pointed the old tests at one.
const LOAD = new RegExp(`['"\`](?:${NAME})['"\`]|\\b${ENV}\\b`, 'g');

/** The line numbers of a source that load a browser driver; comments do not count. */
function driverLoads(source) {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1');
    const lines = new Set();
    for (const m of code.matchAll(LOAD)) lines.add(code.slice(0, m.index).split('\n').length);
    return [...lines].sort((a, b) => a - b);
}

const [pw, core] = DRIVERS;
const caught = [
    `const { chromium } = require('${core}');`,
    `import { chromium } from "${pw}";`,
    `const lib = await import(\`${DRIVERS[3]}\`);`,
    `for (const m of ['${pw}', '${core}']) { try { lib = require(m); break; } catch { /* the next one */ } }`,
    `const lib = require(process.env.${ENV});`,
];
const notCaught = [
    `// const { chromium } = require('${core}');`,
    `/**\n * it loaded '${pw}' by itself and skipped in CI\n */`,
    `/* require('${core}') */ const c = require('./helpers/chrome');`,
    `fetch('https://example.org/x'); // require('${core}')`,
    `c.say('citation-targets-chrome: no ${pw} here');`,
];
for (const line of caught) assert.deepEqual(driverLoads(line), [1], 'caught: ' + line);
for (const line of notCaught) assert.deepEqual(driverLoads(line), [], 'not a load: ' + line);
assert.deepEqual(driverLoads(`/*\n * '${pw}'\n */\nconst x = 1;\nconst lib = require(\n    '${core}',\n);`), [6], 'the load after a comment block is found on its own line');

const root = __dirname;
const found = [];
let scanned = 0;
function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!entry.isFile() || !/\.(?:c|m)?js$/.test(entry.name)) continue;
        scanned++;
        for (const line of driverLoads(fs.readFileSync(full, 'utf8'))) found.push(`test/${path.relative(root, full).split(path.sep).join('/')}:${line}`);
    }
}
walk(root);
assert.ok(scanned > 10, `the guard read the test folder (${scanned} scripts)`);
assert.deepEqual(found, [], 'a test loads a browser driver of its own; use test/helpers/chrome.js (openvibe-shared/browser-harness):\n' + found.join('\n'));
console.log(`browser-tests-use-harness: ${scanned} scripts, none loads a browser driver of its own`);
