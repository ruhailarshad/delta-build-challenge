import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPeople } from '../src/ingest/merge.js';
import { OWNERS, type Person } from '../src/types.js';
import { Bm25Index } from '../src/search/bm25.js';
import { parseQuery } from '../src/search/query.js';
import { retrieve } from '../src/search/retrieve.js';
import { evidenceVerified, norm, profileBlob } from '../src/search/text.js';
import { hasAvailabilitySignal, isInferred, requiresAvailability, templateRerank } from '../src/search/rerank.js';
import { blendScore } from '../src/search/index.js';
import type { Route } from '../src/route/score.js';

const ASOF = '2026-12-09';

function person(over: Partial<Person> & { id: string; name: string }): Person {
  return {
    rawNames: [], isOwner: false, headline: null, company: '', title: '', roleSource: 'none', city: null, country: null,
    locationRaw: null, about: null, experience: [], education: [], skills: [], enriched: true, enrichmentSuspect: false,
    enrichedAt: null, email: null, snapshots: [], conflicts: [], edges: [], ...over,
  };
}

const exp = (company: string, title: string, end: string | null = null) => ({ company, title, start: '2020-01', end, location: null });

const PEOPLE: Person[] = [
  person({ id: 'a', name: 'Ana Angel', headline: 'Angel investor, pre-seed B2B SaaS', city: 'Berlin', country: 'Germany', title: 'Investor', company: 'Self-employed' }),
  person({ id: 'b', name: 'Bo Banker', headline: 'Angel investor in Munich', city: 'Munich', country: 'Germany', title: 'Investor', company: 'Self-employed' }),
  person({ id: 'c', name: 'Cy Current', title: 'Logistics Lead', company: 'Zalando SE', experience: [exp('Zalando SE', 'Logistics Lead')] }),
  person({ id: 'd', name: 'Di Departed', title: 'Founder', company: 'Acme', experience: [exp('Acme', 'Founder'), exp('Zalando', 'Analyst', '2019-01')] }),
  person({ id: 'e', name: 'Ed Else', title: 'Engineer', company: 'Acme', headline: 'Python and Postgres engineer' }),
];

test('parseQuery: only a company named in the request becomes the hard filter', () => {
  assert.equal(parseQuery('Who could introduce me to someone at Zalando working on logistics', PEOPLE, ASOF).company?.name, 'Zalando');
  assert.equal(parseQuery('Angel investors in Berlin who backed B2B SaaS', PEOPLE, ASOF).company, null);
  assert.equal(parseQuery('someone at zalando', PEOPLE, ASOF).company?.name, 'Zalando'); // case-insensitive
  assert.equal(parseQuery('freelance designers', PEOPLE, ASOF).company, null); // non-companies never filter
});

test('parseQuery: Berlin is a soft city signal, DACH and "last two years" are parsed, not filtered', () => {
  const q = parseQuery('Climate founders in Berlin in DACH who raised in the last two years', PEOPLE, ASOF);
  assert.deepEqual(q.cities, ['Berlin']);
  assert.equal(q.dach, true);
  assert.equal(q.recentFromYear, 2025);
  assert.equal(q.company, null);
});

test('retrieve: with no company named nobody is excluded by a filter; city only boosts', () => {
  const idx = new Bm25Index(PEOPLE);
  const q = parseQuery('Angel investors in Berlin', PEOPLE, ASOF);
  const r = retrieve(q, PEOPLE, idx, 40);
  const ids = r.candidates.map((c) => c.person.id);
  assert.ok(ids.includes('a') && ids.includes('b'), 'Munich angel is still a candidate');
  assert.equal(ids[0], 'a', 'Berlin angel ranks first');
  assert.ok(r.candidates[0].boosts.includes('city Berlin'));
});

