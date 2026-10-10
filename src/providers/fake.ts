import { sentences, tokenize, truncate } from "../lib/text.js";
import type { GenerateRequest, GenerateResult, LlmProvider } from "../lib/types.js";

interface Pick {
  n: number;
  index: number;
  sentence: string;
  score: number;
}

const FALLBACK =
  "The library doesn't cover that question. It contains essays on reliable webhooks, virtual threads in Java 21, database-backed queues, strangler-fig migrations, and API observability.";

/**
 * A deterministic, offline provider. It is not an LLM: it selects the sentences
 * that overlap the question and cites them. That is enough to exercise the whole
 * RAG path (retrieval, prompt, citation mapping, streaming) in tests and demos
 * without an API key.
 */
export class FakeProvider implements LlmProvider {
  readonly id = "fake";
  readonly label = "Offline extractive";
  readonly kind = "offline" as const;
  readonly model = "extractive-v1";

  complete(request: GenerateRequest): Promise<GenerateResult> {
    return Promise.resolve({ text: this.answer(request), model: this.model });
  }

  async *stream(request: GenerateRequest): AsyncIterable<string> {
    const text = this.answer(request);
    const size = 28;
    let offset = 0;
    while (offset < text.length) {
      let end = Math.min(offset + size, text.length);
      if (end < text.length) {
        const space = text.indexOf(" ", end);
        if (space > offset) end = space + 1;
      }
      yield text.slice(offset, end);
      offset = end;
    }
  }

  private answer(request: GenerateRequest): string {
    const question = request.context?.question ?? "";
    const sources = request.context?.sources ?? [];
    if (sources.length === 0) return FALLBACK;

    const query = new Set(tokenize(question));
    if (query.size === 0) return FALLBACK;

    // The retrieval snippet is already centred on the query, so it makes a
    // better demo answer than picking raw sentences out of the section.
    const snippetPicks = sources
      .slice(0, 4)
      .map((source) => {
        const snippet = (source.snippet ?? "").replace(/\s+/g, " ").trim();
        if (!snippet) return null;
        const terms = tokenize(snippet);
        if (terms.length === 0) return null;
        const matched = new Set(terms.filter((term) => query.has(term))).size;
        if (matched === 0) return null;
        return { n: source.n, snippet, score: matched / Math.sqrt(terms.length) };
      })
      .filter((pick): pick is { n: number; snippet: string; score: number } => pick !== null)
      .sort((a, b) => b.score - a.score || a.n - b.n)
      .slice(0, 3);

    if (snippetPicks.length > 0) {
      const bullets = [...snippetPicks]
        .sort((a, b) => a.n - b.n)
        .map((pick) => `- ${truncate(pick.snippet.replace(/^…\s*/, "").replace(/^[-*]\s+/, ""), 300)} [${pick.n}]`);
      return `Here is what the library says:\n\n${bullets.join("\n")}`;
    }

    const picks: Pick[] = [];
    for (const source of sources.slice(0, 4)) {
      for (const [index, sentence] of sentences(source.text).entries()) {
        const terms = tokenize(sentence);
        if (terms.length === 0) continue;
        const matched = new Set(terms.filter((term) => query.has(term))).size;
        if (matched === 0) continue;
        picks.push({
          n: source.n,
          index,
          sentence,
          score: matched / Math.sqrt(terms.length),
        });
      }
    }

    picks.sort((a, b) => b.score - a.score || a.n - b.n || a.index - b.index);

    const chosen: Pick[] = [];
    const perSource = new Map<number, number>();
    const seen = new Set<string>();

    for (const pick of picks) {
      if (chosen.length >= 3) break;
      if (seen.has(pick.sentence)) continue;
      if ((perSource.get(pick.n) ?? 0) >= 2) continue;
      chosen.push(pick);
      seen.add(pick.sentence);
      perSource.set(pick.n, (perSource.get(pick.n) ?? 0) + 1);
    }

    if (chosen.length === 0) return FALLBACK;

    chosen.sort((a, b) => a.n - b.n || a.index - b.index);
    const bullets = chosen.map(
      (pick) => `- ${truncate(pick.sentence.replace(/^[-*]\s+/, ""), 220)} [${pick.n}]`,
    );

    return `Here is what the library says:\n\n${bullets.join("\n")}`;
  }
}
