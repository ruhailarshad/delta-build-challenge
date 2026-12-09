import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AS_OF, RERANK_MODEL } from '../config.js';
import { majorityRole } from '../ingest/merge.js';
import type { Person } from '../types.js';
import type { Candidate } from './retrieve.js';
import { evidenceVerified, profileBlob } from './text.js';

export interface RerankItem {
  id: string;
  fit: number;
  match: 'strong' | 'partial' | 'weak';
  reason: string;
  evidence: string;
  concerns: string;
  /** evidence quote was found verbatim in the profile */
  verified: boolean;
  source: 'llm' | 'template';
}

export interface RerankOutput {
  items: RerankItem[];
  model: string | null;
  cached: boolean;
  usage: { prompt: number; completion: number } | null;
  warning: string | null;
}

const SYSTEM = `You rank people from a small private network against a request. Judge ONLY from the profile text you are given. Today is ${AS_OF}.

Scoring (fit, integer 0-100):
- 85-100: explicit evidence for every key requirement in the request.
- 60-84: strong on most requirements, one minor gap or soft evidence.
- 30-59: partial or adjacent (right area, wrong seniority, wrong sector, wrong place, or not recent enough).
- 0-29: no real evidence.

Rules:
- Every hard requirement in the request (place, seniority, sector, stage, time window, company, skills) must be evidenced in the text. Missing evidence lowers the score. Never assume.
- Profiles can contradict themselves (headline/about versus the experience list, or the CSV role versus the enrichment role). Trust explicit statements in headline and about for expertise, say what conflicts in "concerns", and do not invent.
- Generic boilerplate about ("Passionate about scalable architecture ...") is weak evidence of seniority or advice-giving.
- "evidence" must be a short snippet (max 20 words) copied EXACTLY from the candidate's profile text. If nothing supports the fit, use an empty string.
- "reason": max 35 words, specific, plain language, no hype. Say why this person fits, or why not.
- "concerns": max 20 words, or an empty string.
- Return one entry for every candidate id.`;

const SCHEMA = {
  name: 'ranking',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['results'],
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'fit', 'match', 'reason', 'evidence', 'concerns'],
          properties: {
            id: { type: 'integer' },
            fit: { type: 'integer' },
            match: { type: 'string', enum: ['strong', 'partial', 'weak'] },
            reason: { type: 'string' },
            evidence: { type: 'string' },
            concerns: { type: 'string' },
          },
        },
      },
    },
  },
};

export function card(i: number, c: Candidate, companyName: string | null): string {
  const p = c.person;
  const csv = majorityRole(p);
  const lines = [`[${i}] ${p.name}`];
  lines.push(`Current role: ${p.title || '?'} @ ${p.company || '?'} (source: ${p.roleSource})`);
  if (csv && (csv.company !== p.company || csv.title !== p.title)) lines.push(`CSV role (other source): ${csv.title} @ ${csv.company}`);
  if (p.headline) lines.push(`Headline: ${p.headline}`);
  if (p.locationRaw) lines.push(`Location: ${p.locationRaw}`);
  if (p.about) lines.push(`About: ${p.about}`);
  if (p.experience.length)
    lines.push(
      'Experience: ' +
        p.experience
          .slice(0, 6)
          .map((e) => `${e.title} @ ${e.company} (${e.start ?? '?'} to ${e.end ?? 'now'})`)
          .join('; '),
    );
  if (p.skills.length) lines.push(`Skills: ${p.skills.join(', ')}`);
  if (companyName && c.company) lines.push(`${companyName}: ${c.company === 'current' ? 'works there now' : 'worked there in the past'}`);
  return lines.join('\n');
}

function key(model: string, system: string, user: string): string {
  return createHash('sha256').update(`${model}\n${system}\n${user}`).digest('hex').slice(0, 32);
}

/** Template fallback (no key, or API failure): keyword score and a snippet. No invented claims. */
export function templateRerank(candidates: Candidate[], warning: string | null): RerankOutput {
  const items = candidates.map((c) => {
    const p = c.person;
    const snippet = (p.headline || p.about || `${p.title} @ ${p.company}`).slice(0, 120);
    return {
      id: p.id,
      fit: Math.round(Math.min(1, c.score) * 80),
      match: c.score > 0.6 ? ('strong' as const) : c.score > 0.3 ? ('partial' as const) : ('weak' as const),
      reason: `Keyword match${c.boosts.length ? ` (${c.boosts.join(', ')})` : ''}: "${snippet}"`,
      evidence: snippet,
      concerns: '',
      verified: true,
      source: 'template' as const,
    };
  });
  return { items, model: null, cached: false, usage: null, warning };
}

export async function llmRerank(
  request: string,
  candidates: Candidate[],
  companyName: string | null,
  cacheDir: string,
): Promise<RerankOutput> {
  const user = `Request: ${request}\n\nCandidates (${candidates.length}):\n\n${candidates.map((c, i) => card(i, c, companyName)).join('\n\n')}`;
  const cachePath = join(cacheDir, `${key(RERANK_MODEL, SYSTEM, user)}.json`);
  let body: { results: { id: number; fit: number; match: RerankItem['match']; reason: string; evidence: string; concerns: string }[] };
  let usage: RerankOutput['usage'] = null;
  let cached = false;

  if (existsSync(cachePath)) {
    const c = JSON.parse(readFileSync(cachePath, 'utf8'));
    body = c.body;
    usage = c.usage;
    cached = true;
  } else {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return templateRerank(candidates, 'OPENAI_API_KEY not set: used keyword fallback');
    let res: Response;
    try {
      res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: RERANK_MODEL,
          temperature: 0,
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_schema', json_schema: SCHEMA },
        }),
      });
    } catch (e) {
      return templateRerank(candidates, `OpenAI request failed (${(e as Error).message}): used keyword fallback`);
    }
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      return templateRerank(candidates, `OpenAI HTTP ${res.status}: ${text}: used keyword fallback`);
    }
    const json = (await res.json()) as {
      choices: { message: { content: string } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    body = JSON.parse(json.choices[0].message.content);
    usage = json.usage ? { prompt: json.usage.prompt_tokens, completion: json.usage.completion_tokens } : null;
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ model: RERANK_MODEL, usage, body }, null, 1));
  }

  // --- guardrails: every candidate answered once, scores clamped, evidence must exist in the profile
  const byIdx = new Map(body.results.map((r) => [r.id, r]));
  const items: RerankItem[] = candidates.map((c, i) => {
    const r = byIdx.get(i);
    if (!r) return { ...templateRerank([c], null).items[0], fit: 0, reason: 'Not scored by the model.', verified: false };
    let fit = Math.max(0, Math.min(100, Math.round(r.fit)));
    const ev = (r.evidence ?? '').trim();
    const verified = ev.length === 0 ? fit < 30 : evidenceVerified(ev, profileBlob(c.person));
    if (!verified) fit = Math.min(fit, 50); // a fit claim without checkable evidence cannot rank high
    return { id: c.person.id, fit, match: r.match, reason: r.reason, evidence: r.evidence, concerns: r.concerns, verified, source: 'llm' as const };
  });
  return { items, model: RERANK_MODEL, cached, usage, warning: null };
}

export type { Person };
