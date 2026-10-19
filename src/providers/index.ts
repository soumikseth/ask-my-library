import type { LlmProvider } from "../lib/types.js";
import { ProviderError } from "./errors.js";
import { FakeProvider } from "./fake.js";
import { GeminiProvider } from "./gemini.js";
import { OpenAICompatibleProvider } from "./openai-compatible.js";

export type ProviderId = "gemini" | "groq" | "openrouter" | "openai" | "ollama" | "fake";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  model: string;
  kind: "hosted" | "local" | "offline";
  configured: boolean;
  selected: boolean;
}

const LABELS: Record<ProviderId, string> = {
  gemini: "Google Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  ollama: "Ollama (local)",
  fake: "Offline extractive",
};

const DEFAULT_MODELS: Record<ProviderId, string> = {
  gemini: "gemini-2.5-flash",
  groq: "llama-3.3-70b-versatile",
  openrouter: "meta-llama/llama-3.3-70b-instruct:free",
  openai: "gpt-4o-mini",
  ollama: "llama3.2",
  fake: "extractive-v1",
};

const KEY_ENV: Record<ProviderId, string | null> = {
  gemini: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  ollama: null,
  fake: null,
};

const MODEL_ENV: Record<ProviderId, string> = {
  gemini: "GEMINI_MODEL",
  groq: "GROQ_MODEL",
  openrouter: "OPENROUTER_MODEL",
  openai: "OPENAI_MODEL",
  ollama: "OLLAMA_MODEL",
  fake: "",
};

function value(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function modelFor(env: NodeJS.ProcessEnv, id: ProviderId): string {
  const envName = MODEL_ENV[id];
  return (envName ? value(env, envName) : undefined) ?? DEFAULT_MODELS[id];
}

function timeoutFor(env: NodeJS.ProcessEnv): number {
  const parsed = Number(value(env, "PROVIDER_TIMEOUT_MS"));
  return Number.isFinite(parsed) && parsed >= 1000 ? parsed : 30_000;
}

function apiKeyFor(env: NodeJS.ProcessEnv, id: ProviderId): string | undefined {
  const name = KEY_ENV[id];
  return name ? value(env, name) : undefined;
}

function autoProvider(env: NodeJS.ProcessEnv): ProviderId {
  for (const id of ["gemini", "groq", "openrouter", "openai"] as const) {
    if (apiKeyFor(env, id)) return id;
  }
  if (value(env, "OLLAMA_AUTO") === "true") return "ollama";
  return "fake";
}

function selectedId(env: NodeJS.ProcessEnv): ProviderId {
  const requested = (value(env, "LLM_PROVIDER") ?? "auto").toLowerCase();
  if (requested === "auto") return autoProvider(env);
  if (requested in LABELS) return requested as ProviderId;
  throw new ProviderError(
    "config",
    `Unknown LLM_PROVIDER "${requested}". Use auto, ${Object.keys(LABELS).join(", ")}.`,
  );
}

export function listProviders(env: NodeJS.ProcessEnv = process.env): ProviderInfo[] {
  const selected = selectedId(env);
  return (Object.keys(LABELS) as ProviderId[]).map((id) => {
    const keyName = KEY_ENV[id];
    const configured = keyName === null ? id === "fake" || id === "ollama" : Boolean(apiKeyFor(env, id));
    return {
      id,
      label: LABELS[id],
      model: modelFor(env, id),
      kind: id === "fake" ? "offline" : id === "ollama" ? "local" : "hosted",
      configured,
      selected: id === selected,
    };
  });
}

export function resolveProvider(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const id = selectedId(env);
  const model = modelFor(env, id);
  const timeoutMs = timeoutFor(env);
  const key = apiKeyFor(env, id);

  if (KEY_ENV[id] && !key) {
    throw new ProviderError(
      id,
      `${LABELS[id]} is selected but ${KEY_ENV[id]} is not set. Add the key or use LLM_PROVIDER=auto.`,
    );
  }

  switch (id) {
    case "gemini":
      return new GeminiProvider({ apiKey: key as string, model, timeoutMs });
    case "groq":
      return new OpenAICompatibleProvider({
        id,
        label: LABELS[id],
        model,
        baseUrl: value(env, "GROQ_BASE_URL") ?? "https://api.groq.com/openai/v1",
        apiKey: key,
        timeoutMs,
      });
    case "openrouter":
      return new OpenAICompatibleProvider({
        id,
        label: LABELS[id],
        model,
        baseUrl: value(env, "OPENROUTER_BASE_URL") ?? "https://openrouter.ai/api/v1",
        apiKey: key,
        timeoutMs,
        extraHeaders: {
          "HTTP-Referer": value(env, "PUBLIC_URL") ?? "https://github.com/soumikseth/ask-my-library",
          "X-Title": "ask-my-library",
        },
      });
    case "openai":
      return new OpenAICompatibleProvider({
        id,
        label: LABELS[id],
        model,
        baseUrl: value(env, "OPENAI_BASE_URL") ?? "https://api.openai.com/v1",
        apiKey: key,
        timeoutMs,
      });
    case "ollama":
      return new OpenAICompatibleProvider({
        id,
        label: LABELS[id],
        model,
        baseUrl: value(env, "OLLAMA_BASE_URL") ?? "http://localhost:11434/v1",
        ...(key ? { apiKey: key } : {}),
        kind: "local",
        timeoutMs,
      });
    case "fake":
      return new FakeProvider();
  }
}

export { FakeProvider, GeminiProvider, OpenAICompatibleProvider };
export { ProviderError } from "./errors.js";
