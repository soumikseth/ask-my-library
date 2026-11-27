/**
 * Retrieval + grounding evaluation over a small golden set.
 *
 * Retrieval passes when an expected essay appears in the top 3.
 * Grounding passes when the answer cites at least one retrieved passage and
 * every citation marker resolves. Runs offline with the extractive provider.
 */
import path from "node:path";

import { loadCorpus } from "../src/lib/corpus.js";
import { Rag } from "../src/lib/rag.js";
import { FakeProvider } from "../src/providers/fake.js";

interface GoldenCase {
  question: string;
  expect: string[];
}

const CASES: GoldenCase[] = [
  {
    question: "How do I make webhook delivery idempotent?",
    expect: ["reliable-webhooks"],
  },
  {
    question: "Why should the signature cover the timestamp as well as the body?",
    expect: ["reliable-webhooks"],
  },
  {
    question: "When does a webhook event move to the dead-letter state?",
    expect: ["reliable-webhooks", "db-backed-queue"],
  },
  {
    question: "When do virtual threads not help?",
    expect: ["java-21-virtual-threads"],
  },
  {
    question: "What is carrier pinning inside synchronized blocks?",
    expect: ["java-21-virtual-threads"],
  },
  {
    question: "How does a strangler-fig migration avoid a big-bang rewrite?",
    expect: ["strangler-fig-migrations"],
  },
  {
    question: "What does an anti-corruption layer do?",
    expect: ["strangler-fig-migrations"],
  },
  {
    question: "How does SELECT FOR UPDATE SKIP LOCKED claim a queue row?",
    expect: ["db-backed-queue"],
  },
  {
    question: "How do I recover a delivery stuck in DELIVERING?",
    expect: ["db-backed-queue", "reliable-webhooks"],
  },
  {
    question: "Which metrics should page a human?",
    expect: ["api-observability"],
  },
  {
    question: "What is an error budget and how does it change planning?",
    expect: ["api-observability"],
  },
  {
    question: "What should structured request logs contain?",
    expect: ["api-observability"],
  },
];

const corpus = await loadCorpus(path.resolve("content"));
const rag = new Rag({
  corpus,
  provider: new FakeProvider(),
  topK: 5,
  cacheTtlMs: 0,
});

let retrievalPass = 0;
let groundingPass = 0;
let failures = 0;

console.log(`Evaluating ${CASES.length} questions over ${corpus.chunks.length} passages\n`);

for (const testCase of CASES) {
  const hits = rag.search(testCase.question, 5);
  const topDocs = hits.slice(0, 3).map((hit) => hit.chunk.documentSlug);
  const retrieval = topDocs.some((doc) => testCase.expect.includes(doc));

  const result = await rag.ask(testCase.question);
  const markers = [...result.answer.matchAll(/\[(\d{1,2})\]/g)].map((match) => Number(match[1]));
  const validMarkers =
    markers.length > 0 &&
    markers.every((n) => n >= 1 && n <= result.sources.length) &&
    result.citations.every((citation) => corpus.byId.has(citation.id));
  const grounding = result.grounded && validMarkers;

  if (retrieval) retrievalPass += 1;
  if (grounding) groundingPass += 1;
  if (!retrieval || !grounding) failures += 1;

  const cited = result.citations.filter((citation) => citation.used).map((citation) => citation.n);
  const mark = retrieval && grounding ? "PASS" : "FAIL";
  console.log(
    `${mark}  ${testCase.question}\n` +
      `      docs: ${topDocs.join(", ") || "(none)"}\n` +
      `      cited: ${cited.length > 0 ? cited.map((n) => `[${n}]`).join(" ") : "(none)"}` +
      `  latency=${result.latencyMs}ms${result.warnings.length ? `  warn=${result.warnings.join("; ")}` : ""}`,
  );
}

const total = CASES.length;
const recall = retrievalPass / total;
const groundingRate = groundingPass / total;

console.log(
  `\nretrieval@3 ${(recall * 100).toFixed(1)}% · grounding ${(groundingRate * 100).toFixed(1)}% · failures ${failures}`,
);

if (failures > 0 || recall < 0.9 || groundingRate < 0.9) {
  console.error("Evaluation thresholds not met (need ≥90% retrieval and grounding).");
  process.exit(1);
}
