# Pooled network search

Lerato, Jonas, Priya and Tom pool their LinkedIn exports (plus Tom's Google Contacts). Anyone types a request in plain language and gets ranked people, a reason for each, and the best route to them: who in the group knows them, and how well.

Outputs for the six required requests: [results.md](results.md) (readable) and [results.json](results.json) (what the UI reads). Design intent: [SPEC.md](SPEC.md).

## Run it

Needs Node 20.12 or newer (tested on 26). The data pack is not in the repo; put it at `./data` (the folder that contains `README_DATA.md`).

```bash
npm install
npm run ingest              # data/ -> out/people.json, out/merge_log.csv, out/quality.json
npm test                    # 32 tests
npm run run                 # all six requests -> results.json, results.md
npm run run -- --no-llm     # same, keyword ranking only (no API, no cost) -> results.keyword.*
npm run run -- --q=4        # re-run one request and replace only its entry in results.json
python3 -m http.server 8080 # then open http://127.0.0.1:8080/ui/
```

The LLM step reads `OPENAI_API_KEY` from `.env` (git-ignored). Without a key, or if the call fails, search falls back to keyword ranking with template reasons and says so in the output. LLM responses are cached in `out/cache/`, so rerunning an unchanged request costs nothing.

## Approach

```
Connections.csv x4 + messages + Google Contacts + enrichment
        |  ingest: normalise, merge across networks, resolve conflicts
        v
people.json (one record per person, one "edge" per group member who knows them)
        |  search: company filter (only if a company is named), BM25 + soft boosts
        v
top 40 candidates (all of them if fewer than 10 remain after the filter)
        |  rerank: gpt-4.1-mini, structured output, evidence must be quoted from the profile
        v
fit 0-100 + reason + evidence        route score 0-100 per group member (local, no LLM)
        |_________________  final = 0.85 * fit + 0.15 * best route  _________________|
```

### 1. Ingest and cleaning (`src/ingest`)

What the data actually needed (counts from `out/quality.json`):

- `Connections.csv` starts with a notes paragraph: parsed from the `First Name` header line.
- 968 rows in. 4 rows are deleted accounts (`LinkedIn Member`, no URL) and 4 are repeats of a person already listed; all are dropped and logged in `merge_log.csv`.
- URLs differ in scheme, `www`, case, trailing slash and query string, so the ID is the normalised `linkedin.com/in/<slug>`. Some slugs contain commas (`max-west-francië,-van-46`), which broke my first message parser; there is a test for it.
- Names: emoji, `, MBA`, `Dr.`, ALL-CAPS first names and `Name, van` are cleaned for display. Matching uses an ASCII-folded key.
- Merging by URL gives 528 LinkedIn people; 320 sit in two or more networks and 102 in three or more. Each keeps one edge per owner.
- Enrichment joins on the same ID. 456 people are covered, 72 are not (CSV fields only).
- Tom's 75 Google contacts: 60 match a LinkedIn person (by email, then by exact folded name), 15 stay as "not on LinkedIn" people. Their notes ("Godfather of my son", "Neighbour") feed the route score. Phone numbers are deliberately not kept.
- Messages become per-owner edge signals: count, sent versus received, conversations, first and last date. A comma-separated recipient list that is really several people is skipped, not guessed.
- The four group members are also searchable people (from their `Profile.csv` and `Positions.csv`), because Tom (ex-Zalando logistics lead) and Jonas (VC) can be valid answers.

**Conflicting roles** were the hardest part. 62 people have a CSV role that disagrees with the enrichment's current job, and the README says the enrichment is "usually newer". Looking at the data, that is not safe: for planted profiles the enrichment experience list is often wrong while its own headline and the CSV agree (Rafael Teixeira: CSV and headline say Supply Chain at Zalando, the experience list says Recruiter at Klarvio). The rule I use:

1. Enrichment is the default for the current role.
2. If the headline names the CSV employer and not the enrichment one, the CSV role is used instead (15 people).
3. If `fetched_at` is after "today" (2026-12-09), that enrichment is not trusted for the current role or headline (21 people); the CSV role is used, but history, skills and location are kept.
4. Every disagreement is stored on the person and shown in the UI under "Data caveats".

### 2. Search (`src/search`)

- **Only hard filter: a company named in the request.** It is matched case-insensitively against companies that exist in the data (so "Zalando" filters, "angel" does not). A person passes if the company is current or past in any source (CSV, enrichment, experience). Current employees get a boost over former ones.
- **Everything else is scoring, nothing is excluded:** BM25 over weighted fields (headline, role, about, skills, experience, location) with bigrams for phrases, a small synonym table at lower weight, and soft boosts for a named city, DACH, and "last N years" (profile text mentioning a recent year).
- Top 40 by score go to the LLM. If the company filter leaves fewer than 10 people, all of them go.
- **LLM rerank** (`gpt-4.1-mini`, temperature 0, strict JSON schema): one call per request. It sees only the profile text, today's date and a rubric (what 90, 60 and 30 mean). It must quote a snippet from the profile as evidence.
- **Checking the model:** each evidence quote is verified to exist in that person's profile. If it does not, the fit is capped at 50 and the UI flags it. Missing answers become fit 0. Scores are clamped. The check accepts quotes made of exact sentence pieces (the model often skips words inside a sentence), or a quote joined across two fields (at least 90% of its three-word runs must exist in the profile), but rejects invented text. One result in the final output still has an unverified quote and is flagged in the UI.
- **Hedge rule (found by rerunning the prompt):** a reason containing "likely", "implies", "suggests" and similar cannot score above 59. This caught a founder scored 85 for "implies recent founding and likely seed stage" with no climate or seed wording in the profile. I first also capped on the model's own concern line ("no explicit mention of ..."), but that wrongly capped a well-evidenced angel investor over a minor detail, so only the reason is checked.
- **Availability rule (found by reviewing request 3):** the first run scored a backend engineer 90 for "might be open to a new role" with no such wording in his profile; the model had written "likely open". The prompt now requires explicit wording ("#OpenToWork", "looking for my next role", "open to new opportunities") for any availability requirement, and code enforces it independently: if the request asks for openness and the profile has no such wording, fit is capped at 59 and a concern is added. The quote check cannot catch this class of error, because the quote is real but does not support the claim.

### 3. Route strength (`src/route`)

For each group member who knows the person (0 to 100, higher is closer):

| Signal | Max points |
|---|---|
| Message volume (saturates at 15) | 35 |
| Two-way balance (sent versus received) | 15 |
| Recency of the last message (half-life 120 days) | 20 |
| Connection age (saturates at 8 years) | 10 |
| Tom's contact note: close (godfather, family, trusted) 40, personal (neighbour, football, coffee) 25, light (met at, intro via) 10, saved with no note 8 | 40 |

Capped at 100. Labels: strong 70+, solid 40+, light 20+, weak below. Every route lists its evidence in words, and the UI shows the best route and the runner-up. Group members get a "self" route (ask directly), which counts as a neutral 50 when ranking: being reachable says nothing about matching the request (found when a VC outranked an explicit angel investor only because he was a group member). The weights are judgement, not fitted: a test caught my first weights making a busy two-way thread unable to reach "strong".

## Trade-offs

- **Hybrid instead of all-LLM or all-keyword.** Keywords miss meaning ("scaled a team from 0 to 20+"); an LLM over 547 profiles is slow, costly and unrepeatable. BM25 narrows, the LLM judges, caching makes reruns identical.
- **No vector database.** 547 people fit in memory; pgvector would add setup time and would not fix the hard-filter cases (Zalando, dates). It becomes the right tool at tens of thousands of people.
- **Only one hard filter.** Hard filters on location or title would silently drop people with stale or missing fields (98 people have no location). Soft boosts plus the LLM are safer for recall.
- **Headline arbitration is a heuristic.** It fixed real cases but is not proof; where the headline names neither employer, the enrichment wins and the conflict is only flagged.
- **Fit and route are blended 85/15.** Fit decides who is right; route only breaks near-ties toward someone you can actually reach. This weight is a choice, not a measurement. A 10-point fit lead can still be erased by a much stronger route, so a stricter "route only breaks ties within 10 fit points" rule is the next option if the labelled set shows it matters.
- **Static results plus a one-file UI**, no server. A live search box would need a small `POST /search` around `Searcher.search` (already a clean function).

## Known limits (please read)

- **No measured search quality.** I skipped hand-labelling expected people, so there is no precision figure. Results were spot-checked by hand against profile text, and the tests cover URL normalisation, merging, conflict rules, the company filter, evidence checking and route scoring, but not ranking quality.
- **Request 3 depends on explicit "open to work" wording, which only a few profiles have** (for example "#OpenToWork", "looking for my next role"). People who are open but do not say so are capped at 59 or lower. Some displayed roles still disagree with the profile text (Tobias Reinholt shows "DevOps Engineer" in the card header while his headline and about say senior backend). All six requests were run with the final prompt.
- **Displayed role can lag the headline** when the headline names no employer (Anja Riedel shows "Chief of Staff at Delivery Hero" while her headline and CSV say fractional CFO). The reason text and headline are correct.
- **Message text is boilerplate** (12 distinct strings), so only counts, direction and dates are used, never content.
- **Route strength for most people is weak** (about half of the people have no messages with any owner). That is realistic, not a bug.
- Requests with several hard requirements return few people (request 2 shows 10 but only 2 score above 85); the funnel line shows how many were considered.

## What I would build next

1. A labelled set (about 5 expected and 3 should-not-match people per request) and precision at 5 in CI.
2. A live search box (`POST /search`) and an intro-message draft for the best route.
3. Second-degree paths ("Priya knows X, who knows Y") and fuzzy cross-source identity matching with a review queue.
4. Learn route weights from real outcomes (did the intro happen?).
5. Embeddings next to BM25, then pgvector once the network is large.

## How retrieval would improve and scale

Today BM25 runs in memory over 547 people. That is right for this size and wrong for a large user base. The shape stays the same (cheap retrieval, then LLM rerank of a short list); the parts below change.

1. **Hybrid retrieval: keywords plus embeddings.** BM25 misses meaning ("grew the sales team from 3 to 40" versus "scaled a sales team"); embeddings miss exact tokens (Zalando, Python, Postgres, GmbH) and negations. Run both and merge the two top-100 lists with reciprocal rank fusion (each list gives a person `1 / (60 + rank)`, scores add up). It needs no score calibration between the two systems. At this size it is about 15 minutes of work with in-memory vectors and a few cents of embedding calls.
2. **What to embed.** One vector per person is diluted. Embed short pieces (headline, about, each job) and keep the best match per person.
3. **Postgres plus `pgvector` at scale.** Tables for `people` and `edges` (owner, person, message stats, notes). Full-text search for keywords, an HNSW index for vectors:
   ```sql
   ALTER TABLE people ADD COLUMN embedding vector(1536);
   CREATE INDEX ON people USING hnsw (embedding vector_cosine_ops);
   SELECT id, 1 - (embedding <=> $1) AS sim   -- cosine similarity
   FROM people WHERE id = ANY($2)              -- $2 = people this searcher may see
   ORDER BY embedding <=> $1 LIMIT 100;
   ```
   Embeddings are computed once per profile change, never per search.
4. **Permission filter first.** At scale the real hard filter is "who may this searcher see": people in the networks of their group members, minus anything a member hid. It belongs in the query, not after it.
5. **Keep the other filters soft until the data is trusted.** Company, location and date filters can become indexed hard filters once cleaning is reliable. Dates and numbers embed poorly, so "last two years" stays a filter or a rerank job.
6. **Identity resolution as a background job.** A stable person ID across users (URL, email, fuzzy match with a review queue), done at ingest, never at query time.
7. **Precompute route strength** per edge and refresh it when new messages arrive; search only reads it.
8. **Keep the LLM at the end only.** Rerank the top 30 to 50, cache by request and candidate set, keep the evidence-quote check. Cost per search stays flat as the network grows.
9. **Measure before tuning.** A labelled query set (expected and should-not-match people) with precision at 5 and recall at 40, run in CI, so a change to retrieval or weights cannot quietly make results worse. This is the main thing missing today.

## Consent and GDPR if this ran on real people's data

- **Two groups of people:** the members who upload their data, and the third parties inside it (connections, contacts, message counterparties). Third parties never agreed to anything, so the lawful basis (most likely legitimate interest, with a documented balancing test, or consent where possible) and a clear notice to members are required before launch.
- **Explicit, granular, revocable consent from each member**, per source (LinkedIn, email, contacts, messages), with a one-click withdrawal that deletes their edges and any person only they knew.
- **Data minimisation:** message text is not stored (this prototype only counts messages), phone numbers are dropped on import, personal notes are used only for scoring, and nothing is shown to the group that the owner did not share. A member should be able to hide a contact from search.
- **Sharing limits:** show the route and the reason, not private message content or notes. Do not expose that a contact is "Godfather of my son".
- **Third-party rights:** people in the index can ask what is held about them, correct it, or be removed everywhere (access, erasure, objection). Keep a suppression list so a deleted person is not re-imported.
- **Security and processors:** encrypt at rest, restrict access, log access, define retention (delete raw exports after processing). Sending profile text to an LLM provider makes it a processor: a data processing agreement, EU data residency or standard contractual clauses, and no training on the data.
- **Special categories and automated decisions:** do not infer sensitive traits; keep a human in the loop for hiring-style use (request 3), since ranking people for jobs can be an automated decision about them.
- This prototype uses only the supplied synthetic data; no real person's data was used.

## Assumptions

- Today is 2026-12-09 (`src/config.ts`): used for message recency and for "last two years" (recent means 2025 onward).
- DACH is Germany, Austria and Switzerland; "Berlin Metropolitan Area" counts as Berlin.
- Changes from `SPEC.md`: the rerank model is OpenAI `gpt-4.1-mini` (the spec said Claude Haiku), and the headline-arbitration rule above was added after inspecting the data.
- Cost of the LLM step: about 25k input and 11k output tokens per full run, roughly three cents. Total spend while building was about six cents.

## Layout

```
src/ingest/   csv.ts, normalize.ts, merge.ts (pure, tested), index.ts (file IO)
src/search/   query.ts, bm25.ts, text.ts, retrieve.ts, rerank.ts, index.ts
src/route/    score.ts
src/run.ts    runs the six requests -> results.json / results.md
ui/index.html single-file UI
test/         ingest, route and search tests (node:test via tsx)
```
