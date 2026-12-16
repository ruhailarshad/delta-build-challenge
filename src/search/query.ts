import { foldCompany, isDach } from '../ingest/normalize.js';
import type { Person } from '../types.js';
import type { QueryTerm } from './bm25.js';
import { stem, tokenize } from './text.js';

export interface ParsedQuery {
  raw: string;
  terms: QueryTerm[];
  /** the only HARD filter: a company named in the request (case-sensitive, matches a company in the data) */
  company: { name: string; fold: string } | null;
  /** soft boosts */
  cities: string[];
  dach: boolean;
  /** "last two years" -> first calendar year that counts as recent (e.g. 2025 when today is 2026-12) */
  recentFromYear: number | null;
}

/**
 * Small synonym table, keyed by stemmed query token. Expanded terms get a lower weight than the user's own words.
 * This only widens recall for BM25; the LLM rerank decides actual fit.
 */
const SYNONYMS: Record<string, string[]> = {
  angel: ['investor', 'cheque', 'invest', 'investment', 'business_angel', 'angel_invest'],
  backed: ['invest', 'investment', 'cheque', 'portfolio', 'angel'],
  investor: ['angel', 'invest', 'vc', 'cheque'],
  scaled: ['grew', 'built', 'growth', 'head'],
  sale: ['revenue', 'gtm', 'go_to_market', 'cro', 'account'],
  cfo: ['finance', 'financial', 'interim', 'part_time', 'fractional', 'financing'],
  fractional: ['part_time', 'interim', 'advisory', 'freelance'],
  fundraising: ['financing', 'raise', 'round', 'cap_table', 'vsop'],
  backend: ['back_end', 'server', 'api', 'python', 'java', 'go'],
  senior: ['staff', 'lead', 'principal'],
  engineer: ['developer', 'software'],
  postgres: ['postgresql', 'sql', 'database'],
  open: ['looking', 'available', 'exploring', 'new_role'],
  logistic: ['supply_chain', 'fulfilment', 'fulfillment', 'warehouse', 'delivery', 'shipping', 'operation'],
  supply: ['logistic', 'procurement', 'fulfilment', 'warehouse'],
  climate: ['cleantech', 'energy', 'green', 'carbon', 'battery', 'sustainability', 'renewable', 'solar'],
  raised: ['seed', 'funding', 'round', 'led_by', 'financing', 'closed'],
  seed: ['raised', 'funding', 'round', 'pre_seed'],
  founder: ['ceo', 'co_founder', 'cofounder'],
  gmbh: ['german', 'germany', 'notary'],
  advise: ['advisor', 'advisory', 'mentor', 'adviser'],
  advisor: ['advise', 'advisory', 'mentor'],
};

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 };

const NON_COMPANIES = new Set(['self-employed', 'freelance', 'stealth', 'remote']);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Reads the request text into a company filter, city / DACH / recent-years signals and weighted search words. */
export function parseQuery(raw: string, people: Person[], asOf: string): ParsedQuery {
  // --- company (hard filter): exact, case-insensitive match against companies that exist in the data
  const names = new Set<string>();
  for (const p of people) {
    if (p.company) names.add(p.company);
    for (const e of p.experience) if (e.company) names.add(e.company);
    for (const s of p.snapshots) if (s.company) names.add(s.company);
  }
  let company: ParsedQuery['company'] = null;
  for (const n of [...names].sort((a, b) => b.length - a.length)) {
    if (n.length < 3 || NON_COMPANIES.has(n.toLowerCase())) continue;
    if (new RegExp(`(?<![\\p{L}\\d])${escapeRe(n)}(?![\\p{L}\\d])`, 'iu').test(raw)) {
      company = { name: n, fold: foldCompany(n) };
      break;
    }
  }

  // --- soft signals
  const cities = [...new Set(people.map((p) => p.city).filter((c): c is string => !!c))].filter((c) =>
    new RegExp(`(?<![\\p{L}])${escapeRe(c)}(?![\\p{L}])`, 'iu').test(raw),
  );
  const dach = /\bDACH\b/i.test(raw);
  const m = raw.match(/(?:last|past)\s+(\w+)\s+years?/i);
  const n = m ? NUMBER_WORDS[m[1].toLowerCase()] : undefined;
  const recentFromYear = n ? Number(asOf.slice(0, 4)) - n + 1 : null;

  // --- terms: the company, cities and DACH are handled separately; everything else is scored
  const skip = new Set<string>([...cities, ...(company ? tokenize(company.name) : [])].flatMap((x) => tokenize(x)));
  const base = tokenize(raw).filter((t) => !skip.has(t));
  const terms = new Map<string, number>();
  const add = (t: string, w: number) => terms.set(t, Math.max(terms.get(t) ?? 0, w));
  for (const t of base) add(t, 1);
  for (let i = 0; i < base.length - 1; i++) add(`${base[i]}_${base[i + 1]}`, 1.5);
  for (const t of base) for (const s of SYNONYMS[t] ?? []) add(s.includes('_') ? s : stem(s), 0.4);
  return {
    raw,
    terms: [...terms].map(([term, weight]) => ({ term, weight })),
    company,
    cities,
    dach,
    recentFromYear,
  };
}

/** True if the person is in Germany, Austria or Switzerland. */
export function inDach(p: Person): boolean {
  return isDach(p.country);
}
