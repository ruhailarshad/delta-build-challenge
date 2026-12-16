import {
  type Edge,
  type Experience,
  type LogEntry,
  type OwnerDef,
  type OwnerId,
  OWNERS,
  type Person,
} from '../types.js';
import {
  cleanName,
  foldCompany,
  foldName,
  normalizeUrl,
  parseConnectedOn,
  parseLocation,
  parseMessageDate,
  parseMonthYear,
  stripEmoji,
} from './normalize.js';

type Row = Record<string, string>;

export interface OwnerInput {
  def: OwnerDef;
  connections: Row[];
  messages: Row[];
  profile: Row | null;
  positions: Row[];
}

export interface EnrichmentRow {
  profile_url: string;
  full_name: string;
  headline: string | null;
  location: string | null;
  about: string | null;
  experience: { company?: string; title?: string; start?: string; end?: string; location?: string }[];
  education: { school?: string; degree?: string }[] | null;
  skills: string[];
  fetched_at: string;
}

export interface BuildInput {
  owners: OwnerInput[];
  google: Row[];
  enrichment: EnrichmentRow[];
  /** "today" for the data set; enrichment fetched after this is not trusted for the current role */
  asOf: string;
}

export interface BuildResult {
  people: Person[];
  log: LogEntry[];
  stats: Record<string, number>;
}

const ownerOrder = new Map<OwnerId, number>(OWNERS.map((o, i) => [o.id, i]));

/** Creates an empty person record with the given ID and name; every other field starts blank. */
function newPerson(id: string, name: string): Person {
  return {
    id,
    name,
    rawNames: [],
    isOwner: false,
    headline: null,
    company: '',
    title: '',
    roleSource: 'none',
    city: null,
    country: null,
    locationRaw: null,
    about: null,
    experience: [],
    education: [],
    skills: [],
    enriched: false,
    enrichmentSuspect: false,
    enrichedAt: null,
    email: null,
    snapshots: [],
    conflicts: [],
    edges: [],
  };
}

/** Returns the link between this person and one group member, creating an empty one if it does not exist yet. */
function getEdge(p: Person, owner: OwnerId): Edge {
  let e = p.edges.find((x) => x.owner === owner);
  if (!e) {
    e = {
      owner,
      connectedOn: null,
      messages: { total: 0, sent: 0, received: 0, conversations: 0, firstAt: null, lastAt: null },
      google: null,
    };
    p.edges.push(e);
  }
  return e;
}

/** Most common (company, title) among owner snapshots; ties go to the most recently connected owner. */
export function majorityRole(p: Person): { company: string; title: string } | null {
  const groups = new Map<string, { company: string; title: string; n: number; latest: string }>();
  for (const s of p.snapshots) {
    if (!s.company && !s.title) continue;
    const key = `${foldCompany(s.company)}|${s.title.toLowerCase()}`;
    const g = groups.get(key) ?? { company: s.company, title: s.title, n: 0, latest: '' };
    g.n++;
    const conn = p.edges.find((e) => e.owner === s.owner)?.connectedOn ?? '';
    if (conn > g.latest) g.latest = conn;
    groups.set(key, g);
  }
  const best = [...groups.values()].sort((a, b) => b.n - a.n || b.latest.localeCompare(a.latest))[0];
  return best ? { company: best.company, title: best.title } : null;
}

/** Picks the current job from a job list: the one with no end date, or the latest-started if there are several. */
function currentExperience(exp: Experience[]): Experience | null {
  const cur = exp.filter((e) => e.end === null);
  if (!cur.length) return null;
  return cur.sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''))[0];
}

/** Converts the enrichment file's job list into our Experience shape, with dates like "Nov 2019" turned into "2019-11". */
function toExperience(rows: EnrichmentRow['experience']): Experience[] {
  return rows.map((e) => ({
    company: (e.company ?? '').trim(),
    title: (e.title ?? '').trim(),
    start: parseMonthYear(e.start),
    end: parseMonthYear(e.end),
    location: e.location?.trim() || null,
  }));
}

