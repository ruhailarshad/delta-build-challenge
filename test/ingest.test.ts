import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseTable } from '../src/ingest/csv.js';
import {
  cleanName,
  foldCompany,
  foldName,
  normalizeUrl,
  parseConnectedOn,
  parseLocation,
  parseMonthYear,
} from '../src/ingest/normalize.js';
import { buildPeople, type BuildInput, type EnrichmentRow, type OwnerInput } from '../src/ingest/merge.js';
import { OWNERS } from '../src/types.js';

const def = (id: string) => OWNERS.find((o) => o.id === id)!;

function owner(id: string, connections: Record<string, string>[], messages: Record<string, string>[] = []): OwnerInput {
  return { def: def(id), connections, messages, profile: null, positions: [] };
}
const conn = (first: string, last: string, url: string, company = '', position = '', on = '01 Jan 2024') => ({
  'First Name': first,
  'Last Name': last,
  URL: url,
  'Email Address': '',
  Company: company,
  Position: position,
  'Connected On': on,
});
const emptyOwners = (...withData: OwnerInput[]): OwnerInput[] =>
  OWNERS.map((d) => withData.find((o) => o.def.id === d.id) ?? owner(d.id, []));

test('normalizeUrl: slash, case, scheme, www and query variants collapse to one id', () => {
  const want = 'linkedin.com/in/ada-stoll';
  for (const u of [
    'https://www.linkedin.com/in/ada-stoll/',
    'http://linkedin.com/in/Ada-Stoll',
    'https://de.linkedin.com/in/ada-stoll?trk=x',
    '  www.linkedin.com/in/ada-stoll  ',
  ])
    assert.equal(normalizeUrl(u), want);
  assert.equal(normalizeUrl(''), '');
  assert.equal(normalizeUrl('https://www.linkedin.com/company/foo'), '');
});

test('cleanName: emoji, MBA, ALL-CAPS, Dr. and ", van" particle', () => {
  assert.equal(cleanName('Över', 'Şener 🌱'), 'Över Şener');
  assert.equal(cleanName('Gail', 'Mills, MBA'), 'Gail Mills');
  assert.equal(cleanName('MOHAMMAD', 'Textor'), 'Mohammad Textor');
  assert.equal(cleanName('GÜLBANI', 'Çorlu'), 'Gülbani Çorlu');
  assert.equal(cleanName('Dr. Monika', 'Oślizło'), 'Monika Oślizło');
  assert.equal(cleanName('Max', 'West-Francië, van'), 'Max van West-Francië');
});

test('foldName / foldCompany make comparable keys', () => {
  assert.equal(foldName('Monika Oślizło'), 'monika oslizlo');
  assert.equal(foldName('Ayasun Manço'), 'ayasun manco');
  assert.equal(foldCompany('Zalando SE'), foldCompany('zalando'));
});

test('parseLocation: metro area and city, country forms agree', () => {
  assert.equal(parseLocation('Berlin Metropolitan Area').city, 'Berlin');
  assert.equal(parseLocation('Berlin Metropolitan Area').country, 'Germany');
  assert.deepEqual(parseLocation('Munich, Germany'), { city: 'Munich', country: 'Germany', raw: 'Munich, Germany' });
  assert.equal(parseLocation('Remote').city, null);
});

test('date parsers', () => {
  assert.equal(parseMonthYear('Nov 2019'), '2019-11');
  assert.equal(parseMonthYear(''), null);
  assert.equal(parseConnectedOn('05 Jul 2024'), '2024-07-05');
});

test('parseTable skips the LinkedIn notes preamble and handles quoted commas', () => {
  const text = 'Notes:\n"long, quoted note"\n\nFirst Name,Last Name,URL\nA,"B, MBA",https://x\n';
  const rows = parseTable(text, 'First Name');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['Last Name'], 'B, MBA');
  assert.equal(parseCsv('a,b\n"x""y",2').length, 2);
});

test('merge: junk and duplicate rows dropped, same person across owners becomes one record with 2 edges', () => {
  const input: BuildInput = {
    owners: emptyOwners(
      owner('lerato', [
        conn('Ada', 'Stoll', 'https://www.linkedin.com/in/ada-stoll/', 'Acme', 'CTO'),
        conn('Ada', 'Stoll', 'https://www.linkedin.com/in/ada-stoll', 'Acme', 'CTO'),
        conn('LinkedIn', 'Member', ''),
      ]),
      owner('jonas', [conn('ADA', 'Stoll', 'http://linkedin.com/in/Ada-Stoll', 'Acme', 'CTO', '02 Feb 2022')]),
    ),
    google: [],
    enrichment: [],
    asOf: '2026-12-09',
  };
  const r = buildPeople(input);
  const ada = r.people.filter((p) => p.id === 'linkedin.com/in/ada-stoll');
  assert.equal(ada.length, 1);
  assert.equal(ada[0].name, 'Ada Stoll');
  assert.deepEqual(ada[0].edges.map((e) => e.owner), ['lerato', 'jonas']);
  assert.equal(r.stats.dropped_junk, 1);
  assert.equal(r.stats.dropped_duplicate, 1);
});

const enr = (url: string, company: string, title: string, fetched: string): EnrichmentRow => ({
  profile_url: url,
  full_name: 'Ada Stoll',
  headline: `${title} @ ${company}`,
  location: 'Berlin Metropolitan Area',
  about: null,
  experience: [
    { company, title, start: 'Jan 2024' },
    { company: 'Old Co', title: 'Analyst', start: 'Jan 2020', end: 'Jan 2024' },
  ],
  education: null,
  skills: ['Python'],
  fetched_at: fetched,
});

