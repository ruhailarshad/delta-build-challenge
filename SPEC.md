# SPEC: Pooled network search (The Delta build challenge)

## Goal
Lerato, Jonas, Priya and Tom pool their LinkedIn networks. Anyone types a plain-language request and gets:
1. Ranked people, each with a fit score and a short reason.
2. The best route to each person: who in the group knows them, and how well.

## Stack
- Node + TypeScript for ingest, search, ranking and a small HTTP server.
- `ui/index.html`: plain HTML, CSS and JS. No build step.
- Data stays in memory, loaded from a generated `people.json`. No database.

## Pipeline

### 1. Ingest and clean (`src/ingest`)
1. Parse each `Connections.csv` from the `First Name` header line (skip the notes lines).
2. Drop rows with an empty URL (`LinkedIn Member`) and exact duplicate rows. Log the counts.
3. Normalise URLs: lowercase, strip `http(s)://`, `www.`, query string and trailing slash. The result is the person ID.
4. Clean display names: remove emojis and `, MBA`, title-case ALL-CAPS names. Keep the raw name.
5. Merge people across the four files into one record with an `edges` list (one edge per owner who knows them).
6. Join `enrichment/public_profiles.jsonl` by ID. Enrichment wins over the CSV for headline, location and current job, unless `fetched_at` is in the future (after 2026-12-09); then the CSV wins. Store the source of each field.
7. Normalise location (`Berlin Metropolitan Area` becomes `Berlin`) and parse experience dates.
8. Fold `messages.csv` into edge signals: message count, last message date, who initiated.
9. Match Tom's Google Contacts by email, then name plus company. Keep the Notes text as a tie signal. Keep unmatched contacts as "off-LinkedIn" people.
10. Output `people.json`, `merge_log.csv` and a short data-quality summary.

### 2. Search
1. **Query parse:** detect a company name in the request (Q4: Zalando). Nothing else is parsed into filters.
2. **Hard filter: company only.** If the request names a company, keep people whose current or past company matches (CSV or enrichment, with aliases). With no company named, no filter is applied.
3. **Score everyone else.** Nobody is excluded. Keyword (BM25) scoring runs over each person's `search_text` (headline, about, experience, skills), with boosts for location, role, sector, evidence phrases and date windows.
4. **Take the top 40 by score.** If fewer than 10 people remain after the company filter, send all of them.
5. **LLM rerank** (one call per query): returns a fit score (0 to 100) and a reason for each person.
6. **Guardrails:** each reason must quote a real profile field. A missing field means "unknown". No invented facts.
7. **Cache:** save LLM responses to disk so reruns are free and repeatable.
8. **Fallback:** with no API key, use the keyword score and a template reason.

### 3. Route ranking (local, no LLM)
For each person, score every owner who knows them:
- message count (more is stronger)
- recency of the last message
- who initiated (two-way is stronger than one-way)
- connection age (`Connected On`)
- Google Contacts notes (e.g. "Godfather of my son", "Neighbour" are strongest)

Show the best route and the runner-up, each with a strength (0 to 100) and the signals behind it.

### 4. Output
- `results.json` (and `results.md`) for the six required requests.
- `ui/index.html` loads `results.json` and shows one tab per query. Each card shows name, current role and company, location, fit score, reason, and the best route with its strength.
- A small Node server `POST /search` for live queries (optional, if time allows).

## The six requests
1. Angel investors in Berlin who have backed B2B SaaS at pre-seed
2. Someone who has scaled a sales team in DACH from zero to 20+ people and could advise us
3. Senior backend engineers with Python and Postgres who might be open to a new role
4. Who could introduce me to someone at Zalando working on logistics or supply chain?
5. Climate tech founders who raised a seed round in the last two years
6. A fractional CFO with experience of fundraising for German GmbHs

## Left out
- No auth, user accounts or multi-tenant sharing.
- No live LinkedIn or enrichment API calls.
- No second-degree graph (only people in the four networks).
- No vector database. In-memory is enough for about 530 people.
- No fuzzy merging of different URLs into one person unless a strong signal (email) matches.

## How we judge quality
- Hand-label about 5 expected people per request, plus a few "should not match" traps (e.g. a stale title). Report precision at 5.
- Unit tests: URL normalisation, merge across networks, enrichment precedence, route scoring.
- Check that the company filter keeps a sensible number of people, and spot-check results by hand.

## Assumptions
- Today's date is 2026-12-09. "Last two years" means since 2024-12-09.
- The LLM is Claude Haiku 5.5 (`claude-haiku-5-5`), to be called only after explicit approval of the cost.
- DACH means Germany, Austria and Switzerland.
- "Berlin" includes `Berlin Metropolitan Area`.
- The four owners are included as people in search.

## Time plan (2 hours)
- Spec: 15 min
- Ingest: 25 min
- Search and route ranking: 40 min
- UI: 20 min
- Results, README (approach, trade-offs, next steps, consent and GDPR): 20 min
