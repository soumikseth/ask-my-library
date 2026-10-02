import { sentences, tokenize, truncate } from "./text.js";
import type { Chunk, SearchHit } from "./types.js";

export interface SearchIndexOptions {
  k1?: number;
  b?: number;
  /** Field weights applied to term frequencies. */
  headingWeight?: number;
  titleWeight?: number;
}

export interface SearchIndex {
  readonly size: number;
  readonly vocabulary: number;
  search(query: string, limit?: number): SearchHit[];
}

interface IndexedChunk {
  chunk: Chunk;
  tf: Map<string, number>;
  length: number;
}

function addTerms(target: Map<string, number>, text: string, weight: number): void {
  for (const term of tokenize(text)) {
    target.set(term, (target.get(term) ?? 0) + weight);
  }
}

function snippetFor(chunk: Chunk, queryTerms: Set<string>): string {
  const parts = sentences(chunk.text);
  if (parts.length === 0) return truncate(chunk.text, 260);

  const scored = parts.map((sentence, index) => {
    const terms = tokenize(sentence);
    if (terms.length === 0) return { index, sentence, score: 0 };
    const matched = terms.filter((t) => queryTerms.has(t)).length;
    return { index, sentence, score: matched / Math.sqrt(terms.length) };
  });

  const ranked = [...scored].sort((a, b) => b.score - a.score || a.index - b.index);
  const best = ranked[0];
  if (!best || best.score === 0) return truncate(parts[0] ?? chunk.text, 260);

  const picked = new Set<number>([best.index]);
  let text = best.sentence;
  let before = best.index - 1;
  let after = best.index + 1;

  while (text.length < 220 && (before >= 0 || after < parts.length)) {
    if (before >= 0) {
      const candidate = parts[before];
      if (candidate && text.length + candidate.length <= 300) {
        text = `${candidate} ${text}`;
        picked.add(before);
        before -= 1;
      } else {
        before = -1;
      }
    }
    if (after < parts.length && text.length < 220) {
      const candidate = parts[after];
      if (candidate && text.length + candidate.length <= 300) {
        text = `${text} ${candidate}`;
        picked.add(after);
        after += 1;
      } else {
        after = parts.length;
      }
    } else {
      break;
    }
  }

  const prefix = picked.has(0) ? "" : "…";
  return prefix + truncate(text, 300);
}

export function buildIndex(chunks: Chunk[], options: SearchIndexOptions = {}): SearchIndex {
  const k1 = options.k1 ?? 1.4;
  const b = options.b ?? 0.75;
  const headingWeight = options.headingWeight ?? 2.5;
  const titleWeight = options.titleWeight ?? 1.2;

  const docs: IndexedChunk[] = chunks.map((chunk) => {
    const tf = new Map<string, number>();
    addTerms(tf, chunk.heading, headingWeight);
    addTerms(tf, chunk.documentTitle, titleWeight);
    addTerms(tf, chunk.text, 1);
    return { chunk, tf, length: Math.max(chunk.words, 1) };
  });

  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const term of doc.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const totalLength = docs.reduce((sum, doc) => sum + doc.length, 0);
  const avgLength = docs.length > 0 ? totalLength / docs.length : 1;

  function idf(term: string): number {
    const n = df.get(term) ?? 0;
    return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  }

  return {
    size: docs.length,
    vocabulary: df.size,

    search(query: string, limit = 6): SearchHit[] {
      const queryTerms = [...new Set(tokenize(query))];
      if (queryTerms.length === 0 || docs.length === 0) return [];

      const hits: SearchHit[] = [];
      for (const doc of docs) {
        let score = 0;
        const matched: string[] = [];

        for (const term of queryTerms) {
          const freq = doc.tf.get(term);
          if (!freq) continue;
          matched.push(term);
          const denominator = freq + k1 * (1 - b + (b * doc.length) / avgLength);
          score += idf(term) * ((freq * (k1 + 1)) / denominator);
        }

        if (score <= 0) continue;

        // Reward passages that cover more of the query, without letting a long
        // tail of rare terms dominate a precise hit.
        const coverage = matched.length / queryTerms.length;
        score *= 1 + 0.25 * coverage;

        hits.push({
          chunk: doc.chunk,
          score,
          matchedTerms: matched,
          snippet: snippetFor(doc.chunk, new Set(queryTerms)),
        });
      }

      return hits
        .sort((a, b2) => b2.score - a.score || a.chunk.order - b2.chunk.order)
        .slice(0, Math.max(1, limit));
    },
  };
}
