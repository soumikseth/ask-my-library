import path from "node:path";

import dotenv from "dotenv";

import { loadCorpus } from "../lib/corpus.js";
import { Rag } from "../lib/rag.js";
import { resolveProvider } from "../providers/index.js";
import { createApp } from "./app.js";

dotenv.config({ quiet: true });

function integer(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} (got "${raw}").`);
  }
  return parsed;
}

function decimal(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a number between ${min} and ${max} (got "${raw}").`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const port = integer("PORT", 8080, 1, 65_535);
  const host = process.env.HOST?.trim() || "0.0.0.0";
  const contentDir = path.resolve(process.env.CONTENT_DIR?.trim() || "content");
  const publicDir = path.resolve(process.env.PUBLIC_DIR?.trim() || "public");

  const corpus = await loadCorpus(contentDir);
  const provider = resolveProvider(process.env);

  const rag = new Rag({
    corpus,
    provider,
    topK: integer("TOP_K", 5, 1, 8),
    maxTokens: integer("MAX_TOKENS", 700, 64, 4096),
    temperature: decimal("TEMPERATURE", 0.2, 0, 2),
    cacheTtlMs: integer("CACHE_TTL_SECONDS", 300, 0, 86_400) * 1000,
  });

  const server = createApp({
    rag,
    publicDir,
    rateLimitPerMinute: integer("RATE_LIMIT_PER_MINUTE", 20, 0, 10_000),
    bodyLimitBytes: integer("MAX_BODY_BYTES", 16_384, 1024, 1_048_576),
  });

  server.listen(port, host, () => {
    const stats = rag.stats;
    console.log(`ask-my-library ${"0.1.0"} listening on http://localhost:${port}`);
    console.log(`provider: ${provider.label} (${provider.id} · ${provider.model})`);
    console.log(`corpus:   ${stats.documents} essays · ${stats.chunks} passages · ${stats.vocabulary} terms`);
    if (provider.kind === "offline") {
      console.log(
        "mode:     offline extractive demo — set GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY or OPENAI_API_KEY for live answers",
      );
    }
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use. Set PORT to a free port.`);
    } else {
      console.error(error.message);
    }
    process.exit(1);
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received, closing server`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
