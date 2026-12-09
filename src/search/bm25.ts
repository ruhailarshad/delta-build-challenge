import type { Person } from '../types.js';
import { fieldsOf, tokenize } from './text.js';

export interface QueryTerm {
  term: string;
  weight: number;
}

interface Doc {
  tf: Map<string, number>;
  len: number;
}

const K1 = 1.2;
const B = 0.75;

/** Unigrams plus adjacent bigrams ("supply_chain"), so phrases beat scattered words. */
function termsOf(tokens: string[]): string[] {
  const out = [...tokens];
  for (let i = 0; i < tokens.length - 1; i++) out.push(`${tokens[i]}_${tokens[i + 1]}`);
  return out;
}

/** BM25F-style index: term frequency is the weighted sum over fields. */
export class Bm25Index {
  private docs: Doc[] = [];
  private df = new Map<string, number>();
  private avgLen = 1;

  constructor(private people: Person[]) {
    let total = 0;
    for (const p of people) {
      const tf = new Map<string, number>();
      let len = 0;
      for (const f of fieldsOf(p)) {
        const terms = termsOf(tokenize(f.text));
        len += terms.length * f.weight;
        for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + f.weight);
      }
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.docs.push({ tf, len });
      total += len;
    }
    this.avgLen = total / Math.max(1, people.length);
  }

  /** Raw BM25 score per person index (same order as the constructor input). */
  score(query: QueryTerm[]): number[] {
    const n = this.docs.length;
    return this.docs.map((d) => {
      let s = 0;
      for (const { term, weight } of query) {
        const f = d.tf.get(term);
        if (!f) continue;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        s += weight * idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / this.avgLen)));
      }
      return s;
    });
  }
}

export { termsOf };
