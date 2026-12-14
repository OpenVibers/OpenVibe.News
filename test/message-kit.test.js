'use strict';
// News' one-message pages are openvibe-shared's kit.gone (12-13, the owner, of a not-found page on a phone: "the button
// styles are lame, need icons, and the overall layout and design for these kinda pages needs overhaul"): the 404 offers
// the front page, the wire and topics with their icons and a report link; kit.css on the page.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const pages = require('../server/render/pages');

const nf = pages.message({ status: 404, heading: 'Page not found', text: 'There is nothing at this address.',
    action: { href: '/', label: 'Front page', icon: 'home' }, more: [{ href: '/wire', label: 'The wire', icon: 'list' }, { href: '/topics', label: 'Topics', icon: 'compass' }] });
assert.match(nf, /<section class="ovk-gone[^"]*" aria-labelledby="ovk-gone-h">/, 'the shared card');
for (const href of ['/', '/wire', '/topics']) {
    const e = href.replace(/\//g, '\\/');
    assert.match(nf, new RegExp(`class="ovk-btn[^"]*"[^>]*href="${e}"|href="${e}"[^>]*class="ovk-btn`), `a way on to ${href}`);
}
assert.strictEqual((nf.match(/href="\/"/g) || []).length, 1, 'the front page once');
const pub = fs.readFileSync(path.join(__dirname, '..', 'server', 'http', 'public.js'), 'utf8');
assert.ok((pub.match(/styles: \['kit\.css'\]/g) || []).length >= 2, 'the message page and the 404 link kit.css');
console.log('message kit: News\' one-message pages are the shared card with their ways on');
