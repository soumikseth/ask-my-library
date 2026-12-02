# ADR-0002 — Citations are a validated contract

**Status:** Accepted

## Context

A language model will happily write a confident paragraph and append `[2]`
because the prompt asked for citations. That marker may point at a passage that
was never retrieved, or at nothing at all. A citation feature that only *looks*
like provenance is worse than no citation feature: it borrows credibility it has
not earned.

## Decision

Treat citations as structured data with an enforced lifecycle.

1. Retrieved passages are numbered `[1]..[n]` in the prompt, in rank order.
2. The system prompt requires a marker after every factual claim and forbids
   outside knowledge.
3. After generation, every marker is parsed and checked against `1..n`.
   - In-range markers stay and mark that citation as `used`.
   - Out-of-range markers are removed from the text and reported in `warnings`.
   - `[1, 2]` shorthand is normalised to `[1][2]`.
4. If no valid marker remains, the answer is returned with `grounded: false` and a
   warning; the dashboard labels it *unverified*.
5. The response carries the full citation objects (title, heading, snippet, URL,
   score-ordered sources) whether or not they were used, so the UI can show what
   was retrieved versus what was cited.
6. Citation URLs point to the rendered essay at a heading anchor that exists in
   both the index and the HTML.

The offline provider follows the same contract: it emits markers for the
passages it extracted, so the whole path is exercised without an LLM.

## Why

- **Hallucinated citations become visible.** A model can still cite the wrong
  passage, but it cannot invent a source outside the retrieved set.
- **The UI can tell the truth.** "Cited" versus "retrieved but unused" is a useful
  signal, and an unverified answer is explicitly labelled.
- **Evaluation is mechanical.** `scripts/eval.ts` checks that every marker
  resolves and that every cited id exists in the corpus.
- **Copying an answer keeps its provenance.** Markers remain in the plain-text
  answer, and every marker maps to a stable URL.

## Consequences

- **`grounded` is not `true`.** It means "the answer cites a retrieved passage",
  not "the passage entails the claim". Semantic verification would require an
  entailment model; the current check is honest about its scope.
- **Some good answers may be flagged.** A model that answers correctly but omits
  markers is marked unverified. That is the intended trade: cite or qualify.
- **Provider output is post-processed.** Marker stripping can leave a sentence
  with a dangling space or empty parentheses; both are cleaned up.
- **Citation order follows retrieval, not the answer.** A model that cites `[4]`
  first still gets the same stable numbering.

## Alternatives considered

- **Trust the model's markers** — no validation, no `grounded` flag. Cheap, and
  misleading.
- **Force a JSON schema with citations** — stronger structure, but many free
  models handle JSON worse than inline markers, and streaming becomes awkward.
- **Extractive answers only** — every sentence copied from a source, trivially
  grounded. Too rigid for a general question-answering interface.
