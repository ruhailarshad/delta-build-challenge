import { foldName } from '../ingest/normalize.js';
import { majorityRole } from '../ingest/merge.js';
import type { Person } from '../types.js';

export const STOPWORDS = new Set(
  (
    'a an and are as at be been by can could do for from has have how i in into is it its me might my of on or our ' +
    'that the their them there they this to us we what when where which who whom will with would you your someone ' +
    'anyone people person who has have had new last years year past also any some one more most than very ' +
    'introduce introduction know experience working work'
  ).split(' '),
);

/** Lowercase, ascii-folded word tokens with a light plural stem. Keeps digits (b2b, n26). */
export function tokenize(s: string): string[] {
  const folded = foldWords(s);
  return folded
    .split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

/** Like foldName but keeps digits. */
function foldWords(s: string): string {
  return s
    .replace(/ł/gi, 'l')
    .replace(/ø/gi, 'o')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Cuts a plural ending so "companies" and "company" match. */
export function stem(t: string): string {
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

export interface Field {
  name: string;
  weight: number;
  text: string;
}

/** The weighted text fields BM25 searches. Both CSV and enrichment views of a person are indexed. */
export function fieldsOf(p: Person): Field[] {
  const csv = majorityRole(p);
  const exp = p.experience.map((e) => `${e.title} ${e.company}`).join(' . ');
  return [
    { name: 'headline', weight: 3, text: p.headline ?? '' },
    { name: 'role', weight: 2.5, text: `${p.title} ${p.company} ${csv ? `${csv.title} ${csv.company}` : ''}` },
    { name: 'about', weight: 2, text: p.about ?? '' },
    { name: 'experience', weight: 1, text: exp },
    { name: 'skills', weight: 1.5, text: p.skills.join(' ') },
    { name: 'education', weight: 0.3, text: p.education.join(' ') },
    { name: 'location', weight: 0.5, text: `${p.city ?? ''} ${p.country ?? ''}` },
  ];
}

/** Everything we know about a person as one lowercase blob, used to verify LLM evidence quotes. */
export function profileBlob(p: Person): string {
  const csv = majorityRole(p);
  return norm(
    [
      p.name,
      p.headline,
      p.about,
      p.title,
      p.company,
      csv ? `${csv.title} ${csv.company}` : '',
      `${p.title} @ ${p.company}`,
      csv ? `${csv.title} @ ${csv.company}` : '',
      // same formats the LLM sees on the candidate card, so quoting a card line still verifies
      ...p.experience.map((e) => `${e.title} @ ${e.company} (${e.start ?? '?'} to ${e.end ?? 'now'}) ${e.title} ${e.company} ${e.location ?? ''}`),
      ...p.skills,
      p.skills.length ? `Skills: ${p.skills.join(', ')}` : '', // same format as the candidate card
      ...p.education,
      p.locationRaw,
    ]
      .filter(Boolean)
      .join(' \n '),
  );
}

/**
 * An evidence quote is verified when every piece of it exists verbatim in the profile.
 * The model often joins two snippets with ";" or "|" or "...", so each piece is checked on its own.
 */
export function evidenceVerified(evidence: string, blob: string): boolean {
  const parts = evidence
    .split(/[;|…]|\.\.\.|\.\s+|\.$/)
    .map((x) => norm(x).replace(/^[\s.,"'-]+|[\s.,"'-]+$/g, ''))
    .filter((x) => x.length >= 3);
  if (parts.length > 0 && parts.every((x) => blob.includes(x))) return true;
  // The model sometimes joins the end of one field to the start of the next with no separator.
  // Accept if at least 90% of the quote's three-word runs exist in the profile (a join breaks only ~2).
  const grams = (s: string) => {
    const w = norm(s).match(/[\p{L}\p{N}€°]+/gu) ?? [];
    return w.length < 3 ? [] : w.slice(0, -2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  };
  const have = new Set(grams(blob));
  const want = grams(evidence);
  return want.length >= 8 && want.filter((g) => have.has(g)).length / want.length >= 0.9;
}

/** Normalise for substring checks: lowercase, collapse whitespace and quote variants. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”„"]/g, '"')
    .replace(/[‘’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export { foldName };
