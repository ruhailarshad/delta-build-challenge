import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AS_OF, RESULTS_PER_QUERY } from './config.js';
import { QUERIES } from './queries.js';
import { Searcher, type QueryResult } from './search/index.js';
import type { Person } from './types.js';

/** node's loadEnvFile sets process.env without printing anything; the key value is never read here. */
function loadEnv() {
  try {
    process.loadEnvFile('.env');
  } catch {
    /* no .env: LLM step falls back to keywords */
  }
}

export function toMarkdown(all: QueryResult[]): string {
  const out: string[] = [`# Results for the six requests`, '', `Data as of ${AS_OF}. Fit = how well the profile matches the request (0-100). Route = how well a group member knows the person (0-100).`, ''];
  all.forEach((q, n) => {
    out.push(`## ${n + 1}. ${q.query}`, '');
    const f = q.funnel;
    out.push(
      `_Funnel: ${f.people} people -> ${f.afterCompanyFilter} after company filter${q.parsed.company ? ` (${q.parsed.company})` : ' (none named)'} -> ${f.sentToRerank} reranked by ${q.rerank.source === 'llm' ? q.rerank.model : 'keyword fallback'}${q.rerank.cached ? ' (cached)' : ''}._`,
      '',
    );
    if (q.rerank.warning) out.push(`> Warning: ${q.rerank.warning}`, '');
    q.results.forEach((r) => {
      const br = r.bestRoute;
      out.push(`**${r.rank}. ${r.name}**${r.isGroupMember ? ' (group member)' : ''}: ${r.role}${r.location ? `, ${r.location}` : ''}`);
      out.push(`- Fit ${r.fit}/100 (${r.match}), overall ${r.finalScore}. ${r.reason}`);
      if (r.evidence) out.push(`- Evidence${r.evidenceVerified ? '' : ' (UNVERIFIED)'}: "${r.evidence}"`);
      if (r.concerns) out.push(`- Concern: ${r.concerns}`);
      if (br) {
        out.push(`- Best route: **${br.ownerName}** (${br.strength}, ${br.score}/100): ${br.signals.slice(0, 3).join('; ')}`);
        if (r.runnerUp) out.push(`- Also: ${r.runnerUp.ownerName} (${r.runnerUp.strength}, ${r.runnerUp.score}/100)`);
      }
      for (const d of r.dataNotes) out.push(`- Data note: ${d}`);
      out.push('');
    });
    if (!q.results.length) out.push('_No result reached the minimum fit._', '');
  });
  return out.join('\n');
}

async function main() {
  loadEnv();
  const noLlm = process.argv.includes('--no-llm');
  const root = resolve('.');
  const peoplePath = join(root, 'out', 'people.json');
  if (!existsSync(peoplePath)) throw new Error('out/people.json missing: run `npm run ingest` first');
  const people = JSON.parse(readFileSync(peoplePath, 'utf8')) as Person[];
  const searcher = new Searcher(people);
  const cacheDir = join(root, 'out', 'cache');
  mkdirSync(cacheDir, { recursive: true });

  const only = process.argv.find((a) => /^--q=\d+$/.test(a));
  const queries = only ? [QUERIES[Number(only.slice(4)) - 1]] : QUERIES;

  const all: QueryResult[] = [];
  let tokensIn = 0;
  let tokensOut = 0;
  for (const q of queries) {
    const r = await searcher.search(q, { llm: !noLlm, cacheDir });
    all.push(r);
    tokensIn += r.rerank.usage?.prompt ?? 0;
    tokensOut += r.rerank.usage?.completion ?? 0;
    console.log(`\n${q}`);
    console.log(`  filter: ${r.parsed.company ?? 'none'} | cities: ${r.parsed.cities.join(',') || '-'} | sent ${r.funnel.sentToRerank}/${r.funnel.people} | ${r.rerank.source}${r.rerank.cached ? ' (cached)' : ''}${r.rerank.warning ? ' | ' + r.rerank.warning : ''}`);
    r.results.slice(0, RESULTS_PER_QUERY).forEach((x) =>
      console.log(`  ${x.rank}. ${x.name.padEnd(22)} fit ${String(x.fit).padStart(3)} route ${String(x.bestRoute?.score ?? 0).padStart(3)} via ${x.bestRoute?.ownerName ?? '-'} | ${x.role}`),
    );
  }
  if (tokensIn) console.log(`\nOpenAI tokens this run: ${tokensIn} in / ${tokensOut} out (cached calls cost nothing)`);

  const suffix = noLlm ? '.keyword' : '';
  const jsonPath = join(root, `results${suffix}.json`);
  let out = all;
  if (only) {
    // --q=N re-runs one request and replaces just its entry, leaving the other five as they were
    if (!existsSync(jsonPath)) throw new Error(`${jsonPath} missing: run all six once first`);
    out = JSON.parse(readFileSync(jsonPath, 'utf8')) as QueryResult[];
    out[Number(only.slice(4)) - 1] = all[0];
  }
  writeFileSync(jsonPath, JSON.stringify(out, null, 1));
  writeFileSync(join(root, `results${suffix}.md`), toMarkdown(out));
  console.log(`\nWrote results${suffix}.json and results${suffix}.md${only ? ` (request ${only.slice(4)} only)` : ''}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
