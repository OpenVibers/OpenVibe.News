'use strict';
// Offices and the nouns every government announcement carries never make two reports one story (12-16, Codex's UI
// note #1489: a GOV.UK Parole Board reappointment brief took in "Scott Smith appointed to the UK Sport Board" on
// "board, member, secretary, state" and the U.S. Justice Department's medical marijuana registrations on "general,
// justice, state"). The two joins are replayed from their stored reasons; a real story still joins.
const assert = require('assert');
const { compare, OFFICE_WORDS } = require('../server/domain/clusters');

// The Parole Board brief's core, as its reports carried it.
const cluster = {
    entities: { justice: 2, 'lord chancellor': 2, secretary: 2, state: 2 },
    terms: { general: 2, justice: 2, state: 2, board: 2, member: 2, secretary: 2, chancellor: 2, lord: 2, parole: 2, reappointment: 2 },
};
const marijuana = { entities: ['justice', 'drug enforcement administration'], terms: ['general', 'justice', 'state', 'marijuana', 'registrations', 'federal'] };
const sport = { entities: ['secretary', 'state', 'uk sport'], terms: ['board', 'member', 'secretary', 'state', 'sport', 'appointed'] };
assert.strictEqual(compare(marijuana, cluster, 2).joins, false, 'the marijuana registrations are their own story');
assert.strictEqual(compare(sport, cluster, 2).joins, false, 'the UK Sport appointment is its own story');
// A real follow-up still joins: the parole board's own words.
const parole = { entities: ['parole board', 'lord chancellor'], terms: ['parole', 'reappointment', 'chancellor', 'lord', 'board'] };
assert.strictEqual(compare(parole, cluster, 2).joins, true, 'the same reappointments still join');
assert.ok(OFFICE_WORDS.has('secretary') && OFFICE_WORDS.has('board') && !OFFICE_WORDS.has('parole'));
console.log('office-words-not-a-story: offices never make two reports one story');
