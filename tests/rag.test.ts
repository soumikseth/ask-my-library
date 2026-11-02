import { describe, expect, it } from "vitest";

import { buildPrompt, citationsFor } from "../src/lib/prompt.js";
import { Rag } from "../src/lib/rag.js";
import type { AskStreamEvent, GenerateRequest, GenerateResult, LlmProvider } from "../src/lib/types.js";
import { FakeProvider } from "../src/providers/fake.js";
import { testCorpus, testRag } from "./helpers.js";

function staticProvider(text: string): LlmProvider {
  return {
    id: "test",
    label: "Test provider",
    model: "test-1",
    kind: "offline",
    complete: (): Promise<GenerateResult> => Promise.resolve({ text, model: "test-1" }),
    async *stream(): AsyncIterable<string> {
      yield text;
    },
  };
}

describe("prompt construction", () => {
  it("numbers sources and puts the question last", async () => {
    const rag = await testRag();
    const hits = rag.search("dead letter queue replay", 4);
    const built = buildPrompt("What is a dead-letter queue?", hits);

    expect(built.sources).toHaveLength(hits.length);
    expect(built.prompt.startsWith("Sources:")).toBe(true);
    expect(built.prompt).toContain("[1]");
    expect(built.prompt.trimEnd().endsWith("Question: What is a dead-letter queue?")).toBe(true);
    expect(built.system).toMatch(/only the sources/i);
    expect(built.system).toMatch(/cite/i);

    const citations = citationsFor(hits);
    expect(citations.map((citation) => citation.n)).toEqual([1, 2, 3, 4]);
    expect(citations[0]?.url).toMatch(/^\/read\/[a-z0-9-]+#[a-z0-9-]+$/);
  });
});

describe("RAG answers", () => {
  it("returns a grounded answer whose citations all resolve", async () => {
    const rag = await testRag();
    const result = await rag.ask("How do I make webhook delivery idempotent?");

    expect(result.answer).toContain("[1]");
    expect(result.grounded).toBe(true);
    expect(result.citations.length).toBeGreaterThan(0);
    expect(result.provider).toBe("fake");
    expect(result.warnings).toEqual([]);

    const corpus = await testCorpus();
    for (const citation of result.citations) {
      expect(corpus.byId.has(citation.id)).toBe(true);
    }
    expect(result.citations.some((citation) => citation.used)).toBe(true);

    for (const match of result.answer.matchAll(/\[(\d{1,2})\]/g)) {
      const n = Number(match[1]);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(result.sources.length);
    }
  });

  it("is deterministic across runs", async () => {
    const rag = await testRag();
    const a = await rag.ask("When do virtual threads not help?");
    const b = await rag.ask("When do virtual threads not help?");
    expect(a.answer).toBe(b.answer);
    expect(a.citations.map((c) => c.id)).toEqual(b.citations.map((c) => c.id));
  });

  it("caches repeat questions for the configured TTL", async () => {
    let now = 1_000;
    const rag = new Rag({
      corpus: await testCorpus(),
      provider: new FakeProvider(),
      cacheTtlMs: 500,
      now: () => now,
    });

    const first = await rag.ask("What is an error budget?");
    const second = await rag.ask("What is an error budget?");
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.answer).toBe(first.answer);

    now += 501;
    const third = await rag.ask("What is an error budget?");
    expect(third.cached).toBe(false);
  });

  it("says when the library does not cover a question", async () => {
    const rag = await testRag();
    const result = await rag.ask("What is the capital of France?");

    expect(result.grounded).toBe(false);
    expect(result.answer).toMatch(/doesn't cover|does not cover/i);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("removes citation markers that point outside the retrieved sources", async () => {
    const rag = new Rag({
      corpus: await testCorpus(),
      provider: staticProvider("A real claim [1] and an invented one [9]."),
    });
    const result = await rag.ask("How do I make webhook delivery idempotent?");

    expect(result.answer).toContain("[1]");
    expect(result.answer).not.toContain("[9]");
    expect(result.warnings.join(" ")).toMatch(/Removed 1 citation/);
    expect(result.citations[0]?.used).toBe(true);
  });

  it("flags an answer with no citations as unverified", async () => {
    const rag = new Rag({
      corpus: await testCorpus(),
      provider: staticProvider("Trust me, it works."),
    });
    const result = await rag.ask("How do I make webhook delivery idempotent?");

    expect(result.grounded).toBe(false);
    expect(result.warnings.join(" ")).toMatch(/did not cite a source/);
  });

  it("rejects an empty question", async () => {
    const rag = await testRag();
    await expect(rag.ask("   ")).rejects.toThrow(/empty/);
  });

  it("streams sources, deltas and a final result", async () => {
    const rag = await testRag();
    const events: AskStreamEvent[] = [];
    let text = "";
    let done: Extract<AskStreamEvent, { type: "done" }> | undefined;

    for await (const event of rag.askStream("What is an anti-corruption layer?")) {
      events.push(event);
      if (event.type === "delta") text += event.text;
      if (event.type === "done") done = event;
    }

    expect(events[0]?.type).toBe("sources");
    expect(done).toBeDefined();
    expect(text).toBe(done!.result.answer);
    expect(done!.result.grounded).toBe(true);
    expect(events.filter((event) => event.type === "delta").length).toBeGreaterThan(1);
  });

  it("passes the retrieved context to the provider", async () => {
    const seen: GenerateRequest[] = [];
    const provider: LlmProvider = {
      id: "spy",
      label: "Spy",
      model: "spy-1",
      kind: "offline",
      complete: (request) => {
        seen.push(request);
        return Promise.resolve({ text: "Answer [1].", model: "spy-1" });
      },
      async *stream(): AsyncIterable<string> {
        yield "Answer [1].";
      },
    };

    const rag = new Rag({ corpus: await testCorpus(), provider });
    await rag.ask("How does backoff work?");

    expect(seen).toHaveLength(1);
    expect(seen[0]?.context?.question).toBe("How does backoff work?");
    expect(seen[0]?.context?.sources.length).toBeGreaterThan(0);
    expect(seen[0]?.prompt).toContain("[1]");
  });
});
