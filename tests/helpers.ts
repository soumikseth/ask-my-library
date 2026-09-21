import path from "node:path";

import { loadCorpus } from "../src/lib/corpus.js";
import type { Corpus } from "../src/lib/types.js";
import { Rag } from "../src/lib/rag.js";
import { FakeProvider } from "../src/providers/fake.js";

export async function testCorpus(): Promise<Corpus> {
  return loadCorpus(path.resolve("content"));
}

export async function testRag(options: { topK?: number; cacheTtlMs?: number } = {}): Promise<Rag> {
  return new Rag({
    corpus: await testCorpus(),
    provider: new FakeProvider(),
    topK: options.topK ?? 5,
    cacheTtlMs: options.cacheTtlMs ?? 0,
  });
}