test('retrieve: company filter keeps current and past employees, drops the rest, and sends all when under 10', () => {
  const idx = new Bm25Index(PEOPLE);
  const q = parseQuery('introduce me to someone at Zalando in logistics', PEOPLE, ASOF);
  const r = retrieve(q, PEOPLE, idx, 40);
  assert.deepEqual(r.candidates.map((c) => c.person.id).sort(), ['c', 'd']);
  assert.equal(r.sentAll, true);
  assert.equal(r.candidates.find((c) => c.person.id === 'c')!.company, 'current');
  assert.equal(r.candidates.find((c) => c.person.id === 'd')!.company, 'past');
  assert.equal(r.candidates[0].person.id, 'c', 'current employee ranks above former');
});

test('retrieve: top N cap applies when more than 10 remain', () => {
  const many = Array.from({ length: 60 }, (_, i) => person({ id: `p${i}`, name: `P${i}`, headline: 'angel investor', title: 'Investor' }));
  const r = retrieve(parseQuery('angel investor', many, ASOF), many, new Bm25Index(many), 40);
  assert.equal(r.candidates.length, 40);
  assert.equal(r.sentAll, false);
});

test('evidenceVerified: exact quotes pass, joined snippets pass, invented text fails', () => {
  const p = person({ id: 'x', name: 'X', headline: 'Fractional CFO for startups | Seed to Series B', about: 'Ran 12 financing rounds for German GmbHs', title: 'Chief of Staff', company: 'Delivery Hero', experience: [exp('Delivery Hero', 'Chief of Staff')] });
  const blob = profileBlob(p);
  assert.ok(evidenceVerified('Ran 12 financing rounds for German GmbHs', blob));
  assert.ok(evidenceVerified('Fractional CFO for startups; Ran 12 financing rounds for German GmbHs', blob));
  assert.ok(evidenceVerified('Chief of Staff @ Delivery Hero (2020-01 to now)', blob));
  assert.ok(!evidenceVerified('Raised a 10m Series A for a climate startup', blob));
  // the model may skip words inside a sentence; each exact sentence piece still has to exist
  const t = person({ id: 't', name: 'T', about: 'Senior backend engineer (8 yrs). Python, FastAPI, PostgreSQL, a bit of Go. Left Tier Mobility in Oct 2026 and looking for my next role in Berlin.', skills: ['FastAPI', 'Python'] });
  assert.ok(evidenceVerified('Senior backend engineer (8 yrs). Python, FastAPI, PostgreSQL. Left Tier Mobility in Oct 2026 and looking for my next role.', profileBlob(t)));
  assert.ok(evidenceVerified('Skills: FastAPI, Python', profileBlob(t)));
  assert.ok(!evidenceVerified('Senior backend engineer (8 yrs). Has raised a Series B.', profileBlob(t)));
  assert.ok(!evidenceVerified('', blob));
  assert.equal(norm('  “Hi”  there '), '"hi" there');
});

test('templateRerank (no-LLM fallback) never invents claims: reason quotes the profile', () => {
  const idx = new Bm25Index(PEOPLE);
  const r = retrieve(parseQuery('angel investor', PEOPLE, ASOF), PEOPLE, idx, 40);
  const out = templateRerank(r.candidates, 'no key');
  assert.equal(out.items[0].source, 'template');
  assert.match(out.items[0].reason, /Angel investor/);
});

test('availability guardrail: only requests about openness trigger it, and only explicit wording counts', () => {
  assert.ok(requiresAvailability('Senior backend engineers with Python and Postgres who might be open to a new role'));
  assert.ok(!requiresAvailability('Angel investors in Berlin who have backed B2B SaaS at pre-seed'));
  const blob = (s: string) => s.toLowerCase();
  assert.ok(hasAvailabilitySignal(blob('#OpenToWork Backend engineer, 6 years Python')));
  assert.ok(hasAvailabilitySignal(blob('Left Tier Mobility in Oct 2026 and looking for my next role in Berlin')));
  assert.ok(hasAvailabilitySignal(blob('Open to new opportunities from Q1 2027.')));
  // fitting the skills and being employed is not openness
  assert.ok(!hasAvailabilitySignal(blob('Python and PostgreSQL person. Designing the shipment data platform at Forto.')));
  assert.ok(!hasAvailabilitySignal(blob('Senior Backend Engineer @ Langdock (2020-11 to now)')));
});