/** Merges all raw files into one cleaned record per person, plus a log of every decision and a set of counts. */
export function buildPeople(input: BuildInput): BuildResult {
  const log: LogEntry[] = [];
  const stats: Record<string, number> = {};
  const bump = (k: string, n = 1) => (stats[k] = (stats[k] ?? 0) + n);
  const people = new Map<string, Person>();

  // 1. connections ---------------------------------------------------------
  // - Skip rows with no usable URL (junk) and repeats within one export (duplicates)
  // - Same cleaned URL in another export = same person, so one record
  // - Save the name as written, the company and title as written, the email, and the connection date
  for (const o of input.owners) {
    const seen = new Set<string>();
    for (const row of o.connections) {
      bump('connection_rows');
      const raw = `${row['First Name']} ${row['Last Name']}`.trim();
      const id = normalizeUrl(row['URL']);
      if (!id) {
        bump('dropped_junk');
        log.push({ type: 'dropped_junk', owner: o.def.id, id: '', detail: `no usable URL: "${raw}"` });
        continue;
      }
      if (seen.has(id)) {
        bump('dropped_duplicate');
        log.push({ type: 'dropped_duplicate', owner: o.def.id, id, detail: raw });
        continue;
      }
      seen.add(id);
      const p = people.get(id) ?? newPerson(id, cleanName(row['First Name'], row['Last Name']));
      people.set(id, p);
      if (!p.rawNames.includes(raw)) p.rawNames.push(raw);
      p.snapshots.push({ owner: o.def.id, company: row['Company'] ?? '', title: row['Position'] ?? '' });
      if (row['Email Address'] && !p.email) p.email = row['Email Address'].toLowerCase();
      getEdge(p, o.def.id).connectedOn = parseConnectedOn(row['Connected On']);
    }
  }

  // 2. owners as people ---------------------------------------------------
  // - The 4 group members are added as searchable people
  // - Data comes from their Profile.csv and Positions.csv
  // - Current job = the position with no end date
  for (const o of input.owners) {
    const p = newPerson(o.def.url, o.def.name);
    p.isOwner = true;
    p.rawNames.push(o.def.name);
    p.headline = o.profile?.['Headline'] || null;
    p.about = o.profile?.['Summary'] || null;
    const loc = parseLocation(o.profile?.['Geo Location']);
    Object.assign(p, { city: loc.city, country: loc.country, locationRaw: loc.raw });
    p.experience = o.positions.map((r) => ({
      company: r['Company Name'] ?? '',
      title: r['Title'] ?? '',
      start: parseMonthYear(r['Started On']),
      end: parseMonthYear(r['Finished On']),
      location: r['Location'] || null,
    }));
    const cur = currentExperience(p.experience);
    if (cur) {
      p.company = cur.company;
      p.title = cur.title;
      p.roleSource = 'profile';
    }
    p.enriched = false;
    people.set(p.id, p);
  }

  // 3. messages -> edge signals -------------------------------------------
  // - Find the other person in each message; skip group messages
  // - Count total, sent, received, conversations, first and last date
  // - Message text is never kept
  for (const o of input.owners) {
    const ownerFold = foldName(o.def.name);
    const convs = new Map<string, Set<string>>();
    for (const row of o.messages) {
      const sender = normalizeUrl(row['SENDER PROFILE URL']);
      const sentByOwner = sender === o.def.url || foldName(row['FROM'] ?? '') === ownerFold;
      const recipients = (row['RECIPIENT PROFILE URLS'] ?? '')
        // slugs may contain commas ("max-west-francië,-van-46"): split only where a new URL starts
        .split(/[;\s]+|,(?=\s*https?:)/)
        .map(normalizeUrl)
        .filter(Boolean);
      const others = sentByOwner ? recipients : [sender];
      if (others.length !== 1 || !others[0]) {
        bump('message_group_skipped');
        log.push({ type: 'message_group_skipped', owner: o.def.id, id: '', detail: row['CONVERSATION ID'] ?? '' });
        continue;
      }
      const id = others[0];
      if (id === o.def.url) continue;
      let p = people.get(id);
      if (!p) {
        p = newPerson(id, stripEmoji(sentByOwner ? row['TO'] : row['FROM']));
        people.set(id, p);
        bump('message_unknown_person');
        log.push({ type: 'message_unknown_person', owner: o.def.id, id, detail: p.name });
      }
      let e = p.edges.find((x) => x.owner === o.def.id);
      if (!e) {
        e = getEdge(p, o.def.id);
        bump('message_without_connection');
        log.push({ type: 'message_without_connection', owner: o.def.id, id, detail: p.name });
      }
      const at = parseMessageDate(row['DATE']);
      const m = e.messages;
      m.total++;
      if (sentByOwner) m.sent++;
      else m.received++;
      if (at) {
        if (!m.firstAt || at < m.firstAt) m.firstAt = at;
        if (!m.lastAt || at > m.lastAt) m.lastAt = at;
      }
      const key = `${o.def.id}|${id}`;
      const set = convs.get(key) ?? new Set<string>();
      set.add(row['CONVERSATION ID'] ?? '');
      convs.set(key, set);
      m.conversations = set.size;
      bump('messages_counted');
    }
  }

  // 4. enrichment ----------------------------------------------------------
  // - Add headline, about, experience, skills and location, matched by URL
  // - No enrichment, or dated after "today": use the CSV role
  // - Otherwise enrichment wins; if the employers differ, the headline decides
  // - Every disagreement is saved on the person and logged
  const enrichById = new Map(input.enrichment.map((j) => [normalizeUrl(j.profile_url), j]));
  for (const p of people.values()) {
    if (p.isOwner) continue;
    const j = enrichById.get(p.id);
    const csv = majorityRole(p);
    const companies = [...new Set(p.snapshots.map((s) => foldCompany(s.company)).filter(Boolean))];
    if (companies.length > 1) {
      bump('owners_disagree');
      p.conflicts.push(
        'owners disagree: ' + p.snapshots.map((s) => `${s.owner}=${s.company || '?'} (${s.title || '?'})`).join('; '),
      );
    }
    if (!j) {
      bump('enrichment_missing');
      if (csv) Object.assign(p, { company: csv.company, title: csv.title, roleSource: 'csv' as const });
      continue;
    }
    bump('enrichment_matched');
    p.enriched = true;
    p.enrichedAt = j.fetched_at;
    p.experience = toExperience(j.experience);
    p.education = (j.education ?? []).map((e) => [e.degree, e.school].filter(Boolean).join(', '));
    p.skills = j.skills ?? [];
    p.about = j.about || null;
    const loc = parseLocation(j.location);
    Object.assign(p, { city: loc.city, country: loc.country, locationRaw: loc.raw });
    p.enrichmentSuspect = j.fetched_at > input.asOf;
    if (!p.name) p.name = cleanName(j.full_name.split(' ')[0], j.full_name.split(' ').slice(1).join(' '));
    else if (foldName(p.name) !== foldName(cleanName(j.full_name.split(' ')[0], j.full_name.split(' ').slice(1).join(' ')))) {
      log.push({ type: 'name_mismatch', owner: '', id: p.id, detail: `csv="${p.name}" enrichment="${j.full_name}"` });
    }
    const cur = currentExperience(p.experience);
    if (p.enrichmentSuspect) {
      bump('enrichment_future_dated');
      log.push({ type: 'enrichment_future_dated', owner: '', id: p.id, detail: `fetched_at ${j.fetched_at} > ${input.asOf}; current role from CSV` });
      if (csv) Object.assign(p, { company: csv.company, title: csv.title, roleSource: 'csv' as const });
      else if (cur) Object.assign(p, { company: cur.company, title: cur.title, roleSource: 'enrichment' as const });
      continue;
    }
    p.headline = j.headline ? stripEmoji(j.headline) : null;
    if (cur) {
      Object.assign(p, { company: cur.company, title: cur.title, roleSource: 'enrichment' as const });
      if (csv && foldCompany(csv.company) !== foldCompany(cur.company)) {
        bump('csv_enrichment_conflict');
        // Arbitration: the profile's own headline is the tie-breaker. If it names the CSV employer and not the
        // enrichment one, the enrichment experience list is the odd one out (it is often stale or wrong).
        const hl = foldCompany(p.headline ?? '');
        const csvF = foldCompany(csv.company);
        const enrF = foldCompany(cur.company);
        const headlineBacksCsv = !!csvF && hl.includes(csvF) && !(enrF && hl.includes(enrF));
        if (headlineBacksCsv) {
          Object.assign(p, { company: csv.company, title: csv.title, roleSource: 'csv' as const });
          bump('conflict_resolved_by_headline_csv');
        }
        p.conflicts.push(
          `csv "${csv.company} / ${csv.title}" vs enrichment "${cur.company} / ${cur.title}" (${headlineBacksCsv ? 'csv used: headline names the csv employer' : 'enrichment used'})`,
        );
        log.push({ type: 'csv_enrichment_conflict', owner: '', id: p.id, detail: p.conflicts[p.conflicts.length - 1] });
      }
    } else if (csv) {
      Object.assign(p, { company: csv.company, title: csv.title, roleSource: 'csv' as const });
    }
  }

  // 5. Tom's Google contacts ----------------------------------------------
  // - Match to a known person by email, then by name
  // - Match: add Tom's note and label to his edge
  // - No match: add a "not on LinkedIn" person
  const byFold = new Map<string, Person[]>();
  const byEmail = new Map<string, Person>();
  for (const p of people.values()) {
    if (p.isOwner) continue;
    const k = foldName(p.name);
    byFold.set(k, [...(byFold.get(k) ?? []), p]);
    if (p.email) byEmail.set(p.email, p);
  }
  const usedGoogleIds = new Set<string>();
  for (const row of input.google) {
    bump('google_rows');
    const name = cleanName(row['First Name'] ?? '', row['Last Name'] ?? '');
    const fold = foldName(name);
    const email = (row['E-mail 1 - Value'] ?? '').toLowerCase();
    const org = row['Organization Name'] ?? '';
    let match: Person | undefined = email ? byEmail.get(email) : undefined;
    let how = 'email';
    if (!match) {
      how = 'name';
      const cands = byFold.get(fold) ?? [];
      match = cands.length === 1 ? cands[0] : cands.find((c) => org && foldCompany(c.company) === foldCompany(org));
    }
    const google = { note: row['Notes'] || null, label: row['Labels'] ?? '' };
    if (match) {
      bump('google_matched');
      getEdge(match, 'tom').google = google;
      if (!match.email && email) match.email = email;
      log.push({ type: 'google_matched', owner: 'tom', id: match.id, detail: `${how}: ${name}` });
      continue;
    }
    bump('google_unmatched');
    let id = `google:${fold.replace(/ /g, '-')}`;
    while (usedGoogleIds.has(id) || people.has(id)) id += '-2';
    usedGoogleIds.add(id);
    const p = newPerson(id, name);
    p.rawNames.push(`${row['First Name']} ${row['Last Name']}`.trim());
    p.company = org;
    p.title = row['Organization Title'] ?? '';
    p.roleSource = org || p.title ? 'google' : 'none';
    p.email = email || null;
    getEdge(p, 'tom').google = google;
    people.set(id, p);
    log.push({ type: 'google_unmatched', owner: 'tom', id, detail: `${name} (${org || 'no org'})` });
  }

  // 6. finish --------------------------------------------------------------
  // - Sort edges and names so the output is the same every run
  // - Count the totals for quality.json
  for (const p of people.values()) {
    p.edges.sort((a, b) => ownerOrder.get(a.owner)! - ownerOrder.get(b.owner)!);
    p.rawNames.sort();
  }
  const list = [...people.values()];
  const linkedin = list.filter((p) => !p.isOwner && p.id.startsWith('linkedin.com/'));
  stats.people_total = list.length;
  stats.people_linkedin = linkedin.length;
  stats.in_2_plus_networks = linkedin.filter((p) => p.edges.filter((e) => e.connectedOn).length >= 2).length;
  stats.in_3_plus_networks = linkedin.filter((p) => p.edges.filter((e) => e.connectedOn).length >= 3).length;
  return { people: list, log, stats };
}
