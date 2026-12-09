import { type Edge, OWNERS, type OwnerId, type Person } from '../types.js';

export type Strength = 'self' | 'strong' | 'solid' | 'light' | 'weak';

export interface Route {
  owner: OwnerId;
  ownerName: string;
  /** 0-100, how well this owner knows the person */
  score: number;
  strength: Strength;
  /** human-readable evidence, strongest first */
  signals: string[];
  breakdown: { volume: number; balance: number; recency: number; tenure: number; personal: number };
}

const DAY = 86_400_000;

// Max points per component. Messaging alone can reach 80 (a busy, recent, two-way thread is a strong tie);
// a close personal note alone reaches 40. The total is capped at 100.
const W = { volume: 35, balance: 15, recency: 20, tenure: 10, personal: 40 };
const VOLUME_SATURATES_AT = 15; // messages
const RECENCY_HALF_LIFE_DAYS = 120;
const TENURE_SATURATES_AT_YEARS = 8;

const nameOf = (id: OwnerId) => OWNERS.find((o) => o.id === id)!.name;

/** How personal is the Google Contacts note? Returns 0..W.personal. */
export function personalPoints(note: string | null, saved: boolean): { points: number; kind: string } {
  if (!saved) return { points: 0, kind: '' };
  const n = (note ?? '').toLowerCase();
  if (!n) return { points: 8, kind: 'saved in phone contacts' };
  if (/godfather|close friend|family|very trusted|worked together/.test(n)) return { points: 40, kind: 'very close' };
  if (/neighbo|football|coffee|friend/.test(n)) return { points: 25, kind: 'personal' };
  if (/intro via|met at/.test(n)) return { points: 10, kind: 'light context' };
  return { points: 15, kind: 'noted contact' };
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.max(0, (Date.parse(toIso) - Date.parse(fromIso)) / DAY);
}

export function strengthLabel(score: number): Strength {
  if (score >= 70) return 'strong';
  if (score >= 40) return 'solid';
  if (score >= 20) return 'light';
  return 'weak';
}

export function scoreEdge(edge: Edge, asOf: string): Route {
  const m = edge.messages;
  const asOfIso = `${asOf}T00:00:00Z`;

  const volume = W.volume * Math.min(1, Math.log1p(m.total) / Math.log1p(VOLUME_SATURATES_AT));
  const balance = m.sent > 0 && m.received > 0 ? W.balance * (Math.min(m.sent, m.received) / Math.max(m.sent, m.received)) : 0;
  const daysSince = m.lastAt ? daysBetween(m.lastAt, asOfIso) : null;
  const recency = daysSince === null ? 0 : W.recency * Math.pow(0.5, daysSince / RECENCY_HALF_LIFE_DAYS);
  const years = edge.connectedOn ? daysBetween(edge.connectedOn, asOfIso) / 365.25 : 0;
  const tenure = W.tenure * Math.min(1, years / TENURE_SATURATES_AT_YEARS);
  const personal = personalPoints(edge.google?.note ?? null, edge.google !== null);

  const score = Math.round(Math.min(100, volume + balance + recency + tenure + personal.points));

  const signals: string[] = [];
  if (edge.google) {
    signals.push(
      edge.google.note
        ? `${nameOf(edge.owner).split(' ')[0]}'s contact note: "${edge.google.note}"`
        : `saved in ${nameOf(edge.owner).split(' ')[0]}'s phone contacts`,
    );
  }
  if (m.total > 0) {
    const dir = m.sent > 0 && m.received > 0 ? 'two-way' : m.sent > 0 ? 'one-way, outgoing only' : 'one-way, incoming only';
    signals.push(
      `${m.total} message${m.total === 1 ? '' : 's'} (${m.sent} sent / ${m.received} received, ${dir}) in ${m.conversations} conversation${m.conversations === 1 ? '' : 's'}`,
    );
    if (daysSince !== null) signals.push(`last message ${Math.round(daysSince)} days ago`);
  } else if (edge.connectedOn) {
    signals.push('no messages on record');
  }
  if (edge.connectedOn) signals.push(`LinkedIn connection since ${edge.connectedOn.slice(0, 7)} (${years.toFixed(1)} years)`);

  return {
    owner: edge.owner,
    ownerName: nameOf(edge.owner),
    score,
    strength: strengthLabel(score),
    signals,
    breakdown: {
      volume: Math.round(volume),
      balance: Math.round(balance),
      recency: Math.round(recency),
      tenure: Math.round(tenure),
      personal: personal.points,
    },
  };
}

/** All routes to a person, best first. Group owners are themselves reachable directly. */
export function routesFor(person: Person, asOf: string): Route[] {
  if (person.isOwner) {
    const owner = OWNERS.find((o) => o.url === person.id)!;
    return [
      {
        owner: owner.id,
        ownerName: owner.name,
        score: 100,
        strength: 'self',
        signals: ['member of the group, ask directly'],
        breakdown: { volume: 0, balance: 0, recency: 0, tenure: 0, personal: 0 },
      },
    ];
  }
  return person.edges.map((e) => scoreEdge(e, asOf)).sort((a, b) => b.score - a.score);
}
