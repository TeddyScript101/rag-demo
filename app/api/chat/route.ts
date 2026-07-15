import Groq from "groq-sdk";
import { GoogleGenerativeAIFetchError } from "@google/generative-ai";
import { NextRequest } from "next/server";
import path from "path";
import { search } from "@/lib/vectorstore";
import { notifyQuotaExceeded } from "@/lib/notify";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let message: string, mode: string;
  try {
    ({ message, mode } = await req.json());
  } catch {
    return new Response("Invalid request body", { status: 400 });
  }

  if (!process.env.GROQ_API_KEY) {
    return new Response("api_key_missing", { status: 503 });
  }
  if (!process.env.GEMINI_API_KEY) {
    return new Response("gemini_api_key_missing", { status: 503 });
  }

  // ─── STEP 1: RETRIEVAL ────────────────────────────────────────────────────
  // Embed the query and run similarity search against a local vector DB
  // (Vectra, file-backed, free) built from chunked /data files. Only the
  // top-k most relevant chunks are injected into the prompt, instead of the
  // entire corpus.
  const dataDir = path.join(process.cwd(), "data");
  const TOP_K = 6;

  let chunks;
  try {
    chunks = await search(dataDir, message, TOP_K);
  } catch (err) {
    if (err instanceof GoogleGenerativeAIFetchError && err.status === 429) {
      notifyQuotaExceeded("gemini");
      return new Response("quota_exceeded", { status: 429 });
    }
    return new Response(
      `Retrieval failed: ${err instanceof Error ? err.message : String(err)}`,
      { status: 500 }
    );
  }

  // Assign citation ids by first-appearance order of the source document, so
  // [1], [2]... only cover documents actually retrieved for this query.
  const documents: { name: string; type: "md" | "pdf" }[] = [];
  const docIdByName = new Map<string, number>();
  for (const chunk of chunks) {
    if (!docIdByName.has(chunk.docName)) {
      docIdByName.set(chunk.docName, documents.length + 1);
      documents.push({ name: chunk.docName, type: chunk.docType });
    }
  }

  // ─── STEP 2: AUGMENTATION ────────────────────────────────────────────────
  // Inject retrieved chunks into the system prompt as numbered context blocks.
  // The model cites them as [1], [2], etc., enabling source attribution in the UI.
  // XML tags signal metadata to the model — it reads the content but
  // won't reproduce the tag format verbatim in responses.
  const context = chunks
    .map(
      (chunk) =>
        `<source id="${docIdByName.get(chunk.docName)}">\n${chunk.text}\n</source>`
    )
    .join("\n\n");

  const citationRule = `CITATION RULES (mandatory):
- Cite sources using ONLY the source id number in brackets, e.g. [1] or [2].
- Place the citation immediately after the fact it supports: "Teddy has 3 years of React experience [1]."
- Never write "Document 1", "source 1", or the filename in the answer. Numbers only.
- Only cite a source if it explicitly states the fact — no inference.
- Do NOT add a references list or bibliography at the end. Inline citations only.`;

  const systemPrompt =
    mode === "qa"
      ? `You are Teddy's technical portfolio assistant. Answer using ONLY the numbered documents below. Do not use outside knowledge.\n\n${citationRule}\n\nIf the answer is not in the documents, say so honestly.\n\nDocuments:\n${context}`
      : `You are a technical recruiter. Analyze the job description using ONLY Teddy's background in the numbered documents below. Do not use outside knowledge.\n\n${citationRule}\n\nFormat your response as:\n✅ **Matching skills & experience**\n⚠️ **Potential gaps**\n📊 **Overall match score**: X/10\n\nDocuments:\n${context}`;

  // ─── STEP 3: GENERATION ──────────────────────────────────────────────────
  // Stream the response from Groq (llama-3.3-70b). Streaming lets the frontend
  // render tokens progressively (ChatGPT-style) rather than waiting for the
  // full response.
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

  let result;
  try {
    result = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message },
      ],
      stream: true,
    });
  } catch (err) {
    if (err instanceof Groq.APIError && err.status === 429) {
      notifyQuotaExceeded("groq");
      return new Response("quota_exceeded", { status: 429 });
    }
    return new Response(
      `Groq error: ${err instanceof Error ? err.message : String(err)}`,
      { status: 502 }
    );
  }

  // Pass document order to the frontend so [1], [2] citations can be mapped
  // to human-readable filenames in the "Sources" panel.
  const docNames = documents.map((d) => d.name).join("|");
  const docTypes = documents.map((d) => d.type).join("|");

  // DeepSeek R1 emits a <think>...</think> block before the answer.
  // Track state to strip it out so only the final answer reaches the UI.
  let insideThink = false;
  let thinkBuf = "";

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      try {
        for await (const chunk of result) {
          let text = chunk.choices[0]?.delta?.content ?? "";
          if (!text) continue;

          thinkBuf += text;

          // Strip <think>...</think> blocks
          while (true) {
            if (insideThink) {
              const end = thinkBuf.indexOf("</think>");
              if (end === -1) { thinkBuf = thinkBuf.slice(-7); break; }
              thinkBuf = thinkBuf.slice(end + "</think>".length);
              insideThink = false;
            } else {
              const start = thinkBuf.indexOf("<think>");
              if (start === -1) {
                controller.enqueue(encoder.encode(thinkBuf));
                thinkBuf = "";
                break;
              }
              if (start > 0) controller.enqueue(encoder.encode(thinkBuf.slice(0, start)));
              thinkBuf = thinkBuf.slice(start + "<think>".length);
              insideThink = true;
            }
          }
        }
        if (!insideThink && thinkBuf) controller.enqueue(encoder.encode(thinkBuf));
      } catch (err) {
        controller.error(err);
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Document-Names": docNames,
      "X-Document-Types": docTypes,
    },
  });
}
