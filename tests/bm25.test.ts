import { describe, expect, it } from "vitest";

import { buildIndex } from "../src/lib/bm25.js";
import { testCorpus, testRag } from "./helpers.js";

describe("BM25 retrieval", () => {
  it("finds the right essay for a concrete question", async () => {
    const rag = await testRag();
    const cases: Array<[string, string]> = [
      ["How do I make webhook delivery idempotent?", "reliable-webhooks"],
      ["Why sign the timestamp together with the body?", "reliable-webhooks"],
      ["When do virtual threads not help with pinning?", "java-21-virtual-threads"],
      ["How does a strangler-fig migration roll back?", "strangler-fig-migrations"],
      ["How does SELECT FOR UPDATE SKIP LOCKED claim a job?", "db-backed-queue"],
      ["What is an error budget burn rate?", "api-observability"],
    ];

    for (const [question, expected] of cases) {
      const hits = rag.search(question, 3);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.map((hit) => hit.chunk.documentSlug)).toContain(expected);
      expect(hits[0]?.score).toBeGreaterThan(0);
    }
  });

  it("returns scored hits in descending order and respects the limit", async () => {
    const corpus = await testCorpus();
    const index = buildIndex(corpus.chunks);
    const hits = index.search("queue retry dead letter", 4);

    expect(hits).toHaveLength(4);
    for (let i = 1; i < hits.length; i += 1) {
      expect(hits[i - 1]!.score).toBeGreaterThanOrEqual(hits[i]!.score);
    }
    expect(hits[0]?.chunk.documentSlug).toMatch(/db-backed-queue|reliable-webhooks/);
  });

  it("returns no hits for an empty or stopword-only query", async () => {
    const corpus = await testCorpus();
    const index = buildIndex(corpus.chunks);

    expect(index.search("")).toEqual([]);
    expect(index.search("the and of to")).toEqual([]);
  });

  it("prefers a heading match over a passing mention", async () => {
    const rag = await testRag();
    const hits = rag.search("replay is a product feature", 3);
    expect(hits[0]?.chunk.id).toBe("reliable-webhooks#replay-is-a-product-feature");
  });

  it("builds a readable snippet with no markup", async () => {
    const rag = await testRag();
    const [hit] = rag.search("signature timestamp raw bytes", 1);

    expect(hit).toBeDefined();
    expect(hit!.snippet.length).toBeGreaterThan(40);
    expect(hit!.snippet.length).toBeLessThanOrEqual(305);
    expect(hit!.snippet).not.toContain("```");
    expect(hit!.matchedTerms.length).toBeGreaterThan(0);
  });
});
