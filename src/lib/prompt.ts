import type { BuiltPrompt, Citation, PromptSource, SearchHit } from "./types.js";

const SYSTEM = `You answer questions about a small engineering library using only the numbered sources provided.

Rules:
- Use only the sources. Do not use outside knowledge.
- Cite the source of every factual claim with its bracketed number, like [1] or [2][3].
- Put the citation immediately after the claim it supports.
- If the sources do not answer the question, say so plainly and suggest what is covered. Do not guess.
- Keep the answer under 180 words.
- Prefer concrete specifics from the sources over generalities.
- Output Markdown: short paragraphs or a bulleted list. No headings.`;

export function citationsFor(hits: SearchHit[]): Citation[] {
  return hits.map((hit, index) => ({
    n: index + 1,
    id: hit.chunk.id,
    title: hit.chunk.documentTitle,
    heading: hit.chunk.heading,
    path: hit.chunk.documentPath,
    url: `/read/${hit.chunk.documentSlug}#${hit.chunk.anchor}`,
    snippet: hit.snippet,
    used: false,
  }));
}

export function buildPrompt(question: string, hits: SearchHit[]): BuiltPrompt {
  const sources: PromptSource[] = hits.map((hit, index) => ({
    n: index + 1,
    title: hit.chunk.documentTitle,
    heading: hit.chunk.heading,
    text: hit.chunk.text.trim(),
    snippet: hit.snippet,
  }));

  const blocks = sources.map(
    (source) => `[${source.n}] ${source.title} › ${source.heading}\n${source.text}`,
  );

  return {
    system: SYSTEM,
    prompt: `Sources:\n\n${blocks.join("\n\n")}\n\nQuestion: ${question}`,
    sources,
  };
}
