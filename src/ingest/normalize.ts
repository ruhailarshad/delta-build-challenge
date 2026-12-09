const EMOJI = /[\p{Extended_Pictographic}‍️]/gu;
const CREDENTIAL = /,?\s*\b(MBA|PhD|MSc|BSc|CFA|PMP)\b\.?\s*$/i;
const HONORIFIC = /^(dr|prof)\.?\s+/i;
const PARTICLE = /^(.*),\s*(van|von|de|der|den|di|da|el|al)$/i;

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/** linkedin.com/in/<slug>, lowercase, no scheme, www, query or trailing slash. '' if not a profile URL. */
export function normalizeUrl(raw: string | null | undefined): string {
  let u = (raw ?? '').trim().toLowerCase();
  if (!u) return '';
  u = u.replace(/^https?:\/\//, '').replace(/^www\./, '');
  u = u.split(/[?#]/)[0].replace(/\/+$/, '');
  u = u.replace(/^[a-z]{2,3}\.linkedin\.com/, 'linkedin.com');
  try {
    u = decodeURIComponent(u);
  } catch {
    /* keep as is */
  }
  return u.startsWith('linkedin.com/in/') && u.length > 'linkedin.com/in/'.length ? u : '';
}

export function stripEmoji(s: string): string {
  return s.replace(EMOJI, '').replace(/\s+/g, ' ').trim();
}

function titleCase(s: string): string {
  return s
    .toLocaleLowerCase()
    .split(/([\s\-'’])/)
    .map((p) => (p.length ? p[0].toLocaleUpperCase() + p.slice(1) : p))
    .join('');
}

function isAllUpper(s: string): boolean {
  return s.length > 1 && s === s.toLocaleUpperCase() && s !== s.toLocaleLowerCase();
}
function isAllLower(s: string): boolean {
  return s.length > 1 && s === s.toLocaleLowerCase() && s !== s.toLocaleUpperCase();
}

/** Display name: no emoji, no ", MBA", ALL-CAPS first names fixed, "Name, van" -> "van Name". */
export function cleanName(first: string, last: string): string {
  let f = stripEmoji(first ?? '').replace(HONORIFIC, '').replace(CREDENTIAL, '').trim();
  let l = stripEmoji(last ?? '').replace(CREDENTIAL, '').trim();
  const m = l.match(PARTICLE);
  if (m) l = `${m[2].toLowerCase()} ${m[1]}`;
  if (isAllUpper(f) || isAllLower(f)) f = titleCase(f);
  if (isAllUpper(l)) l = titleCase(l);
  return `${f} ${l}`.replace(/\s+/g, ' ').trim();
}

/** Comparison key for names: ascii-folded, lowercase letters only. */
export function foldName(s: string): string {
  return s
    .replace(/ł/gi, 'l')
    .replace(/ø/gi, 'o')
    .replace(/đ/gi, 'd')
    .replace(/ı/g, 'i')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

/** Company comparison key: lowercase, no legal suffix or punctuation. */
export function foldCompany(s: string | null | undefined): string {
  return (s ?? '')
    .toLowerCase()
    .replace(/\b(gmbh|se|ag|inc|ltd|llc|co|kg|ug|b\.v\.|bv)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface ParsedLocation {
  city: string | null;
  country: string | null;
  raw: string | null;
}

const CITY_COUNTRY: Record<string, string> = { berlin: 'Germany' };

/** "Berlin, Germany" and "Berlin Metropolitan Area" both -> city Berlin. */
export function parseLocation(raw: string | null | undefined): ParsedLocation {
  const r = (raw ?? '').trim();
  if (!r) return { city: null, country: null, raw: null };
  if (/^remote$/i.test(r)) return { city: null, country: null, raw: r };
  const parts = r.split(',').map((x) => x.trim());
  let city = parts[0].replace(/\s+(Metropolitan Area|Area)$/i, '').replace(/^Greater\s+/i, '');
  const country = parts.length > 1 ? parts[parts.length - 1] : CITY_COUNTRY[city.toLowerCase()] ?? null;
  return { city: city || null, country, raw: r };
}

export function isDach(country: string | null): boolean {
  return country === 'Germany' || country === 'Austria' || country === 'Switzerland';
}

/** "Nov 2019" -> "2019-11" */
export function parseMonthYear(s: string | null | undefined): string | null {
  const m = (s ?? '').trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
  if (!m) return null;
  const mm = MONTHS[m[1].toLowerCase()];
  return mm ? `${m[2]}-${mm}` : null;
}

/** "15 Dec 2024" -> "2024-12-15" */
export function parseConnectedOn(s: string | null | undefined): string | null {
  const m = (s ?? '').trim().match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/);
  if (!m) return null;
  const mm = MONTHS[m[2].toLowerCase()];
  return mm ? `${m[3]}-${mm}-${m[1].padStart(2, '0')}` : null;
}

/** "2026-11-23 08:32:00 UTC" -> ISO string */
export function parseMessageDate(s: string | null | undefined): string | null {
  const m = (s ?? '').trim().match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}Z` : null;
}
