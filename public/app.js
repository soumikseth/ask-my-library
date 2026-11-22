/* ask-my-library UI.
 * Every piece of model output is rendered with createElement/textContent.
 * Answers are untrusted text; innerHTML would be an injection vector. */

const state = {
  busy: false,
  answer: "",
  citations: new Map(),
  sources: [],
  warnings: [],
  controller: null,
  frame: null,
};

const $ = (selector, root = document) => root.querySelector(selector);

const form = $("#ask-form");
const input = $("#question");
const askButton = $("#ask-button");
const result = $("#result");
const answerEl = $("#answer");
const metaEl = $("#result-meta");
const sourcesEl = $("#sources");
const sourcesCount = $("#sources-count");
const warningsEl = $("#warnings");
const errorCard = $("#error");
const errorMessage = $("#error-message");
const copyButton = $("#copy-answer");
const providerPill = $("#provider-pill");
const footerProvider = $("#footer-provider");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node) {
  node.replaceChildren();
}

function show(node) {
  node.hidden = false;
}

function hide(node) {
  node.hidden = true;
}

/* ---------- inline rendering ---------- */

function citationChip(n) {
  const citation = state.citations.get(n);
  const link = document.createElement(citation ? "a" : "span");
  link.className = "cite" + (citation ? "" : " missing");
  link.textContent = String(n);
  if (citation) {
    link.href = citation.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.title = `${citation.title} — ${citation.heading}`;
    link.setAttribute("aria-label", `Source ${n}: ${citation.heading}`);
  } else {
    link.title = "Citation does not match a retrieved source";
  }
  return link;
}

const INLINE = /(\*\*[^*]+\*\*)|(`[^`]+`)|\[(\d{1,2})\]/g;

function inline(text) {
  const fragment = document.createDocumentFragment();
  let last = 0;
  let match;

  INLINE.lastIndex = 0;
  while ((match = INLINE.exec(text)) !== null) {
    if (match.index > last) {
      fragment.append(document.createTextNode(text.slice(last, match.index)));
    }
    const token = match[0];
    if (token.startsWith("**")) {
      fragment.append(el("strong", null, token.slice(2, -2)));
    } else if (token.startsWith("`")) {
      fragment.append(el("code", null, token.slice(1, -1)));
    } else {
      fragment.append(citationChip(Number(match[3])));
    }
    last = INLINE.lastIndex;
  }

  if (last < text.length) fragment.append(document.createTextNode(text.slice(last)));
  return fragment;
}

function paragraph(lines) {
  const p = document.createElement("p");
  lines.forEach((line, index) => {
    p.append(inline(line));
    if (index < lines.length - 1) p.append(document.createElement("br"));
  });
  return p;
}

function listBlock(lines, ordered) {
  const list = document.createElement(ordered ? "ol" : "ul");
  for (const line of lines) {
    const text = line.replace(ordered ? /^\d+\.\s+/ : /^[-*]\s+/, "");
    if (!text.trim()) continue;
    const item = document.createElement("li");
    item.append(inline(text));
    list.append(item);
  }
  return list;
}

function renderAnswer() {
  clear(answerEl);
  const answer = state.answer.trim();

  if (!answer) {
    answerEl.append(skeleton());
    return;
  }

  for (const block of answer.split(/\n{2,}/)) {
    const lines = block.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length === 0) continue;

    if (lines.every((line) => /^[-*]\s+/.test(line))) {
      answerEl.append(listBlock(lines, false));
    } else if (lines.every((line) => /^\d+\.\s+/.test(line))) {
      answerEl.append(listBlock(lines, true));
    } else {
      answerEl.append(paragraph(lines));
    }
  }
}

function skeleton() {
  const box = el("div", "skeleton");
  box.append(el("span"), el("span"), el("span"));
  box.setAttribute("aria-label", "Retrieving passages");
  return box;
}

function scheduleRender() {
  if (state.frame !== null) return;
  state.frame = requestAnimationFrame(() => {
    state.frame = null;
    renderAnswer();
  });
}

/* ---------- sources, meta, states ---------- */

function renderSources() {
  clear(sourcesEl);
  sourcesCount.textContent = state.sources.length
    ? `${state.sources.length} retrieved`
    : "no matches";

  for (const source of state.sources) {
    const citation = state.citations.get(source.n) ?? null;
    const card = el("article", "source" + (citation?.used ? " used" : ""));

    const top = el("div", "source-top");
    top.append(el("span", "source-n", String(source.n)));
    if (citation?.used) top.append(el("span", "cited-tag", "cited"));
    card.append(top);

    card.append(el("h3", "source-title", source.title));
    card.append(el("p", "source-heading", source.heading));
    card.append(el("p", "source-snippet", source.snippet));

    const foot = el("div", "source-foot");
    if (citation) {
      const link = el("a", "source-link", "Open essay ↗");
      link.href = citation.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      foot.append(link);
    } else {
      foot.append(el("span", "source-link", ""));
    }
    foot.append(el("span", "muted-mono", `score ${source.score.toFixed(2)}`));
    card.append(foot);

    sourcesEl.append(card);
  }
}

function renderMeta(meta) {
  clear(metaEl);
  if (!meta) return;

  metaEl.append(el("span", "tag", meta.providerLabel));
  metaEl.append(el("span", "tag", meta.model));
  metaEl.append(el("span", "tag", `${meta.latencyMs} ms`));
  if (meta.cached) metaEl.append(el("span", "tag cached", "cached"));
  if (!meta.grounded) metaEl.append(el("span", "tag", "unverified"));
}

