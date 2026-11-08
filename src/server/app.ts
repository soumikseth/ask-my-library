import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";

import { marked } from "marked";

import type { Rag } from "../lib/rag.js";
import { slugify } from "../lib/text.js";
import type { AskResult, SearchHit } from "../lib/types.js";
import { ProviderError } from "../providers/errors.js";

const VERSION = "0.1.0";

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/reader.js": { file: "reader.js", type: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  take(key: string): { allowed: boolean; retryAfterSeconds: number } {
    if (this.limit <= 0) return { allowed: true, retryAfterSeconds: 0 };
    const time = this.now();
    const cutoff = time - this.windowMs;
    const existing = (this.hits.get(key) ?? []).filter((at) => at > cutoff);

    if (existing.length >= this.limit) {
      const oldest = existing[0] ?? time;
      const retry = Math.max(1, Math.ceil((oldest + this.windowMs - time) / 1000));
      this.hits.set(key, existing);
      return { allowed: false, retryAfterSeconds: retry };
    }

    existing.push(time);
    this.hits.set(key, existing);

    if (this.hits.size > 5000) {
      for (const [candidate, times] of this.hits) {
        if (times.every((at) => at <= cutoff)) this.hits.delete(candidate);
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export interface AppOptions {
  rag: Rag;
  publicDir: string;
  rateLimitPerMinute?: number;
  rateLimitWindowMs?: number;
  bodyLimitBytes?: number;
  now?: () => number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdown(markdown: string): string {
  const parsed = marked.parse(markdown, { async: false });
  const html = typeof parsed === "string" ? parsed : "";

  // The page prints its own <h1>, and every heading gets a stable id so
  // citation links like /read/slug#heading land on the right passage.
  return html
    .replace(/<h1[\s\S]*?<\/h1>/, "")
    .replace(/<h([2-6])>([\s\S]*?)<\/h\1>/g, (_match, depth: string, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, "");
      return `<h${depth} id="${slugify(text)}">${inner}</h${depth}>`;
    });
}

function readerPage(title: string, body: string, meta: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} — ask-my-library</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css">
</head>
<body class="reader-body">
<header class="reader-top">
  <a href="/">← ask-my-library</a>
  <span>${escapeHtml(meta)}</span>
</header>
<main class="reader">
  <p class="eyebrow">From the library</p>
  <h1>${escapeHtml(title)}</h1>
  ${body}
</main>
<footer class="reader-foot">
  <a href="/">Ask a question about this essay</a>
</footer>
<script src="/reader.js" defer></script>
</body>
</html>`;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload).toString(),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendError(res: http.ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  sendJson(res, status, { error: { code, message } });
}

function serialiseHit(hit: SearchHit): Record<string, unknown> {
  return {
    id: hit.chunk.id,
    title: hit.chunk.documentTitle,
    heading: hit.chunk.heading,
    path: hit.chunk.documentPath,
    url: `/read/${hit.chunk.documentSlug}#${hit.chunk.anchor}`,
    score: Number(hit.score.toFixed(4)),
    matchedTerms: hit.matchedTerms,
    snippet: hit.snippet,
  };
}

async function readJson(req: http.IncomingMessage, limit: number): Promise<unknown> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, "too_large", `Request body is limited to ${limit} bytes.`);
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > limit) {
      throw new HttpError(413, "too_large", `Request body is limited to ${limit} bytes.`);
    }
    chunks.push(buffer);
  }

  if (size === 0) throw new HttpError(400, "empty_body", "Send a JSON body.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_json", "The request body is not valid JSON.");
  }
  return parsed;
}

function parseAskBody(body: unknown, defaultLimit: number): { question: string; limit: number } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_body", "Send a JSON object with a question.");
  }
  const record = body as Record<string, unknown>;
  if (typeof record.question !== "string") {
    throw new HttpError(400, "invalid_body", "`question` must be a string.");
  }

  const question = record.question.replace(/\s+/g, " ").trim();
  if (question.length < 3) {
    throw new HttpError(400, "question_too_short", "Ask a question with at least 3 characters.");
  }
  if (question.length > 800) {
    throw new HttpError(400, "question_too_long", "Questions are limited to 800 characters.");
  }

  let limit = defaultLimit;
  if (record.topK !== undefined) {
    if (typeof record.topK !== "number" || !Number.isInteger(record.topK)) {
      throw new HttpError(400, "invalid_body", "`topK` must be an integer.");
    }
    limit = Math.min(8, Math.max(1, record.topK));
  }

  return { question, limit };
}

