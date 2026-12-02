# ADR-0001 — Heading-based passages and BM25

**Status:** Accepted

## Context

The library is small: five essays, roughly 3,000 words, 37 sections. Answers must
be grounded in something specific enough to cite, and the test suite must run
without a network, an API key, or a vector database.

There are three retrieval choices: embed the whole corpus, embed chunks, or rank
chunks lexically.

## Decision

Split each essay at `##` headings into passages, cap a passage at about 240 words
(splitting at paragraph boundaries when needed), and rank with BM25.

- Passage ids are `document-slug#heading-slug`, matching the ids on `/read/:slug`.
- The index adds heading terms at 2.5× and title terms at 1.2× weight, so a
  passage about "dead letters" beats a passage that mentions the phrase once.
- BM25 uses `k1 = 1.4`, `b = 0.75`; a small coverage multiplier rewards passages
  that match more distinct query terms.
- Results below an absolute score floor, or below 20% of the best score, are
  dropped rather than padding every answer with five weak passages.

## Why

- **Deterministic.** The same question and corpus produce the same order, which
  makes tests and the evaluation harness meaningful.
- **Zero infrastructure.** No embedding API, no vector store, no index rebuild
  cost, no key required to run the demo.
- **Precise citations.** Heading-sized passages are large enough to contain an
  argument and small enough that a citation points at the relevant section.
- **Cheap to change.** Retrieval is behind the `SearchIndex` interface
  (`src/lib/bm25.ts`); the RAG pipeline does not know how ranking works.

## Trade-offs

- **Lexical gap.** "Idempotency" will not match "deduplicate" unless the corpus
  uses both. Paraphrases and typos are the main failure mode.
- **No re-ranking.** BM25's top five go straight to the model.
- **English-shaped.** The tokenizer has a small stopword list and a deliberately
  simple stemmer; other languages would need work.
- **Heading assumptions.** A document with no `##` headings becomes one large
  passage; a document with tiny headings produces tiny passages.

## Alternatives considered

- **Whole-document retrieval** — simple, but a citation to an entire essay is not
  a citation, and long context dilutes the prompt.
- **Fixed-size token windows** — predictable, but cuts arguments mid-sentence and
  produces anchors that do not exist in the rendered page.
- **Embeddings** — better recall on paraphrases, but introduces an embedding
  provider, nondeterministic scores, an index lifecycle and a second failure
  domain for a 3,000-word corpus. The interface leaves room for a hybrid upgrade
  when the corpus grows.
