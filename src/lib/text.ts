const STOPWORDS = new Set([
  "a", "about", "above", "after", "again", "against", "all", "also", "am", "an",
  "and", "any", "are", "as", "at", "be", "because", "been", "before", "being",
  "below", "between", "both", "but", "by", "can", "could", "did", "do", "does",
  "doing", "down", "during", "each", "few", "for", "from", "further", "had",
  "has", "have", "having", "he", "her", "here", "hers", "herself", "him",
  "himself", "his", "how", "i", "if", "in", "into", "is", "it", "its", "itself",
  "just", "me", "more", "most", "my", "myself", "no", "nor", "not", "now", "of",
  "off", "on", "once", "only", "or", "other", "our", "ours", "ourselves", "out",
  "over", "own", "same", "she", "should", "so", "some", "such", "than", "that",
  "the", "their", "theirs", "them", "themselves", "then", "there", "these",
  "they", "this", "those", "through", "to", "too", "under", "until", "up",
  "very", "was", "we", "were", "what", "when", "where", "which", "while", "who",
  "whom", "why", "will", "with", "would", "you", "your", "yours", "yourself",
  "yourselves",
]);

/** Words that end in -ing/-ed but are not inflections. */
const STEM_GUARDS = new Set([
  "during", "nothing", "something", "everything", "anything", "being", "thing",
  "string", "spring", "bring", "ring", "king", "sing", "wing", "morning",
  "evening", "building", "wedding", "meeting", "setting", "routing", "caching",
  "logging", "testing", "sorting", "billing", "scheduling",
]);

function undouble(word: string): string {
  const a = word.at(-1);
  const b = word.at(-2);
  if (a && a === b && a !== "l" && a !== "s" && a !== "e") return word.slice(0, -1);
  return word;
}

/** Small, predictable stemmer: plurals and the most common verb endings. */
export function stem(word: string): string {
  if (STEM_GUARDS.has(word)) return word;
  let w = word;

  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("s") && !/(ss|us|is|ous)$/.test(w) && w.length > 3) w = w.slice(0, -1);

  if (w.endsWith("ing") && w.length > 6) {
    const base = undouble(w.slice(0, -3));
    return /(at|iz|bl|ic)$/.test(base) ? base + "e" : base;
  }
  if (w.endsWith("ed") && w.length > 5) {
    let base = undouble(w.slice(0, -2));
    if (base.endsWith("i")) base = base.slice(0, -1) + "y";
    return /(at|iz|bl|ic)$/.test(base) ? base + "e" : base;
  }
  return w;
}

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w.length > 0);
}

export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of words(text)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    const t = stem(raw);
    if (t.length < 2 || STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

export function countWords(text: string): number {
  return words(text).length;
}

export function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

/** Strip the lightest markdown syntax so snippets read as prose. */
export function toPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sentences(markdown: string): string[] {
  return toPlainText(markdown)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const boundary = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("."));
  return `${cut.slice(0, boundary > max * 0.6 ? boundary : max).trimEnd()}…`;
}
