'use strict';
/**
 * test/helpers/chrome.js start() leaves nothing in the temporary folder when Chrome does not start. It used to make a
 * news-chrome-* folder of its own and remove it only in close(), so a launch that threw (or a test the runner killed)
 * left one behind on every run. Needs no Chrome: the "browser" is a program that exits at once.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, done } = require('./helpers/boot');

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'news-chrome-helper-'));
    const bin = path.join(tmp, 'bin');
    const scratch = path.join(tmp, 'scratch');
    fs.mkdirSync(bin);
    fs.mkdirSync(scratch);
    const fake = path.join(bin, 'chrome');
    fs.writeFileSync(fake, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const saved = { TMPDIR: process.env.TMPDIR, CHROME_BIN: process.env.CHROME_BIN };
    process.env.TMPDIR = scratch; // os.tmpdir() reads it on every call
    process.env.CHROME_BIN = fake;
    try {
        await check('a Chrome that does not start: start() throws and leaves no folder behind', async () => {
            const c = require('./helpers/chrome');
            await assert.rejects(c.start(), /Chrome did not start/);
            assert.deepStrictEqual(fs.readdirSync(scratch), [], 'the temporary folder is as it was');
        });
    } finally {
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    done();
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