function renderWarnings(warnings) {
  clear(warningsEl);
  if (!warnings || warnings.length === 0) {
    hide(warningsEl);
    return;
  }
  const list = document.createElement("ul");
  for (const warning of warnings) list.append(el("li", null, warning));
  warningsEl.append(list);
  show(warningsEl);
}

function resetResult() {
  state.answer = "";
  state.citations = new Map();
  state.sources = [];
  state.warnings = [];
  clear(metaEl);
  clear(sourcesEl);
  sourcesCount.textContent = "";
  renderWarnings([]);
  hide(errorCard);
}

function showError(message) {
  errorMessage.textContent = message || "The request failed.";
  show(errorCard);
  if (!state.answer) hide(result);
}

function setBusy(busy) {
  state.busy = busy;
  askButton.disabled = busy;
  askButton.textContent = busy ? "Thinking…" : "Ask";
}

/* ---------- streaming ---------- */

function parseEvent(raw) {
  let event = "message";
  const data = [];
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (data.length === 0) return null;
  try {
    return { event, data: JSON.parse(data.join("\n")) };
  } catch {
    return null;
  }
}

function handleEvent({ event, data }) {
  if (event === "sources") {
    state.citations = new Map(data.citations.map((citation) => [citation.n, citation]));
    state.sources = data.sources.map((source, index) => ({
      ...source,
      n: data.citations[index]?.n ?? index + 1,
    }));
    renderSources();
    scheduleRender();
    return;
  }

  if (event === "delta") {
    state.answer += data.text;
    scheduleRender();
    return;
  }

  if (event === "done") {
    state.answer = data.answer;
    state.citations = new Map(data.citations.map((citation) => [citation.n, citation]));
    state.sources = data.sources.map((source, index) => ({
      ...source,
      n: data.citations[index]?.n ?? index + 1,
    }));
    state.warnings = data.warnings ?? [];
    renderMeta(data);
    renderWarnings(state.warnings);
    renderSources();
    renderAnswer();
    return;
  }

  if (event === "error") {
    showError(data.message);
  }
}

async function consume(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const parsed = parseEvent(raw);
      if (parsed) handleEvent(parsed);
      boundary = buffer.indexOf("\n\n");
    }
  }

  buffer += decoder.decode();
  const parsed = parseEvent(buffer.trim());
  if (parsed) handleEvent(parsed);
}

async function ask(question) {
  if (state.busy) return;
  const trimmed = question.replace(/\s+/g, " ").trim();
  if (trimmed.length < 3) {
    input.focus();
    return;
  }

  setBusy(true);
  resetResult();
  hide(result);
  clear(answerEl);
  answerEl.append(skeleton());
  show(result);

  const controller = new AbortController();
  state.controller = controller;

  try {
    const response = await fetch("/api/ask/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: trimmed }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new Error(payload?.error?.message || `Request failed (${response.status}).`);
    }
    if (!response.body) throw new Error("This browser cannot read a streaming response.");
    await consume(response.body);
  } catch (error) {
    if (error.name !== "AbortError") {
      showError(error.message);
    }
  } finally {
    state.controller = null;
    setBusy(false);
  }
}

/* ---------- library + health ---------- */

function renderLibrary(documents) {
  const container = $("#library");
  clear(container);

  for (const doc of documents) {
    const card = document.createElement("a");
    card.className = "doc-card";
    card.href = `/read/${doc.slug}`;
    card.append(el("h3", null, doc.title));
    card.append(el("p", null, `${doc.passages} passages · ${doc.words} words`));
    card.append(el("span", "doc-cta", "Read the essay →"));
    container.append(card);
  }
}

async function init() {
  try {
    const response = await fetch("/api/health");
    const health = await response.json();
    if (health?.provider) {
      providerPill.textContent = health.provider.label;
      providerPill.classList.toggle("offline", health.provider.kind === "offline");
      show(providerPill);
      footerProvider.textContent = `${health.provider.label} · ${health.provider.model}`;
    }
    if (health?.stats) {
      $("#library-meta").textContent =
        `${health.stats.documents} essays · ${health.stats.chunks} passages`;
    }
  } catch {
    // Health is decorative; the ask form still works.
  }

  try {
    const response = await fetch("/api/documents");
    const payload = await response.json();
    renderLibrary(payload.documents ?? []);
  } catch {
    renderLibrary([]);
  }
}

/* ---------- events ---------- */

form.addEventListener("submit", (event) => {
  event.preventDefault();
  ask(input.value);
});

input.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  if (event.shiftKey && !event.metaKey && !event.ctrlKey) return;
  event.preventDefault();
  form.requestSubmit();
});

$("#examples").addEventListener("click", (event) => {
  const chip = event.target.closest("button.chip");
  if (!chip || state.busy) return;
  input.value = chip.textContent ?? "";
  ask(input.value);
});

copyButton.addEventListener("click", async () => {
  const text = state.answer.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copyButton.textContent = "Copied";
    setTimeout(() => {
      copyButton.textContent = "Copy answer";
    }, 1600);
  } catch {
    copyButton.textContent = "Copy failed";
    setTimeout(() => {
      copyButton.textContent = "Copy answer";
    }, 1600);
  }
});

$("#ask-again").addEventListener("click", () => {
  resetResult();
  hide(result);
  input.focus();
  input.select();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

init();
