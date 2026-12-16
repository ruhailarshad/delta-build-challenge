import { AS_OF, FIT_WEIGHT, MIN_FIT_TO_SHOW, RERANK_TOP_N, RESULTS_PER_QUERY, SELF_ROUTE_RANK_SCORE } from '../config.js';
import { majorityRole } from '../ingest/merge.js';
import { type Route, routesFor } from '../route/score.js';
import type { Person } from '../types.js';
import { Bm25Index } from './bm25.js';
import { parseQuery } from './query.js';
import { llmRerank, templateRerank, type RerankItem } from './rerank.js';
import { retrieve } from './retrieve.js';

export interface ResultRow {
  rank: number;
  id: string;
  name: string;
  linkedin: string | null;
  isGroupMember: boolean;
  role: string;
  headline: string | null;
  location: string | null;
  /** 0-100 fit from the LLM (or keyword fallback) */
  fit: number;
  match: RerankItem['match'];
  reason: string;
  evidence: string;
  evidenceVerified: boolean;
  concerns: string;
  /** FIT_WEIGHT * fit + (1 - FIT_WEIGHT) * best route score */
  finalScore: number;
  bestRoute: Route | null;
  runnerUp: Route | null;
  dataNotes: string[];
}

export interface QueryResult {
  query: string;
  parsed: { company: string | null; cities: string[]; dach: boolean; recentFromYear: number | null; terms: string[] };
  funnel: { people: number; afterCompanyFilter: number; sentToRerank: number; sentAll: boolean };
  rerank: { source: 'llm' | 'template'; model: string | null; cached: boolean; usage: { prompt: number; completion: number } | null; warning: string | null };
  results: ResultRow[];
}

export interface SearchOptions {
  llm: boolean;
  cacheDir: string;
}

export class Searcher {
  private index: Bm25Index;
  constructor(private people: Person[]) {
    this.index = new Bm25Index(people);
  }

  /** Runs one request end to end: parse, pick candidates, score them, add routes, sort and return the top results. */
  async search(query: string, opts: SearchOptions): Promise<QueryResult> {
    const parsed = parseQuery(query, this.people, AS_OF);
    const r = retrieve(parsed, this.people, this.index, RERANK_TOP_N);
    const rr = opts.llm
      ? await llmRerank(query, r.candidates, parsed.company?.name ?? null, opts.cacheDir)
      : templateRerank(r.candidates, 'LLM disabled: keyword fallback');
    const byId = new Map(r.candidates.map((c) => [c.person.id, c.person]));

    const rows = rr.items.map((it) => {
      const p = byId.get(it.id)!;
      const routes = routesFor(p, AS_OF);
      const best = routes[0] ?? null;
      const finalScore = blendScore(it.fit, best);
      return { p, it, routes, best, finalScore };
    });
    rows.sort((a, b) => b.finalScore - a.finalScore || b.it.fit - a.it.fit);

    const shown = rows.filter((x) => x.it.fit >= MIN_FIT_TO_SHOW).slice(0, RESULTS_PER_QUERY);
    const results: ResultRow[] = shown.map((x, i) => ({
      rank: i + 1,
      id: x.p.id,
      name: x.p.name,
      linkedin: x.p.id.startsWith('linkedin.com/') ? `https://www.${x.p.id}` : null,
      isGroupMember: x.p.isOwner,
      role: [x.p.title, x.p.company].filter(Boolean).join(' @ ') || 'unknown',
      headline: x.p.headline,
      location: x.p.locationRaw,
      fit: x.it.fit,
      match: x.it.match,
      reason: x.it.reason,
      evidence: x.it.evidence,
      evidenceVerified: x.it.verified,
      concerns: x.it.concerns,
      finalScore: x.finalScore,
      bestRoute: x.best,
      runnerUp: x.routes[1] ?? null,
      dataNotes: dataNotes(x.p),
    }));

    return {
      query,
      parsed: {
        company: parsed.company?.name ?? null,
        cities: parsed.cities,
        dach: parsed.dach,
        recentFromYear: parsed.recentFromYear,
        terms: parsed.terms.filter((t) => t.weight >= 1).map((t) => t.term),
      },
      funnel: {
        people: r.totalPeople,
        afterCompanyFilter: r.afterFilter,
        sentToRerank: r.candidates.length,
        sentAll: r.sentAll,
      },
      rerank: { source: rr.items[0]?.source ?? 'template', model: rr.model, cached: rr.cached, usage: rr.usage, warning: rr.warning },
      results,
    };
  }
}

/** FIT_WEIGHT * fit + (1 - FIT_WEIGHT) * route. A group member's "self" route counts as a neutral value, not 100. */
export function blendScore(fit: number, route: Route | null): number {
  const routeScore = !route ? 0 : route.strength === 'self' ? SELF_ROUTE_RANK_SCORE : route.score;
  return Math.round(FIT_WEIGHT * fit + (1 - FIT_WEIGHT) * routeScore);
}

/** Builds the data caveats shown for a person, e.g. sources disagree on their job or they are not on LinkedIn. */
function dataNotes(p: Person): string[] {
  const notes: string[] = [];
  const csv = majorityRole(p);
  if (p.conflicts.length) notes.push('sources disagree on current role: ' + p.conflicts[p.conflicts.length - 1]);
  if (p.enrichmentSuspect) notes.push('enrichment is dated after today, current role taken from CSV');
  if (!p.enriched && !p.isOwner && csv) notes.push('no enrichment profile: only CSV company and title known');
  if (p.id.startsWith('google:')) notes.push('not on LinkedIn: from Tom\'s phone contacts');
  return notes;
}
