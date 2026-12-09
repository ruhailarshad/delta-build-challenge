/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += c;
      continue;
    }
    if (c === '"') inQuotes = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * Turn CSV text into objects keyed by header.
 * `headerStartsWith` skips preamble lines (LinkedIn Connections.csv starts with a "Notes:" paragraph).
 */
export function parseTable(text: string, headerStartsWith?: string): Record<string, string>[] {
  const rows = parseCsv(text);
  let h = 0;
  if (headerStartsWith) {
    h = rows.findIndex((r) => (r[0] ?? '').trim() === headerStartsWith);
    if (h < 0) throw new Error(`header starting with "${headerStartsWith}" not found`);
  }
  const header = rows[h].map((x) => x.trim());
  const out: Record<string, string>[] = [];
  for (const r of rows.slice(h + 1)) {
    if (r.length === 1 && r[0].trim() === '') continue; // blank line
    const o: Record<string, string> = {};
    header.forEach((k, i) => (o[k] = (r[i] ?? '').trim()));
    out.push(o);
  }
  return out;
}
