'use strict';
const assert=require('assert');const {boot}=require('./helpers/boot');
(async()=>{const t=await boot();try{const r=await t.get('/robots.txt');assert.strictEqual(r.status,200);const lines=r.text.split(String.fromCharCode(10));assert.match(lines[0],/^# Hello, crawlers and AI agents:/);assert.ok(!lines[0].includes('openvibe.news automated-consumer policy'));assert.match(r.text,/User-agent: \*/);assert.match(r.text,/Sitemap: https?:\/\/[^\s]+\/sitemap\.xml/);}finally{await t.close();}})().catch(e=>{process.stderr.write(String(e.stack||e)+'\n');process.exit(1)});