test('merge: enrichment beats a stale CSV role; conflict is recorded', () => {
  const r = buildPeople({
    owners: emptyOwners(owner('lerato', [conn('Ada', 'Stoll', 'https://www.linkedin.com/in/ada-stoll', 'Old Co', 'Analyst')])),
    google: [],
    enrichment: [enr('https://www.linkedin.com/in/ada-stoll/', 'NewCo', 'CTO', '2026-03-01')],
    asOf: '2026-12-09',
  });
  const p = r.people.find((x) => x.id === 'linkedin.com/in/ada-stoll')!;
  assert.equal(p.company, 'NewCo');
  assert.equal(p.roleSource, 'enrichment');
  assert.equal(p.city, 'Berlin');
  assert.ok(p.conflicts.some((c) => c.includes('enrichment used')));
});

test('merge: future-dated enrichment is not trusted for the current role', () => {
  const r = buildPeople({
    owners: emptyOwners(owner('lerato', [conn('Ada', 'Stoll', 'https://www.linkedin.com/in/ada-stoll', 'Old Co', 'Analyst')])),
    google: [],
    enrichment: [enr('https://www.linkedin.com/in/ada-stoll', 'NewCo', 'CTO', '2026-12-28')],
    asOf: '2026-12-09',
  });
  const p = r.people.find((x) => x.id === 'linkedin.com/in/ada-stoll')!;
  assert.equal(p.company, 'Old Co');
  assert.equal(p.roleSource, 'csv');
  assert.equal(p.enrichmentSuspect, true);
  assert.equal(p.headline, null);
  assert.equal(p.skills[0], 'Python'); // stable facts still used
});

test('merge: owners disagree and no enrichment -> majority role wins, tie goes to latest connection', () => {
  const r = buildPeople({
    owners: emptyOwners(
      owner('lerato', [conn('Bo', 'Li', 'https://www.linkedin.com/in/bo-li', 'A', 'PM', '01 Jan 2020')]),
      owner('jonas', [conn('Bo', 'Li', 'https://www.linkedin.com/in/bo-li', 'B', 'PM', '01 Jan 2024')]),
      owner('priya', [conn('Bo', 'Li', 'https://www.linkedin.com/in/bo-li', 'B', 'PM', '01 Jan 2023')]),
    ),
    google: [],
    enrichment: [],
    asOf: '2026-12-09',
  });
  const p = r.people.find((x) => x.id === 'linkedin.com/in/bo-li')!;
  assert.equal(p.company, 'B'); // 2 of 3
  assert.equal(p.conflicts.length, 1);
});

test('merge: message signals per edge, incl. profile URLs that contain commas', () => {
  const url = 'https://www.linkedin.com/in/max-west-francië,-van-46';
  const msg = (from: string, fromUrl: string, to: string, toUrl: string, date: string, id: string) => ({
    'CONVERSATION ID': id,
    FROM: from,
    'SENDER PROFILE URL': fromUrl,
    TO: to,
    'RECIPIENT PROFILE URLS': toUrl,
    DATE: date,
    CONTENT: 'hi',
  });
  const ownerUrl = 'https://www.linkedin.com/in/lerato-mokoena';
  const r = buildPeople({
    owners: emptyOwners(
      owner(
        'lerato',
        [conn('Max', 'West-Francië, van', url, 'Tessera', 'AE')],
        [
          msg('Lerato Mokoena', ownerUrl, 'Max', url, '2026-03-22 19:48:00 UTC', 'c1'),
          msg('Max', url, 'Lerato Mokoena', ownerUrl, '2026-03-25 10:00:00 UTC', 'c1'),
          msg('Max', url, 'Lerato Mokoena', ownerUrl, '2026-04-01 10:00:00 UTC', 'c2'),
        ],
      ),
    ),
    google: [],
    enrichment: [],
    asOf: '2026-12-09',
  });
  const p = r.people.find((x) => x.name.startsWith('Max'))!;
  const m = p.edges[0].messages;
  assert.deepEqual([m.total, m.sent, m.received, m.conversations], [3, 1, 2, 2]);
  assert.equal(m.lastAt, '2026-04-01T10:00:00Z');
  assert.equal(r.stats.message_unknown_person, undefined);
});

test('merge: Google contacts match by name (tom edge + note) or become off-LinkedIn people', () => {
  const g = (first: string, last: string, org: string, notes: string) => ({
    'First Name': first,
    'Last Name': last,
    'E-mail 1 - Value': 'x@y.z',
    'Organization Name': org,
    'Organization Title': '',
    Notes: notes,
    Labels: '* myContacts',
  });
  const r = buildPeople({
    owners: emptyOwners(owner('priya', [conn('Dragica', 'Kroker', 'https://www.linkedin.com/in/dragica-kroker', 'Knowunity', 'CEO')])),
    google: [g('Dragica', 'Kroker', 'Knowunity', 'Godfather of my son'), g('Thomas', 'Killer', '', 'Football Sundays')],
    enrichment: [],
    asOf: '2026-12-09',
  });
  const d = r.people.find((x) => x.id === 'linkedin.com/in/dragica-kroker')!;
  assert.deepEqual(d.edges.map((e) => e.owner), ['priya', 'tom']);
  assert.equal(d.edges.find((e) => e.owner === 'tom')!.google?.note, 'Godfather of my son');
  const t = r.people.find((x) => x.id === 'google:thomas-killer')!;
  assert.equal(t.edges[0].owner, 'tom');
  assert.equal(r.stats.google_matched, 1);
  assert.equal(r.stats.google_unmatched, 1);
});
