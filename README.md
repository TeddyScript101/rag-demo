# RAG Demo — Teddy's AI Portfolio

A simplified RAG (Retrieval-Augmented Generation) demo built with Next.js 14, TypeScript, Tailwind CSS, and Google Gemini 1.5 Flash.

## How the RAG pipeline works

```
Offline (npm run build:index)
    │
    ▼
Chunk /data/*.md and *.pdf on paragraph/sentence boundaries, embed each
chunk (Gemini gemini-embedding-001), write data/vector-index.json
    │
    ▼ (committed to the repo)

User query
    │
    ▼
[1] RETRIEVAL    — Embed the query only (1 API call), run similarity
                   search against a local vector DB (Vectra) loaded from
                   the precomputed index, keep the top-6 most relevant
                   chunks
    │
    ▼
[2] AUGMENTATION — Inject the retrieved chunks into Groq's system prompt
                   as numbered context blocks ([1], [2], ...)
    │
    ▼
[3] GENERATION   — Groq (Llama 3.3 70B) streams a response, citing
                   sources as [1] [2]
    │
    ▼
Frontend parses citations → renders "Sources" panel
```

Vectra is a free, file-backed vector store that runs embedded in the Node
process, no external service or paid account required. Embeddings for the
corpus are precomputed offline and committed to the repo as
`data/vector-index.json`, so a cold start only has to load that file and
embed the incoming query, not re-embed the whole corpus. Whenever you edit
`/data`, rerun `npm run build:index` to refresh it.

## Setup

### 1. Get free API keys

- **Groq** (chat generation): https://console.groq.com/keys
- **Gemini** (embeddings, used to build the vector index): https://aistudio.google.com/app/apikey

Both have free tiers that are enough for this demo.

### 2. Configure environment

```bash
cp .env.local.example .env.local
# Open .env.local and fill in GROQ_API_KEY and GEMINI_API_KEY
```

### 3. Fill in your documents

Edit the files in `/data/` — replace the placeholder content with your real information:

| File | What to write |
|---|---|
| `0-resume.pdf` | Your resume/CV (PDF) |
| `basketball-shot-analyzer.md` | Tech stack, challenges, outcomes for this project |
| `coffee-shop-backend.md` | Tech stack, challenges, outcomes for the backend |
| `coffee-shop-frontend.md` | Tech stack, challenges, outcomes for the frontend |

`/data` accepts both `.md` and `.pdf` files. You can add or remove files freely — run `npm run build:index` afterwards to re-embed them.

### 4. Build the vector index

```bash
npm run build:index
```

This embeds every file in `/data` and writes `data/vector-index.json`. Rerun
it any time `/data` changes.

### 5. Run

```bash
npm install
npm run dev
```

Open http://localhost:3000

## Quota alerts (optional)

If `RESEND_API_KEY` is set (free at https://resend.com), the app emails
teddyhiny@gmail.com whenever Groq or Gemini's free-tier quota is hit (HTTP
429), throttled to at most one email per provider per hour. Leave the env
var unset to disable this — it's a no-op without it.

## Features

- **Ask about Teddy** — chat interface with inline citations ([1], [2]) and a Sources panel
- **Job Match Analysis** — paste a JD to get matching skills, gaps, and a match score
- Streaming responses rendered token-by-token
- Dark theme, no external dependencies beyond Gemini
