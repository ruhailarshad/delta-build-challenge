/** "Today" for the synthetic data set: used for recency of messages and for "last N years". */
export const AS_OF = '2026-12-09';

/** LLM used for the rerank step (key is read from OPENAI_API_KEY in .env, never logged). */
export const RERANK_MODEL = 'gpt-4.1-mini';

/** Candidates handed to the LLM per request. If fewer remain after the company filter, all are sent. */
export const RERANK_TOP_N = 40;

/** Weight of the fit score vs the best route's strength in the final ranking. */
export const FIT_WEIGHT = 0.85;

export const RESULTS_PER_QUERY = 10;
export const MIN_FIT_TO_SHOW = 25;
