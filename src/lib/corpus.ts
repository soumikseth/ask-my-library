import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { countWords, slugify } from "./text.js";
import type { Chunk, Corpus, Document } from "./types.js";

const MAX_CHUNK_WORDS = 240;
const MIN_SECTION_WORDS = 8;

interface RawSection {
  heading: string;
  lines: string[];
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function splitLong(text: string): string[] {
  if (countWords(text) <= MAX_CHUNK_WORDS) return [text];

  const parts: string[] = [];
  let current: string[] = [];
  let currentWords = 0;

  const push = (piece: string) => {
    const pieceWords = countWords(piece);
    if (currentWords > 0 && currentWords + pieceWords > MAX_CHUNK_WORDS) {
      parts.push(current.join("\n\n"));
      current = [];
      currentWords = 0;
    }
    current.push(piece);
    currentWords += pieceWords;
  };

  for (const paragraph of splitParagraphs(text)) {
    if (countWords(paragraph) > MAX_CHUNK_WORDS) {
      for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) push(sentence);
    } else {
      push(paragraph);
    }
  }
  if (current.length > 0) parts.push(current.join("\n\n"));
  return parts.filter((p) => p.trim().length > 0);
}

function sectionsOf(markdown: string): { title: string; sections: RawSection[] } {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title = "";
  let titleSeen = false;
  const sections: RawSection[] = [];
  let current: RawSection = { heading: "Overview", lines: [] };

  for (const line of lines) {
    const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (h1 && !titleSeen) {
      title = h1[1] ?? "";
      titleSeen = true;
      continue;
    }
    const h2 = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h2) {
      sections.push(current);
      current = { heading: (h2[1] ?? "").trim(), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  sections.push(current);

  return { title, sections };
}

export function parseDocument(relativePath: string, markdown: string): Document {
  const slug = slugify(path.basename(relativePath).replace(/\.md$/i, ""));
  const { title: rawTitle, sections } = sectionsOf(markdown);
  const title = rawTitle.trim() || slug;
  const chunks: Chunk[] = [];
  const usedAnchors = new Set<string>();
  let order = 0;

  for (const section of sections) {
    const body = section.lines.join("\n").trim();
    if (!body) continue;

    const heading = section.heading.trim() || "Overview";
    const isIntro = heading === "Overview" && chunks.length === 0;
    if (isIntro && countWords(body) < MIN_SECTION_WORDS) continue;
    if (countWords(body) < 3) continue;

    const baseAnchor = slugify(heading);
    const parts = splitLong(body);

    for (const [index, part] of parts.entries()) {
      const base = index === 0 ? baseAnchor : `${baseAnchor}-${index + 1}`;
      let anchor = base;
      let suffix = 2;
      while (usedAnchors.has(anchor)) {
        anchor = `${base}-${suffix++}`;
      }
      usedAnchors.add(anchor);

      chunks.push({
        id: `${slug}#${anchor}`,
        documentPath: relativePath,
        documentSlug: slug,
        documentTitle: title,
        heading,
        anchor,
        text: part,
        order: order++,
        words: countWords(part),
      });
    }
  }

  if (chunks.length === 0) {
    throw new Error(`No indexable content in ${relativePath}`);
  }

  return { path: relativePath, slug, title, markdown, chunks };
}

export async function loadCorpus(dir: string): Promise<Corpus> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  if (files.length === 0) {
    throw new Error(`No Markdown files found in ${dir}`);
  }

  const documents: Document[] = [];
  for (const file of files) {
    const markdown = await readFile(path.join(dir, file), "utf8");
    documents.push(parseDocument(file, markdown));
  }

  const chunks = documents.flatMap((doc) => doc.chunks);
  const byId = new Map<string, Chunk>();
  const bySlug = new Map<string, Document>();

  for (const doc of documents) {
    if (bySlug.has(doc.slug)) throw new Error(`Duplicate document slug: ${doc.slug}`);
    bySlug.set(doc.slug, doc);
  }
  for (const chunk of chunks) {
    if (byId.has(chunk.id)) throw new Error(`Duplicate chunk id: ${chunk.id}`);
    byId.set(chunk.id, chunk);
  }

  return { documents, chunks, byId, bySlug };
}
