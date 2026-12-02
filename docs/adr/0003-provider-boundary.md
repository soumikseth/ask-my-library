# ADR-0003 — One provider boundary, six backends, offline by default

**Status:** Accepted

## Context

The interesting part of this project is retrieval and citation, not any single
vendor. Free tiers change, keys expire, and a reviewer should be able to clone
the repository and see a working answer without signing up for anything.

At the same time, the quality of a live answer depends on a real model, and the
project should support the providers people actually use: Gemini, Groq,
OpenRouter, OpenAI and local Ollama.

## Decision

Define one small interface:

```ts
interface LlmProvider {
  id: string; label: string; model: string; kind: "hosted" | "local" | "offline";
  complete(request: GenerateRequest): Promise<GenerateResult>;
  stream(request: GenerateRequest): AsyncIterable<string>;
}
```

`GenerateRequest` carries the system prompt, user prompt, limits, an abort signal
and optional structured context. The context is what lets the offline provider
cite passages without re-parsing the prompt.

Implementation choices:

- **One OpenAI-compatible adapter** serves Groq, OpenRouter, OpenAI and Ollama —
  they share `/chat/completions`, SSE framing and usage fields. Only base URL,
  key and headers differ.
- **A dedicated Gemini adapter** maps to `generateContent` and
  `streamGenerateContent` with `systemInstruction` and `generationConfig`.
- **A deterministic offline adapter** extracts query-relevant snippets and cites
  them. It is not an LLM and says so in its label.
- **Selection is explicit or automatic.** `LLM_PROVIDER=auto` picks the first
  configured hosted key, then Ollama only if `OLLAMA_AUTO=true`, otherwise the
  offline provider. Selecting a hosted provider without its key fails at startup.
- **Timeouts and cancellation are part of the interface.** Every request gets a
  timeout, combined with the client's abort signal; disconnecting the SSE client
  cancels the upstream stream.
- **Keys never leave the server.** `/api/health` reports provider id, label and
  model only.

## Why

- **Demo without friction.** CI, tests and a fresh clone run with no secrets.
- **No vendor lock-in.** Swapping providers is an environment variable, not a
  refactor.
- **Testable failure modes.** Adapters are tested with stubbed `fetch` responses:
  request shape, SSE parsing, non-2xx errors and blocked prompts.
- **Streaming is uniform.** The HTTP layer consumes `AsyncIterable<string>`
  regardless of vendor-specific event formats.

## Trade-offs

- **Lowest common denominator.** The interface exposes text generation only: no
  tool calling, vision, structured output or provider-specific safety controls.
- **Usage is best-effort.** Token counts are mapped when present; streaming
  responses often omit them.
- **Vendor drift.** Free model names change; defaults can go stale, which is why
  every model is overridable and failures are surfaced clearly.
- **Offline quality is lower.** The extractive provider selects snippets rather
  than writing prose. It exists to prove the pipeline, not to be the product.

## Adding another provider

1. Implement `LlmProvider` (or reuse `OpenAICompatibleProvider` if the vendor is
   compatible).
2. Add it to `src/providers/index.ts` with a label, default model, key env and
   selection rule.
3. Add a stub-`fetch` test for the request and response mapping.
4. Update the provider table in the README.
