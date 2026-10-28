import { buildIndex, type SearchIndex } from "./bm25.js";
import { buildPrompt, citationsFor } from "./prompt.js";
import type {
  AskResult,
  AskStreamEvent,
  Citation,
  Corpus,
  LlmProvider,
  SearchHit,
} from "./types.js";

export interface RagOptions {
  corpus: Corpus;
  provider: LlmProvider;
  topK?: number;
  minScore?: number;
  maxTokens?: number;
  temperature?: number;
  cacheTtlMs?: number;
  cacheSize?: number;
  now?: () => number;
}

interface CacheEntry {
  expiresAt: number;
  value: AskResult;
}

function normalizeQuestion(question: string): string {
  return question.replace(/\s+/g, " ").trim();
}

function applyCitations(
  raw: string,
  citations: Citation[],
): { answer: string; used: number[]; dropped: number[] } {
  const valid = new Map(citations.map((citation) => [citation.n, citation]));
  const used = new Set<number>();
  const dropped: number[] = [];

  // Normalise "[1, 2]" into "[1][2]" before validating single markers.
  let answer = raw.replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})+)\]/g, (_match, group: string) => {
    const parts = group.split(",").map((part) => part.trim());
    return parts.map((part) => `[${part}]`).join("");
  });

  answer = answer.replace(/\[(\d{1,2})\]/g, (match, digits: string) => {
    const n = Number(digits);
    if (valid.has(n)) {
      used.add(n);
      return match;
    }
    dropped.push(n);
    return "";
  });

  answer = answer
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\(\s*\)/g, "")
    .trim();

  for (const citation of citations) {
    citation.used = used.has(citation.n);
  }

  return { answer, used: [...used].sort((a, b) => a - b), dropped };
}

export class Rag {
  readonly corpus: Corpus;
  readonly provider: LlmProvider;
  readonly index: SearchIndex;
  readonly topK: number;
  readonly minScore: number;

  private readonly maxTokens?: number;
  private readonly temperature?: number;
  private readonly cacheTtlMs: number;
  private readonly cacheSize: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: RagOptions) {
    this.corpus = options.corpus;
    this.provider = options.provider;
    this.index = buildIndex(options.corpus.chunks);
    this.topK = options.topK ?? 5;
    this.minScore = options.minScore ?? 0.25;
    this.maxTokens = options.maxTokens;
    this.temperature = options.temperature;
    this.cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
    this.cacheSize = options.cacheSize ?? 100;
    this.now = options.now ?? Date.now;
  }

  get stats(): { documents: number; chunks: number; vocabulary: number } {
    return {
      documents: this.corpus.documents.length,
      chunks: this.corpus.chunks.length,
      vocabulary: this.index.vocabulary,
    };
  }

  search(query: string, limit = this.topK): SearchHit[] {
    const hits = this.index.search(query, Math.max(limit, this.topK));
    const best = hits[0]?.score ?? 0;
    return hits
      .filter((hit) => hit.score >= this.minScore && hit.score >= best * 0.2)
      .slice(0, limit);
  }

  async ask(question: string, limit = this.topK): Promise<AskResult> {
    const normalized = normalizeQuestion(question);
    if (!normalized) throw new Error("Question is empty");

    const key = `${this.provider.id}:${limit}:${normalized.toLowerCase()}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > this.now()) {
      const cached = hit.value;
      return {
        ...cached,
        cached: true,
        // Return fresh citation objects so callers cannot mutate the cache.
        citations: cached.citations.map((citation) => ({ ...citation })),
        sources: cached.sources.map((source) => ({
          ...source,
          chunk: { ...source.chunk },
          matchedTerms: [...source.matchedTerms],
        })),
      };
    }

    const started = performance.now();
    const hits = this.search(normalized, limit);
    const built = buildPrompt(normalized, hits);
    const citations = citationsFor(hits);

    const generated = await this.provider.complete({
      system: built.system,
      prompt: built.prompt,
      maxTokens: this.maxTokens,
      temperature: this.temperature,
      context: { question: normalized, sources: built.sources },
    });

    const result = this.finish(
      generated.text,
      hits,
      citations,
      generated.usage,
      performance.now() - started,
      false,
    );

    if (this.cacheTtlMs > 0) this.store(key, result);
    return result;
  }

  async *askStream(
    question: string,
    options: { limit?: number; signal?: AbortSignal } = {},
  ): AsyncIterable<AskStreamEvent> {
    const normalized = normalizeQuestion(question);
    if (!normalized) throw new Error("Question is empty");

    const limit = options.limit ?? this.topK;
    const started = performance.now();
    const hits = this.search(normalized, limit);
    const built = buildPrompt(normalized, hits);
    const citations = citationsFor(hits);

    yield { type: "sources", sources: hits, citations };

    let text = "";
    for await (const delta of this.provider.stream({
      system: built.system,
      prompt: built.prompt,
      maxTokens: this.maxTokens,
      temperature: this.temperature,
      signal: options.signal,
      context: { question: normalized, sources: built.sources },
    })) {
      if (!delta) continue;
      text += delta;
      yield { type: "delta", text: delta };
    }

    const result = this.finish(
      text,
      hits,
      citations,
      undefined,
      performance.now() - started,
      false,
    );
    yield { type: "done", result };
  }

  private finish(
    raw: string,
    hits: SearchHit[],
    citations: Citation[],
    usage: AskResult["usage"],
    latencyMs: number,
    cached: boolean,
  ): AskResult {
    const { answer, dropped } = applyCitations(raw, citations);
    const warnings: string[] = [];

    if (dropped.length > 0) {
      warnings.push(
        `Removed ${dropped.length} citation marker${dropped.length === 1 ? "" : "s"} that did not match a source.`,
      );
    }
    const grounded = citations.some((citation) => citation.used);
    if (hits.length === 0) {
      warnings.push("No passage in the library matched this question.");
    } else if (!grounded) {
      warnings.push("The answer did not cite a source; treat it as unverified.");
    }

    return {
      answer: answer || "The model returned an empty answer. Try rephrasing the question.",
      citations,
      sources: hits,
      provider: this.provider.id,
      providerLabel: this.provider.label,
      model: this.provider.model,
      latencyMs: Math.round(latencyMs),
      cached,
      grounded,
      warnings,
      ...(usage ? { usage } : {}),
    };
  }

  private store(key: string, value: AskResult): void {
    if (this.cache.size >= this.cacheSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, value });
  }
}
