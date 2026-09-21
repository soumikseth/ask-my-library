import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadCorpus, parseDocument } from "../src/lib/corpus.js";

describe("corpus", () => {
  it("indexes every bundled essay into stable, unique passages", async () => {
    const corpus = await loadCorpus(path.resolve("content"));

    expect(corpus.documents).toHaveLength(5);
    expect(corpus.chunks.length).toBeGreaterThanOrEqual(20);

    for (const chunk of corpus.chunks) {
      expect(chunk.id).toBe(`${chunk.documentSlug}#${chunk.anchor}`);
      expect(chunk.words).toBeGreaterThan(2);
      expect(chunk.text.trim().length).toBeGreaterThan(0);
      expect(chunk.documentTitle.length).toBeGreaterThan(0);
    }

    const ids = corpus.chunks.map((chunk) => chunk.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(corpus.bySlug.get("reliable-webhooks")?.title).toMatch(/webhooks/i);
    expect(corpus.byId.get("reliable-webhooks#sign-every-payload")).toBeDefined();
    expect(corpus.bySlug.size).toBe(corpus.documents.length);
  });

  it("splits long sections and keeps anchors unique", () => {
    const paragraphs = Array.from(
      { length: 12 },
      (_, index) => `Paragraph ${index} ${"word ".repeat(60)}`,
    ).join("\n\n");

    const markdown = `# Long essay\n\nIntro text.\n\n## Repeated\n\n${paragraphs}\n\n## Repeated\n\nA short second section with enough words to be indexed.`;

    const doc = parseDocument("long.md", markdown);
    const anchors = doc.chunks.map((chunk) => chunk.anchor);

    expect(doc.chunks.length).toBeGreaterThan(2);
    expect(new Set(anchors).size).toBe(anchors.length);
    expect(doc.chunks.filter((chunk) => chunk.heading === "Repeated").length).toBeGreaterThan(2);
    expect(doc.chunks.every((chunk) => chunk.words <= 241)).toBe(true);
  });

  it("drops an empty introduction but keeps named sections", () => {
    const doc = parseDocument(
      "intro.md",
      "# A title\n\n## First section\n\nThis section has several real words in it.",
    );
    expect(doc.chunks.map((chunk) => chunk.heading)).toEqual(["First section"]);
  });

  it("rejects a document with nothing indexable", () => {
    expect(() => parseDocument("empty.md", "# Only a title\n")).toThrow(/No indexable content/);
  });

  it("loads a directory and rejects an empty one", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ask-my-library-"));
    try {
      await writeFile(
        path.join(dir, "one.md"),
        "# Essay one\n\n## A section\n\nEnough words here to be worth retrieving.",
        "utf8",
      );
      const corpus = await loadCorpus(dir);
      expect(corpus.documents).toHaveLength(1);
      expect(corpus.chunks[0]?.documentSlug).toBe("one");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    const empty = await mkdtemp(path.join(tmpdir(), "ask-my-library-empty-"));
    try {
      await expect(loadCorpus(empty)).rejects.toThrow(/No Markdown files/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