function parseSearchBody(body: unknown): string {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_body", "Send a JSON object with a query.");
  }
  const query = (body as Record<string, unknown>).query;
  if (typeof query !== "string") {
    throw new HttpError(400, "invalid_body", "`query` must be a string.");
  }
  const trimmed = query.replace(/\s+/g, " ").trim();
  if (trimmed.length < 2) throw new HttpError(400, "query_too_short", "Query is too short.");
  if (trimmed.length > 300) throw new HttpError(400, "query_too_long", "Query is too long.");
  return trimmed;
}

export function createApp(options: AppOptions): http.Server {
  const { rag, publicDir } = options;
  const now = options.now ?? Date.now;
  const bodyLimit = options.bodyLimitBytes ?? 16_384;
  const limiter = new RateLimiter(
    options.rateLimitPerMinute ?? 20,
    options.rateLimitWindowMs ?? 60_000,
    now,
  );
  const startedAt = now();

  async function serveStatic(
    res: http.ServerResponse,
    pathname: string,
    head: boolean,
  ): Promise<void> {
    const entry = STATIC_FILES[pathname];
    if (!entry) {
      sendError(res, 404, "not_found", "Not found.");
      return;
    }
    try {
      const content = await readFile(path.join(publicDir, entry.file));
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": entry.type,
        "Content-Length": content.length.toString(),
        "Cache-Control": entry.file === "index.html" ? "no-cache" : "public, max-age=300",
      });
      res.end(head ? undefined : content);
    } catch {
      sendError(res, 500, "static_missing", `Missing static asset: ${entry.file}`);
    }
  }

  async function serveReader(res: http.ServerResponse, slug: string): Promise<void> {
    const doc = rag.corpus.bySlug.get(slug);
    if (!doc) {
      sendError(res, 404, "not_found", "That essay is not in the library.");
      return;
    }
    const words = doc.chunks.reduce((sum, chunk) => sum + chunk.words, 0);
    const html = readerPage(
      doc.title,
      renderMarkdown(doc.markdown),
      `${doc.chunks.length} passages · ${words} words`,
    );
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    });
    res.end(html);
  }

  async function handleAsk(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ip = req.socket.remoteAddress ?? "unknown";
    const gate = limiter.take(ip);
    if (!gate.allowed) {
      res.setHeader("Retry-After", gate.retryAfterSeconds.toString());
      sendError(
        res,
        429,
        "rate_limited",
        `Too many questions. Try again in ${gate.retryAfterSeconds}s.`,
      );
      return;
    }

    const body = await readJson(req, bodyLimit);
    const { question, limit } = parseAskBody(body, rag.topK);

    const result = await rag.ask(question, limit);
    console.log(
      JSON.stringify({
        event: "ask",
        provider: result.provider,
        sources: result.citations.length,
        grounded: result.grounded,
        cached: result.cached,
        latencyMs: result.latencyMs,
      }),
    );
    sendJson(res, 200, { ...result, question });
  }

  async function handleStream(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ip = req.socket.remoteAddress ?? "unknown";
    const gate = limiter.take(ip);
    if (!gate.allowed) {
      res.setHeader("Retry-After", gate.retryAfterSeconds.toString());
      sendError(
        res,
        429,
        "rate_limited",
        `Too many questions. Try again in ${gate.retryAfterSeconds}s.`,
      );
      return;
    }

    const body = await readJson(req, bodyLimit);
    const { question, limit } = parseAskBody(body, rag.topK);

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const controller = new AbortController();
    res.on("close", () => controller.abort());

    const write = (event: string, data: unknown): void => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      for await (const item of rag.askStream(question, { limit, signal: controller.signal })) {
        if (item.type === "sources") {
          write("sources", {
            sources: item.sources.map(serialiseHit),
            citations: item.citations.map((citation) => ({
              ...citation,
              url: citation.url,
            })),
          });
        } else if (item.type === "delta") {
          write("delta", { text: item.text });
        } else {
          const done: AskResult = item.result;
          write("done", {
            ...done,
            sources: done.sources.map(serialiseHit),
            question,
          });
        }
      }
      res.end();
    } catch (error) {
      if (controller.signal.aborted) {
        res.end();
        return;
      }
      const message = error instanceof ProviderError ? error.message : "The answer stream failed.";
      write("error", { code: "stream_failed", message });
      res.end();
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendError(res, 400, "bad_path", "Malformed path.");
      return;
    }

    const method = req.method ?? "GET";

    if (pathname === "/api/health" && method === "GET") {
      const provider = rag.provider;
      sendJson(res, 200, {
        status: "ok",
        provider: { id: provider.id, label: provider.label, model: provider.model, kind: provider.kind },
        stats: rag.stats,
        uptimeSeconds: Math.round((now() - startedAt) / 1000),
        version: VERSION,
        rateLimitPerMinute: options.rateLimitPerMinute ?? 20,
      });
      return;
    }

    if (pathname === "/api/documents" && method === "GET") {
      sendJson(res, 200, {
        documents: rag.corpus.documents.map((doc) => ({
          slug: doc.slug,
          title: doc.title,
          path: doc.path,
          passages: doc.chunks.length,
          words: doc.chunks.reduce((sum, chunk) => sum + chunk.words, 0),
        })),
      });
      return;
    }

    const docMatch = /^\/api\/documents\/([a-z0-9-]+)$/.exec(pathname);
    if (docMatch && method === "GET") {
      const doc = rag.corpus.bySlug.get(docMatch[1] ?? "");
      if (!doc) {
        sendError(res, 404, "not_found", "That document is not in the library.");
        return;
      }
      sendJson(res, 200, {
        document: {
          slug: doc.slug,
          title: doc.title,
          path: doc.path,
          markdown: doc.markdown,
          passages: doc.chunks.map((chunk) => ({
            id: chunk.id,
            heading: chunk.heading,
            anchor: chunk.anchor,
            words: chunk.words,
          })),
        },
      });
      return;
    }

    if (pathname === "/api/search") {
      if (method !== "POST") {
        res.setHeader("Allow", "POST");
        sendError(res, 405, "method_not_allowed", "Use POST for search.");
        return;
      }
      const body = await readJson(req, bodyLimit);
      const query = parseSearchBody(body);
      const hits = rag.search(query, 8);
      sendJson(res, 200, { query, hits: hits.map(serialiseHit) });
      return;
    }

    if (pathname === "/api/ask" || pathname === "/api/ask/stream") {
      if (method !== "POST") {
        res.setHeader("Allow", "POST");
        sendError(res, 405, "method_not_allowed", "Use POST for questions.");
        return;
      }
      if (pathname === "/api/ask/stream") {
        await handleStream(req, res);
      } else {
        await handleAsk(req, res);
      }
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendError(res, 404, "not_found", "No such API route.");
      return;
    }

    const readMatch = /^\/read\/([a-z0-9-]+)$/.exec(pathname);
    if (readMatch && method === "GET") {
      await serveReader(res, readMatch[1] ?? "");
      return;
    }

    if (method === "GET" || method === "HEAD") {
      await serveStatic(res, pathname, method === "HEAD");
      return;
    }

    sendError(res, 405, "method_not_allowed", "Method not allowed.");
  }

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        if (error.status === 413) res.setHeader("Connection", "close");
        sendError(res, error.status, error.code, error.message);
        return;
      }
      if (error instanceof ProviderError) {
        const status = error.status === 429 ? 429 : 502;
        sendError(res, status, "provider_error", error.message);
        return;
      }
      console.error(JSON.stringify({ event: "unhandled", message: String(error) }));
      sendError(res, 500, "internal_error", "Something went wrong while answering.");
    });
  });

  server.requestTimeout = 90_000;
  server.headersTimeout = 15_000;
  return server;
}
