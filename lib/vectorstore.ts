import { GoogleGenerativeAI, GoogleGenerativeAIFetchError, TaskType } from "@google/generative-ai";
import { LocalIndex } from "vectra";
import fs from "fs";
import os from "os";
import path from "path";
// Use /lib path to skip pdf-parse's test runner that loads on index.js import
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParse = require("pdf-parse/lib/pdf-parse.js");

const EMBEDDING_MODEL = "gemini-embedding-001";
const CHUNK_SIZE = 800;
const VECTOR_INDEX_FILE = "vector-index.json";

export interface Chunk extends Record<string, string> {
  text: string;
  docName: string;
  docType: "md" | "pdf";
}

interface IndexedItem {
  vector: number[];
  metadata: Chunk;
}

// Cached across warm invocations of the same server instance so we only
// load the precomputed index from disk once.
let indexPromise: Promise<LocalIndex<Chunk>> | null = null;

// Splits on paragraph boundaries first (keeps sentences intact); a paragraph
// longer than CHUNK_SIZE falls back to sentence-boundary splitting.
function chunkText(text: string): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";

  const flush = () => {
    if (current) chunks.push(current);
    current = "";
  };

  for (const para of paragraphs) {
    if (para.length > CHUNK_SIZE) {
      flush();
      let buf = "";
      for (const sentence of para.split(/(?<=[.!?])\s+/)) {
        const candidate = buf ? `${buf} ${sentence}` : sentence;
        if (candidate.length > CHUNK_SIZE) {
          if (buf) chunks.push(buf);
          buf = sentence;
        } else {
          buf = candidate;
        }
      }
      if (buf) chunks.push(buf);
    } else {
      const candidate = current ? `${current}\n\n${para}` : para;
      if (candidate.length > CHUNK_SIZE) {
        flush();
        current = para;
      } else {
        current = candidate;
      }
    }
  }
  flush();
  return chunks;
}

export async function loadChunks(dataDir: string): Promise<Chunk[]> {
  const files = fs
    .readdirSync(dataDir)
    .filter((f) => f.endsWith(".md") || f.endsWith(".pdf"))
    .sort();

  const chunks: Chunk[] = [];
  for (const filename of files) {
    const filepath = path.join(dataDir, filename);
    const docType = filename.endsWith(".pdf") ? "pdf" : "md";
    const docName = filename.replace(/\.(md|pdf)$/, "");
    const content =
      docType === "pdf"
        ? (await pdfParse(fs.readFileSync(filepath))).text
        : fs.readFileSync(filepath, "utf-8");

    for (const text of chunkText(content as string)) {
      chunks.push({ text, docName, docType });
    }
  }
  return chunks;
}

// Retries once or twice on transient (5xx) errors; rate limits (429) are
// thrown immediately so callers can surface "quota exceeded" without
// burning further requests against the same quota window.
export async function embed(
  genAI: GoogleGenerativeAI,
  text: string,
  taskType: TaskType,
  attempt = 0
): Promise<number[]> {
  const model = genAI.getGenerativeModel({ model: EMBEDDING_MODEL });
  try {
    const { embedding } = await model.embedContent({
      content: { role: "user", parts: [{ text }] },
      taskType,
    });
    return embedding.values;
  } catch (err) {
    const isTransient =
      err instanceof GoogleGenerativeAIFetchError &&
      err.status !== undefined &&
      err.status >= 500;
    if (isTransient && attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      return embed(genAI, text, taskType, attempt + 1);
    }
    throw err;
  }
}

// Runs `fn` over `items` with at most `limit` calls in flight, so embedding
// a large corpus doesn't blow through the embedding API's per-minute quota.
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return results;
}

function vectorIndexPath(dataDir: string): string {
  return path.join(dataDir, VECTOR_INDEX_FILE);
}

async function loadIndex(dataDir: string): Promise<LocalIndex<Chunk>> {
  const jsonPath = vectorIndexPath(dataDir);
  if (!fs.existsSync(jsonPath)) {
    throw new Error(
      `Vector index not found at ${jsonPath}. Run \`npm run build:index\` after editing /data files.`
    );
  }
  const items: IndexedItem[] = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));

  // tmpdir is the only writable location on serverless platforms (Vercel);
  // rebuilt from the precomputed JSON on every cold start (no embedding
  // calls involved, so this is just fast in-memory inserts).
  const index = new LocalIndex<Chunk>(
    path.join(os.tmpdir(), "rag-demo-vector-index")
  );
  await index.createIndex({ version: 1, deleteIfExists: true });
  await index.batchInsertItems(items);
  return index;
}

function getIndex(dataDir: string): Promise<LocalIndex<Chunk>> {
  if (!indexPromise) {
    indexPromise = loadIndex(dataDir).catch((err) => {
      indexPromise = null; // allow retry on the next request
      throw err;
    });
  }
  return indexPromise;
}

/**
 * Embeds the query and returns the top-k most similar chunks from the
 * precomputed vector index (see scripts/build-index.ts).
 */
export async function search(
  dataDir: string,
  query: string,
  topK: number
): Promise<Chunk[]> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("gemini_api_key_missing");
  }
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const [index, queryVector] = await Promise.all([
    getIndex(dataDir),
    embed(genAI, query, TaskType.RETRIEVAL_QUERY),
  ]);
  const results = await index.queryItems(queryVector, query, topK);
  return results.map((r) => r.item.metadata);
}
