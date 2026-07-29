# RAG Demo — Portfolio Chatbot

A Retrieval-Augmented Generation (RAG) chatbot built to answer questions about Teddy's background and projects, and to score job descriptions against his experience. Built with **Next.js 14**, **TypeScript**, **Tailwind CSS**, **Groq** (generation), and **Google Gemini** (embeddings).

**Live demo:** https://rag-demo-qnrx.vercel.app/

![RAG Demo chat interface](/rag-demo-portfolio-chatbot.png)

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 14 (App Router), TypeScript, Tailwind CSS, react-markdown, Mermaid |
| Chat generation | Groq — Llama 3.3 70B, streamed |
| Embeddings | Gemini `gemini-embedding-001` |
| Vector store | Vectra (local, file-backed) |
| Document parsing | `pdf-parse` for PDFs, raw text for Markdown |
| Notifications | Resend (quota-exceeded email alerts) |

## RAG Pipeline

```
Offline (npm run build:index)
    │
    ▼
Chunk /data/*.md and *.pdf on paragraph/sentence boundaries (800 char chunks),
embed each chunk (Gemini gemini-embedding-001), write data/vector-index.json
    │
    ▼ (committed to the repo)

User query
    │
    ▼
[1] RETRIEVAL    — Embed the query only (1 API call), similarity search
                   against Vectra loaded from the precomputed index,
                   keep the top-6 most relevant chunks
    │
    ▼
[2] AUGMENTATION — Inject retrieved chunks into Groq's system prompt as
                   numbered <source id="N"> blocks
    │
    ▼
[3] GENERATION   — Groq (Llama 3.3 70B) streams a response, citing sources
                   inline as [1] [2]
    │
    ▼
Frontend parses citations → renders a "Sources" panel
```

## Vector DB Considerations

The retrieval layer needed a vector store for a **small, mostly-static corpus** (a handful of project docs + a resume) deployed on **Vercel serverless**, where disk writes only persist to `/tmp` per invocation. That ruled out anything requiring a long-lived server process or persistent local disk.

**Options considered:**

| Option | Why not chosen |
|---|---|
| Pinecone / Weaviate Cloud / Qdrant Cloud | Managed, scalable, but adds a paid/rate-limited external dependency and network round-trip for a corpus of a few dozen chunks — overkill for this scale |
| pgvector (Postgres) | Requires provisioning and paying for a database just to store ~50 vectors; adds an ops dependency with no benefit at this scale |
| Chroma (self-hosted) | Needs a running server process; doesn't fit a stateless serverless deployment |
| In-memory cosine similarity (no library) | Would work fine at this size too, but Vectra already provides indexed search, metadata storage, and a stable on-disk format for free |
| **Vectra (chosen)** | File-backed, runs embedded in the Node process, no external service, no cost. Fits the serverless constraint: precompute the index at build time, commit `vector-index.json` to the repo, and rebuild the in-memory index from that JSON on cold start — no re-embedding needed per request |

**Trade-off accepted:** Vectra does a linear scan over all vectors (no ANN indexing), which doesn't scale past a few thousand items. That's a non-issue here since the corpus is a personal portfolio (single-digit documents), not a production knowledge base. If the corpus grew significantly, the natural next step would be a managed vector DB with ANN search (e.g. Pinecone or Qdrant) — the `search()` interface in `lib/vectorstore.ts` is already isolated enough that swapping the backend wouldn't touch the retrieval/augmentation/generation logic above it.

**Precomputed embeddings:** Embeddings are generated offline (`npm run build:index`) rather than at request time, so a cold start only has to load a JSON file and embed the incoming query — not re-embed the whole corpus. This keeps latency low and avoids burning through Gemini's free-tier quota on every deploy or cold start.

## Features

- **Ask about Teddy** — chat interface with inline citations ([1], [2]) and a Sources panel
- **Job Match Analysis** — paste a JD to get matching skills, gaps, and a match score
- Streaming responses rendered token-by-token
- Mobile fullscreen doc viewer for inspecting cited source documents
- Quota-exceeded email alerts (Groq/Gemini 429s), throttled to one per provider per hour
