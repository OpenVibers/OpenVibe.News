'use strict';
// Portability guard: no test may LOAD or START something from one person's home folder. The rule is
// openvibe-shared/home-paths'; this file adds two things it does not do yet (openvibe-shared 4.586.0):
// - a home path whose name is made in code (`/home/${user}/…`, '/home/' + user + '/…') is a home path too. The shared
//   rule only knows a home when a name is written after the root, so such a path is given a stand-in name here and
//   the shared rule is asked again, on the same lines;
// - a script the shared reader cannot read (a NUL byte in a comment, say) is not a clean one: Node still runs it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertNoHomeLoads, homeLoads } = require('openvibe-shared/home-paths');

// A home root and its separator in source text, right before an interpolation or the end of a literal that is added to.
const COMPUTED = /(['"`](?:\/(?:home|Users)|[A-Za-z]:(?:\/|\\{1,2})[Uu][Ss][Ee][Rr][Ss])(?:\/|\\{1,2}))(?=\$\{|['"`]\s*\+)/g;

/** The shared rule, with a name made in code after a home root read as a name. → [{ line, why }] */
function computedHomeLoads(source) {
    return homeLoads(String(source).replace(COMPUTED, '$1_'));
}

function scripts(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') scripts(full, out);
        else if (entry.isFile() && /\.[cm]?js$/.test(entry.name)) out.push(full);   // links: the shared scan's
    }
    return out;
}

/** Every rule on a folder: the shared scan, nothing left unread, and no home path made in code. */
function assertNoHomeUse(dir) {
    const r = assertNoHomeLoads(dir);
    assert.deepEqual(r.unreadable, [], 'a test the home-path guard cannot read is not checked, yet Node runs it:\n'
        + r.unreadable.join('\n'));
    const base = path.dirname(dir);
    const made = [];
    for (const file of scripts(dir).sort()) {
        for (const { line, why } of computedHomeLoads(fs.readFileSync(file, 'utf8'))) {
            made.push(path.relative(base, file).split(path.sep).join('/') + ':' + line + ' ' + why);
        }
    }
    assert.ok(!made.length, 'a test loads or starts something from a home folder whose name it makes:\n' + made.join('\n'));
}

// The rule on examples, each one line. The spelling is split so this guard does not report its own examples.
const H = ['', 'home'].join('/');
const U = ['', 'Users'].join('/');
const caught = [
    'const lib = require(`' + H + '/${process.env.USER}/work/lib`);',
    'const lib = require(\'' + H + '/\' + os.userInfo().username + \'/work/lib\');',
    'const page = fs.readFileSync(`' + U + '/${me}/page.html`, \'utf8\');',
    'const CHROME = process.env.CHROME_BIN || `' + H + '/${process.env.USER}/chrome`;',
    'const browser = await chromium.launch({ executablePath: `' + H + '/${u}/chrome` });',
    'const ROOT = `' + H + '/${u}/lib`; const lib = require(ROOT);',
    'const lib = require(\'C:\\\\Users\\\\\' + name + \'\\\\lib\');',
];
const textOnly = [
    'const cwd = `' + H + '/${u}/work`; execFileSync(process.execPath, [file, \'--cwd\', cwd]);',
    'assert.ok(!r.text.includes(\'' + H + '/\' + user), \'no local path on the page\');',
    '// require(`' + H + '/${u}/lib`) is how it was done before',
    'const note = \'require(`' + H + '/${u}/lib`)\';',
];
for (const line of caught) assert.equal(computedHomeLoads(line).length, 1, 'caught: ' + line);
for (const line of textOnly) assert.deepEqual(computedHomeLoads(line), [], 'only text: ' + line);
assert.deepEqual(computedHomeLoads('const x = 1;\nconst lib = require(\n    `' + H + '/${u}/lib`,\n);').map((f) => f.line), [2],
    'a call over lines is found on its first line');

// The folder rule on a planted test tree: a made home path, and a script with a NUL byte, each fail it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'news-home-paths-'));
try {
    const plant = (name, body) => {
        const dir = path.join(tmp, name, 'test');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'x.test.js'), body);
        return dir;
    };
    assert.doesNotThrow(() => assertNoHomeUse(plant('clean', 'const lib = require(\'node:path\');\n')));
    assert.throws(() => assertNoHomeUse(plant('made', 'const x = 1;\n' + caught[0] + '\n')), /x\.test\.js:2 loaded or started/);
    assert.throws(() => assertNoHomeUse(plant('nul', '// a\u0000b\nconst lib = require(\'' + H + '/dev/lib\');\n')),
        /cannot read[\s\S]*test\/x\.test\.js/);
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

assertNoHomeUse(__dirname);