test('evidence spliced across two fields passes; a quote with an invented tail fails', () => {
  const k = person({
    id: 'k', name: 'K', headline: 'Angel investor (40+ pre-seed/seed B2B SaaS) | ex-founder Lendhub (acq.)',
    about: 'Former founder, exited Lendhub in 2021. Since then I write €25-50k first cheques into B2B SaaS teams at pre-seed, mostly in Berlin.',
  });
  const blob = profileBlob(k);
  assert.ok(evidenceVerified('Angel investor (40+ pre-seed/seed B2B SaaS) | ex-founder Lendhub (acq.) Since then I write €25-50k first cheques into B2B SaaS teams at pre-seed, mostly in Berlin.', blob));
  assert.ok(!evidenceVerified('Angel investor (40+ pre-seed/seed B2B SaaS) | ex-founder Lendhub (acq.) Since then I write €25-50k first cheques into B2B SaaS teams at pre-seed, mostly in Berlin. Portfolio includes three unicorns and a Series B lead.', blob));
});

test('isInferred: hedged reasons are caught, plain statements are not', () => {
  assert.ok(isInferred('CEO at Stealth since 2025, implies recent founding and likely seed stage.'));
  assert.ok(isInferred('Engineer, likely open to new roles.'));
  assert.ok(!isInferred('Backs pre-seed B2B SaaS founders as first cheque.'));
  assert.ok(!isInferred('Based in Berlin, angel invests in early B2B software companies at pre-seed and seed.'));
});

test('blendScore: a group member does not outrank a better-fitting stranger just by being reachable', () => {
  const route = (strength: Route['strength'], score: number) => ({ strength, score }) as Route;
  const jonas = blendScore(60, route('self', 100)); // VC, weaker fit, group member
  const florian = blendScore(70, route('light', 26)); // explicit angel, weak route
  assert.ok(florian > jonas, `${florian} should beat ${jonas}`);
  assert.equal(blendScore(80, null), Math.round(0.85 * 80));
});

test('merge arbitration: when CSV and enrichment disagree, the headline decides which employer is current', () => {
  const owner = (id: string, rows: Record<string, string>[]) => ({ def: OWNERS.find((o) => o.id === id)!, connections: rows, messages: [], profile: null, positions: [] });
  const row = (company: string, position: string) => ({ 'First Name': 'Rafael', 'Last Name': 'T', URL: 'https://www.linkedin.com/in/rafael-t', 'Email Address': '', Company: company, Position: position, 'Connected On': '01 Jan 2024' });
  const enr = (headline: string) => ({
    profile_url: 'https://www.linkedin.com/in/rafael-t', full_name: 'Rafael T', headline, location: 'Berlin, Germany', about: null,
    experience: [{ company: 'Klarvio', title: 'Recruiter', start: 'May 2024' }], education: null, skills: [], fetched_at: '2026-03-29',
  });
  const run = (headline: string) =>
    buildPeople({
      owners: OWNERS.map((o) => (o.id === 'priya' ? owner('priya', [row('Zalando', 'Supply Chain Analyst')]) : owner(o.id, []))),
      google: [], enrichment: [enr(headline)], asOf: ASOF,
    }).people.find((p) => p.id === 'linkedin.com/in/rafael-t')!;
  const a = run('Supply Chain Analytics @ Zalando');
  assert.equal(a.company, 'Zalando');
  assert.equal(a.roleSource, 'csv');
  assert.equal(a.conflicts.length, 1);
  const b = run('Recruiter @ Klarvio');
  assert.equal(b.company, 'Klarvio');
  assert.equal(b.roleSource, 'enrichment');
  const c = run('Talent partner'); // headline names neither: newer source (enrichment) wins
  assert.equal(c.company, 'Klarvio');
});
