export interface Chunk {
  /** Stable id: `{documentSlug}#{anchor}`. */
  id: string;
  documentPath: string;
  documentSlug: string;
  documentTitle: string;
  heading: string;
  anchor: string;
  /** Markdown body of the section, without the heading line. */
  text: string;
  order: number;
  words: number;
}

export interface Document {
  path: string;
  slug: string;
  title: string;
  markdown: string;
  chunks: Chunk[];
}

export interface Corpus {
  documents: Document[];
  chunks: Chunk[];
  byId: Map<string, Chunk>;
  bySlug: Map<string, Document>;
}

export interface SearchHit {
  chunk: Chunk;
  score: number;
  matchedTerms: string[];
  snippet: string;
}

export interface Citation {
  /** 1-based marker used in the answer, e.g. `[2]`. */
  n: number;
  id: string;
  title: string;
  heading: string;
  path: string;
  url: string;
  snippet: string;
  used: boolean;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface PromptSource {
  n: number;
  title: string;
  heading: string;
  text: string;
  /** Query-centred excerpt used by the offline provider. */
  snippet?: string;
}

export interface BuiltPrompt {
  system: string;
  prompt: string;
  sources: PromptSource[];
}

export interface GenerateRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /**
   * Structured retrieval context. Hosted providers ignore it; the offline
   * provider uses it to build a deterministic extractive answer.
   */
  context?: {
    question: string;
    sources: PromptSource[];
  };
}

export interface GenerateResult {
  text: string;
  model: string;
  usage?: TokenUsage;
}

export interface LlmProvider {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  readonly kind: "hosted" | "local" | "offline";
  complete(request: GenerateRequest): Promise<GenerateResult>;
  stream(request: GenerateRequest): AsyncIterable<string>;
}

export interface AskResult {
  answer: string;
  citations: Citation[];
  sources: SearchHit[];
  provider: string;
  providerLabel: string;
  model: string;
  latencyMs: number;
  cached: boolean;
  grounded: boolean;
  warnings: string[];
  usage?: TokenUsage;
}

export type AskStreamEvent =
  | { type: "sources"; sources: SearchHit[]; citations: Citation[] }
  | { type: "delta"; text: string }
  | { type: "done"; result: AskResult };
