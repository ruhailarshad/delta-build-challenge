import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OWNERS } from '../types.js';
import { parseTable } from './csv.js';
import { buildPeople, type EnrichmentRow, type OwnerInput } from './merge.js';

import { AS_OF } from '../config.js';

/** Reads a file from disk and returns its text. */
function read(path: string): string {
  return readFileSync(path, 'utf8');
}

/** Reads every raw file in the data folder (4 exports, Tom's contacts, enrichment) into the input that buildPeople expects. */
export function loadInput(dataDir: string) {
  const owners: OwnerInput[] = OWNERS.map((def) => {
    const dir = join(dataDir, def.dir);
    const profile = parseTable(read(join(dir, 'Profile.csv')))[0] ?? null;
    return {
      def,
      connections: parseTable(read(join(dir, 'Connections.csv')), 'First Name'),
      messages: parseTable(read(join(dir, 'messages.csv'))),
      profile,
      positions: parseTable(read(join(dir, 'Positions.csv'))),
    };
  });
  const googlePath = join(dataDir, 'tom_okafor_linkedin_export', 'google_contacts.csv');
  const google = existsSync(googlePath) ? parseTable(read(googlePath)) : [];
  const enrichment = read(join(dataDir, 'enrichment', 'public_profiles.jsonl'))
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as EnrichmentRow);
  return { owners, google, enrichment, asOf: AS_OF };
}

/** Wraps a value in quotes when it contains a comma, quote or line break, so it stays one cell in the CSV. */
function csvEscape(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Runs the ingest: loads the raw data, merges it, and writes people.json, merge_log.csv and quality.json to the out folder. */
function main() {
  const dataDir = resolve(process.argv[2] ?? 'data');
  const outDir = resolve(process.argv[3] ?? 'out');
  mkdirSync(outDir, { recursive: true });

  const { people, log, stats } = buildPeople(loadInput(dataDir));

  writeFileSync(join(outDir, 'people.json'), JSON.stringify(people, null, 1));
  writeFileSync(
    join(outDir, 'merge_log.csv'),
    ['type,owner,id,detail', ...log.map((l) => [l.type, l.owner, l.id, l.detail].map(csvEscape).join(','))].join('\n'),
  );
  writeFileSync(join(outDir, 'quality.json'), JSON.stringify({ asOf: AS_OF, ...stats }, null, 2));

  console.log(`Ingest done (as of ${AS_OF}) -> ${outDir}`);
  for (const [k, v] of Object.entries(stats)) console.log(`  ${k.padEnd(28)} ${v}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
