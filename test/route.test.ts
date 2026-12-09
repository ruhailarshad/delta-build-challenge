import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personalPoints, routesFor, scoreEdge, strengthLabel } from '../src/route/score.js';
import type { Edge, Person } from '../src/types.js';

const ASOF = '2026-12-09';

const edge = (over: Partial<Edge> & { m?: Partial<Edge['messages']> } = {}): Edge => ({
  owner: 'lerato',
  connectedOn: '2020-01-01',
  google: null,
  ...over,
  messages: { total: 0, sent: 0, received: 0, conversations: 0, firstAt: null, lastAt: null, ...over.m },
});

test('more, recent, two-way messages score higher than few, old, one-way ones', () => {
  const strong = scoreEdge(edge({ m: { total: 14, sent: 7, received: 7, conversations: 3, lastAt: '2026-11-20T10:00:00Z' } }), ASOF);
  const weak = scoreEdge(edge({ m: { total: 2, sent: 0, received: 2, conversations: 1, lastAt: '2024-03-01T10:00:00Z' } }), ASOF);
  assert.ok(strong.score > weak.score + 30, `${strong.score} vs ${weak.score}`);
  assert.equal(strong.strength, 'strong');
});

test('recency decays: same volume, older last message scores lower', () => {
  const m = { total: 6, sent: 3, received: 3, conversations: 2 };
  const fresh = scoreEdge(edge({ m: { ...m, lastAt: '2026-12-01T00:00:00Z' } }), ASOF);
  const stale = scoreEdge(edge({ m: { ...m, lastAt: '2025-01-01T00:00:00Z' } }), ASOF);
  assert.ok(fresh.score > stale.score);
});

test('two-way beats one-way at equal volume', () => {
  const base = { total: 8, conversations: 2, lastAt: '2026-10-01T00:00:00Z' };
  const two = scoreEdge(edge({ m: { ...base, sent: 4, received: 4 } }), ASOF);
  const one = scoreEdge(edge({ m: { ...base, sent: 8, received: 0 } }), ASOF);
  assert.ok(two.score > one.score);
});

test('connection with no messages is weak but not zero', () => {
  const r = scoreEdge(edge(), ASOF);
  assert.ok(r.score > 0 && r.score < 20, String(r.score));
  assert.equal(r.strength, 'weak');
  assert.ok(r.signals.includes('no messages on record'));
});

test('a close personal Google note outranks a quiet LinkedIn tie', () => {
  const godfather = scoreEdge(edge({ owner: 'tom', connectedOn: null, google: { note: 'Godfather of my son', label: '' } }), ASOF);
  const quiet = scoreEdge(edge({ m: { total: 1, sent: 1, received: 0, conversations: 1, lastAt: '2025-01-01T00:00:00Z' } }), ASOF);
  assert.ok(godfather.score > quiet.score);
  assert.equal(godfather.strength, 'solid');
  assert.match(godfather.signals[0], /Godfather of my son/);
});

test('personal note tiers', () => {
  assert.equal(personalPoints(null, false).points, 0);
  assert.equal(personalPoints(null, true).points, 8);
  assert.equal(personalPoints('Met at Bits & Pretzels', true).points, 10);
  assert.equal(personalPoints('Neighbour', true).points, 25);
  assert.equal(personalPoints('Close friend, family dinners', true).points, 40);
});

test('score is capped at 100 and strength labels are consistent', () => {
  const r = scoreEdge(
    edge({ connectedOn: '2010-01-01', google: { note: 'Godfather of my son', label: '' }, m: { total: 40, sent: 20, received: 20, conversations: 9, lastAt: '2026-12-08T00:00:00Z' } }),
    ASOF,
  );
  assert.equal(r.score, 100);
  assert.equal(strengthLabel(69), 'solid');
  assert.equal(strengthLabel(70), 'strong');
  assert.equal(strengthLabel(19), 'weak');
});

test('routesFor ranks owners best first; group owners are self routes', () => {
  const person = { isOwner: false, edges: [edge({ owner: 'jonas' }), edge({ owner: 'priya', m: { total: 10, sent: 5, received: 5, conversations: 2, lastAt: '2026-11-01T00:00:00Z' } })] } as Person;
  const routes = routesFor(person, ASOF);
  assert.deepEqual(routes.map((r) => r.owner), ['priya', 'jonas']);
  const tom = routesFor({ isOwner: true, id: 'linkedin.com/in/tom-okafor', edges: [] } as unknown as Person, ASOF);
  assert.equal(tom[0].strength, 'self');
});
