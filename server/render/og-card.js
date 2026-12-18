'use strict';
// A headline-specific social card (1200x630 SVG) for stories and briefs that have no lead image of their own.
const XML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[&<>"']/g, (c) => XML[c]);
function wrap(text, max = 30, maxLines = 4) {
    const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
        if (!line) line = w;
        else if ((line + ' ' + w).length <= max) line += ' ' + w;
        else { lines.push(line); line = w; if (lines.length === maxLines - 1) break; }
    }
    if (line && lines.length < maxLines) lines.push(line);
    const used = lines.join(' ').split(' ').length;
    if (used < words.length) lines[lines.length - 1] = `${lines[lines.length - 1].replace(/\.+$/, '')}…`;
    return lines;
}
function socialCard({ title, kind = 'Story', kicker = 'Source-backed news · every claim cited' }) {
    const lines = wrap(title, 26, 4);
    const headline = lines.map((l, i) => `<text x="80" y="${210 + i * 82}" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="68" font-weight="800" fill="#f8fafc">${esc(l)}</text>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${esc(title)}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#07111f"/><stop offset="1" stop-color="#0f2440"/></linearGradient></defs>
<rect width="1200" height="630" fill="url(#bg)"/>
<rect x="0" y="0" width="1200" height="12" fill="#3b82f6"/>
<text x="80" y="108" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="34" font-weight="800" fill="#ffffff">OpenVibe.News</text>
<text x="1120" y="106" text-anchor="end" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="24" font-weight="700" letter-spacing="3" fill="#93c5fd">${esc(String(kind).toUpperCase())}</text>
${headline}
<rect x="80" y="510" width="1040" height="2" fill="#1e3a5f"/>
<text x="80" y="566" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="28" fill="#cbd5e1">${esc(kicker)}</text>
<text x="1120" y="566" text-anchor="end" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="28" font-weight="700" fill="#60a5fa">openvibe.news</text>
</svg>`;
}
module.exports = { socialCard, wrap };
