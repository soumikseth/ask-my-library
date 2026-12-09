# ask-my-library

[![CI](https://github.com/soumikseth/ask-my-library/actions/workflows/ci.yml/badge.svg)](https://github.com/soumikseth/ask-my-library/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1d4d3f.svg)](LICENSE)

Ask questions over a Markdown library and get answers that **cite the exact
passage** they came from. Small, complete RAG service: BM25 retrieval,
passage-level citations, streaming answers, and a provider interface for Gemini,
Groq, OpenRouter, OpenAI, Ollama — plus a deterministic offline mode.

![ask-my-library dashboard](docs/dashboard.jpg)

## Why this exists

Most "chat with your docs" demos hide the retrieval step behind a black box and
return confident prose with a link to the homepage. This one treats retrieval and
citation as the product:

- **Every claim carries a marker** like `[2]`, and every marker maps to a
  retrieved passage with a title, heading, snippet and score.
- **Bad citations are visible.** Markers outside the retrieved range are
  stripped, and an answer with no valid citation is labelled *unverified*.
- **The whole path is testable offline.** The default provider is a deterministic
  extractive model, so tests and CI need no API key and no network.
- **Providers are interchangeable.** The prompt/citation pipeline is independent
  of which model writes the prose.

## How it works

```text
content/*.md
    │  split on H2 headings (≤240 words per passage)
    ▼
passages ──► BM25 index (heading + title weighted)
                 │  question
                 ▼
            top-k passages ──► numbered prompt [1]..[n]
                 │
                 ▼
   provider (Gemini · Groq · OpenRouter · OpenAI · Ollama · offline)
                 │
                 ▼
   answer + validated citations ──► SSE stream ──► dashboard
```

1. **Index.** Markdown is parsed into passages at `##` headings; long sections
   are split at paragraph boundaries. Ids are stable (`doc-slug#heading`), which
   makes citation links durable.
2. **Retrieve.** BM25 ranks passages, boosting terms in the heading and title.
   The top five become the only context the model sees.
3. **Generate.** The prompt requires a bracketed citation after every factual
   claim and forbids outside knowledge.
4. **Validate.** Returned markers are checked against the retrieved range;
   out-of-range markers are removed and flagged. The response exposes which
   passages were actually cited.
5. **Read.** `/read/:slug#heading` renders the source essay with matching heading
   anchors, so a citation click lands on the paragraph.

## Quick start

```bash
npm install
npm run dev
# http://localhost:8080
```

No key required: with no provider configured it runs the offline extractive
provider over the five bundled essays.

For live answers:

```bash
cp .env.example .env
# set GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY or OPENAI_API_KEY
npm run dev
```

`LLM_PROVIDER=auto` selects the first configured key. To use a local model:

```bash
ollama pull llama3.2
LLM_PROVIDER=ollama npm run dev
```

### Docker

```bash
docker build -t ask-my-library .
docker run --rm -p 8080:8080 --env-file .env ask-my-library
```

Or `docker compose up --build`.

## Providers

| Provider | Key | Default model | Notes |
| --- | --- | --- | --- |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` | Free tier at AI Studio |
| `groq` | `GROQ_API_KEY` | `llama-3.3-70b-versatile` | Free tier, very fast |
| `openrouter` | `OPENROUTER_API_KEY` | `meta-llama/llama-3.3-70b-instruct:free` | Free models available |
| `openai` | `OPENAI_API_KEY` | `gpt-4o-mini` | Any OpenAI-compatible base URL |
| `ollama` | none | `llama3.2` | Local, `LLM_PROVIDER=ollama` |
| `fake` | none | `extractive-v1` | Deterministic, offline, used in tests |

Groq, OpenRouter and OpenAI share one `/chat/completions` implementation.
Gemini has its own adapter. Streaming works for all of them; the offline provider
streams its deterministic answer in word-sized chunks.

Set `LLM_PROVIDER` explicitly to pin one. If a hosted provider is selected
without its key, startup fails with a clear message instead of silently falling
back.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Provider, model, corpus and rate-limit status |
| `GET` | `/api/documents` | List essays with passage and word counts |
| `GET` | `/api/documents/:slug` | One essay with Markdown and passage metadata |
| `POST` | `/api/search` | Retrieval only: scored passages and snippets |
| `POST` | `/api/ask` | Answer + citations as JSON |
| `POST` | `/api/ask/stream` | Same, streamed as server-sent events |
| `GET` | `/read/:slug` | Render an essay with citation anchors |

```bash
curl -s localhost:8080/api/ask \
  -H 'content-type: application/json' \
  -d '{"question":"When do virtual threads not help?"}' \
  | jq '{answer, cited: [.citations[] | select(.used) | .heading]}'
```

```json
{
  "answer": "Here is what the library says:\n\n- ... [1]\n- ... [2]",
  "citations": [
    {
      "n": 1,
      "title": "Virtual threads in Java 21: where they actually help",
      "heading": "Where they do not help",
      "url": "/read/java-21-virtual-threads#where-they-do-not-help",
      "used": true
    }
  ],
  "sources": [{ "id": "java-21-virtual-threads#where-they-do-not-help", "score": 8.42 }],
  "grounded": true,
  "cached": false,
  "latencyMs": 812,
  "warnings": []
}
```

Streaming:

```bash
curl -N localhost:8080/api/ask/stream \
  -H 'content-type: application/json' \
  -d '{"question":"What is an error budget?"}'
```

Events are `sources`, repeated `delta`, then `done` (or `error`). The browser
reads the stream with `fetch` and `ReadableStream`, not `EventSource`, because the
question travels in a POST body.

## Adding your own library

Drop Markdown files into `content/`. Each file should look like:

```markdown
# Essay title

Optional introduction — indexed as an "Overview" passage.

## A section heading

The passage text. `##` starts a new passage; `###` stays inside it.
```

Restart the server. Passage ids derive from the filename and heading slug, so
keep headings reasonably stable if you link to them. There is no database; the
index is built in memory at boot (37 passages in ~10 ms).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `CONTENT_DIR` | `./content` | Markdown corpus |
| `PUBLIC_DIR` | `./public` | Static dashboard assets |
| `LLM_PROVIDER` | `auto` | `auto`, `gemini`, `groq`, `openrouter`, `openai`, `ollama`, `fake` |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | — | Hosted provider keys |
| `GEMINI_MODEL` / `GROQ_MODEL` / `OPENROUTER_MODEL` / `OPENAI_MODEL` / `OLLAMA_MODEL` | see table | Model overrides |
| `OLLAMA_BASE_URL` | `http://localhost:11434/v1` | Local OpenAI-compatible endpoint |
| `OLLAMA_AUTO` | `false` | Include Ollama in `auto` selection |
| `TOP_K` | `5` | Passages per answer (1–8) |
| `MAX_TOKENS` | `700` | Provider output cap |
| `TEMPERATURE` | `0.2` | Sampling temperature |
| `RATE_LIMIT_PER_MINUTE` | `20` | Per-IP limit for ask/search (0 disables) |
| `MAX_BODY_BYTES` | `16384` | Request body cap |
| `CACHE_TTL_SECONDS` | `300` | Answer cache TTL (0 disables) |
| `PROVIDER_TIMEOUT_MS` | `30000` | Upstream request timeout |
| `PUBLIC_URL` | GitHub repo | OpenRouter `HTTP-Referer` |

## Tests and evaluation

```bash
npm run check   # typecheck + tests + eval
```

- **45 tests** across chunking, BM25 ranking, prompt construction, citation
  validation, caching, streaming, provider selection and both HTTP surfaces
  (JSON and SSE).
- **Evaluation** (`npm run eval`): 12 golden questions over the bundled corpus.
  Retrieval passes when an expected essay is in the top 3; grounding passes when
  the answer cites a retrieved passage and every marker resolves. Current run:
  **100% retrieval@3, 100% grounding**, with a 90% floor in CI.
- Provider adapters are tested against stubbed `fetch` responses, including SSE
  framing and error propagation.
- CI builds the Docker image and asks a question against the running container.

## Security notes

- **The corpus is trusted input.** `/read/:slug` renders Markdown to HTML, and the
  model sees passage text. Do not point `CONTENT_DIR` at untrusted uploads
  without sanitising them.
- **No authentication.** Read and ask endpoints are public, protected only by a
  per-IP rate limit. Put private deployments behind an auth proxy.
- **API keys stay server-side.** They are never sent to the browser or logged;
  `/api/health` exposes only the provider id, label and model.
- **Answers are untrusted text.** The dashboard renders them with
  `createElement`/`textContent`; there is no `innerHTML` on model output.
- **Citation markers are validated** against the retrieved set, but the claim
  itself is not fact-checked. `grounded` means "cites a real passage", not
  "true".
- **CSP and hardening headers** are set on every response: `default-src 'self'`,
  `frame-ancestors 'none'`, `nosniff`, no-referrer.
- **Limits** on body size, question length, top-k and upstream timeout.
- Provider error text is surfaced (HTTP 502) to make misconfiguration debuggable;
  treat it as potentially sensitive upstream detail.

## Design decisions

- [ADR-0001](docs/adr/0001-heading-chunks-and-bm25.md) — heading-based passages
  and BM25 instead of embeddings.
- [ADR-0002](docs/adr/0002-citations-as-contract.md) — citations as a validated
  contract, not decoration.
- [ADR-0003](docs/adr/0003-provider-boundary.md) — one provider interface, six
  backends, offline by default.

## Known limitations

- BM25 is lexical: synonyms, typos and paraphrases can miss. The `SearchIndex`
  interface is the seam for embeddings or hybrid retrieval.
- The answer cache and rate limiter are per process; running several instances
  gives each its own state.
- No conversation memory, no re-ranking, no query rewriting.
- The English tokenizer uses a small stopword list and a deliberately simple
  stemmer.
- One corpus per instance; multi-tenant libraries would need scoping.

## Project layout

```text
src/lib/        corpus parsing, BM25, prompt, citation validation, RAG orchestration
src/providers/  Gemini, OpenAI-compatible, offline extractive, registry
src/server/     HTTP API, SSE, static files, essay reader
public/         dashboard (no framework, no build step)
scripts/        evaluation harness
tests/          unit, provider, RAG and HTTP tests
content/        the five essays
docs/adr/       design records
```

## License

MIT — see [LICENSE](LICENSE).
