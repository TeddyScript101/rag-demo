// Precomputes embeddings for every /data file and writes them to
// data/vector-index.json, so the deployed app never has to re-embed the
// corpus on cold start (saves both latency and Gemini free-tier quota).
// Run this whenever /data files change: npm run build:index
import fs from "fs";
import path from "path";
import { GoogleGenerativeAI, TaskType } from "@google/generative-ai";
import { embed, loadChunks, mapWithConcurrency } from "../lib/vectorstore";

try {
  process.loadEnvFile(path.join(process.cwd(), ".env.local"));
} catch {
  // .env.local not present — assume GEMINI_API_KEY is already in the environment.
}

const EMBED_CONCURRENCY = 5;

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.error("GEMINI_API_KEY not set. Add it to .env.local first.");
    process.exit(1);
  }

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const dataDir = path.join(process.cwd(), "data");
  const chunks = await loadChunks(dataDir);

  console.log(`Embedding ${chunks.length} chunks...`);
  const items = await mapWithConcurrency(chunks, EMBED_CONCURRENCY, async (chunk) => ({
    vector: await embed(genAI, chunk.text, TaskType.RETRIEVAL_DOCUMENT),
    metadata: chunk,
  }));

  const outPath = path.join(dataDir, "vector-index.json");
  fs.writeFileSync(outPath, JSON.stringify(items));
  console.log(`Wrote ${items.length} items to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
