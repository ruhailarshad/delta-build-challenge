import { foldCompany } from '../ingest/normalize.js';
import type { Person } from '../types.js';
import { Bm25Index } from './bm25.js';
import { inDach, type ParsedQuery } from './query.js';

export interface Candidate {
  person: Person;
  /** BM25 normalised to 0..1 across all people, before boosts */
  bm25: number;
  /** after soft boosts */
  score: number;
  company: 'current' | 'past' | null;
  boosts: string[];
}

export interface Retrieval {
  candidates: Candidate[];
  totalPeople: number;
  /** people left after the (only) hard filter */
  afterFilter: number;
  sentAll: boolean;
}

const MIN_BEFORE_SEND_ALL = 10;

/** Says whether the person works at the company now, worked there in the past, or neither. */
function companyLink(p: Person, fold: string): 'current' | 'past' | null {
  if (foldCompany(p.company) === fold) return 'current';
  const csvCurrent = p.snapshots.some((s) => foldCompany(s.company) === fold);
  const expCurrent = p.experience.some((e) => e.end === null && foldCompany(e.company) === fold);
  if (csvCurrent || expCurrent) return 'current';
  if (p.experience.some((e) => foldCompany(e.company) === fold)) return 'past';
  return null;
}

/** Picks the candidates for the LLM: company filter, keyword score plus boosts, then the top N. */
export function retrieve(parsed: ParsedQuery, people: Person[], index: Bm25Index, topN: number): Retrieval {
  const raw = index.score(parsed.terms);
  const max = Math.max(...raw, 1e-9);
  const all: Candidate[] = [];
  people.forEach((person, i) => {
    const link = parsed.company ? companyLink(person, parsed.company.fold) : null;
    if (parsed.company && !link) return; // the only hard filter
    const bm25 = raw[i] / max;
    let score = bm25;
    const boosts: string[] = [];
    if (parsed.cities.length && person.city && parsed.cities.includes(person.city)) {
      score *= 1.25;
      boosts.push(`city ${person.city}`);
    }
    if (parsed.dach && inDach(person)) {
      score *= 1.15;
      boosts.push('DACH');
    }
    if (parsed.recentFromYear) {
      const years = `${person.headline ?? ''} ${person.about ?? ''}`.match(/\b(20\d\d)\b/g) ?? [];
      if (years.some((y) => Number(y) >= parsed.recentFromYear!)) {
        score *= 1.2;
        boosts.push(`mentions ${parsed.recentFromYear}+`);
      }
    }
    if (link === 'current') {
      score *= 1.3;
      boosts.push(`current at ${parsed.company!.name}`);
    }
    all.push({ person, bm25, score, company: link, boosts });
  });
  all.sort((a, b) => b.score - a.score);
  const afterFilter = all.length;
  const sentAll = afterFilter < MIN_BEFORE_SEND_ALL;
  const pool = parsed.company ? all : all.filter((c) => c.score > 0);
  return {
    candidates: sentAll ? all : pool.slice(0, topN),
    totalPeople: people.length,
    afterFilter,
    sentAll,
  };
}
