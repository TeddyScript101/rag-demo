# Portfolio Site

Personal portfolio and blog built with Next.js 15, TypeScript, Tailwind CSS v4, and MongoDB Atlas. All content (profile, projects, blog posts) lives in MongoDB, so the site is fully data-driven with no hardcoded copy.

**Live demo:** https://teddyyee-portfolio.vercel.app/ &nbsp;|&nbsp; **Deployed on:** Vercel

![Teddy Yee — Portfolio Site](/portfolio-site.png)

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 15 (App Router, SSG + ISR) |
| Language | TypeScript |
| Styling | Tailwind CSS v4 |
| Database | MongoDB Atlas |
| DB Driver | mongodb (native Node.js driver) |
| Markdown | react-markdown + remark-gfm + rehype-highlight |
| Diagrams | mermaid (rendered in blog posts) |
| Deployment | Vercel |

---

## Architecture

Home and blog pages are statically generated at build time and revalidated on a timer (ISR) or on-demand right after content is published.

```mermaid
flowchart LR
    subgraph Client["Browser"]
        A[Visitor]
    end

    subgraph Vercel["Next.js on Vercel"]
        Home["/ (Home)\nSSG + ISR 1h"]
        Blog["/blog\nSSG + ISR 1h"]
        Post["/blog/[slug]\nSSG + ISR 1h"]
        API["/api/blog\nsearch · tags · pagination"]
        Revalidate["/api/revalidate\nsecret-protected"]
    end

    DB[(MongoDB Atlas\nportfolio-site)]

    A -->|HTTP| Home
    A -->|HTTP| Blog
    A -->|HTTP| Post
    Blog -->|client-side fetch\nsearch/filter/paginate| API

    Home --> DB
    Blog --> DB
    Post --> DB
    API --> DB

    Scripts["scripts/*.mjs\n(publish / seed / update)"] -->|upsert| DB
    Scripts -->|POST ?secret=...&path=...| Revalidate
    Revalidate -->|revalidatePath| Blog
    Revalidate -->|revalidatePath| Post
```

---

## Content Publish Flow

Publishing a blog post writes straight to MongoDB, then pokes Vercel to drop the stale cache for just the affected pages, instead of waiting for the 1-hour ISR window.

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Script as publish-blog-post.mjs
    participant Mongo as MongoDB (blogs)
    participant API as /api/revalidate
    participant Cache as Next.js ISR Cache

    Dev->>Script: node scripts/publish-blog-post.mjs post.json
    Script->>Script: validate required fields
    Script->>Mongo: replaceOne({slug}, post, {upsert: true})
    Mongo-->>Script: inserted or updated
    Script->>API: POST /api/revalidate?secret=...&path=/blog
    API->>Cache: revalidatePath("/blog")
    Script->>API: POST /api/revalidate?secret=...&path=/blog/:slug
    API->>Cache: revalidatePath("/blog/:slug")
    Cache-->>Dev: next visit serves fresh content
```

---

## Data Model

```mermaid
erDiagram
    PROFILE {
        string homeIntroText
        object about
        WorkExp[] workExperience
        Skill[] skills
        Education[] education
        Social[] socials
    }
    PROJECT {
        string slug PK
        string title
        string description
        string thumbnail
        DemoLink[] demoUrls
        string githubUrl
        string[] techStack
        RelatedBlog[] relatedBlogs
        int order
    }
    BLOG {
        string slug PK
        string title
        string date
        string[] tags
        string excerpt
        string content
        bool published
        string githubUrl
        string demoUrl
    }

    PROJECT ||--o{ BLOG : "relatedBlogs (by slug/title)"
```

Single `profiles` document drives the whole home page (hero, about, work experience, skills, education, socials). `projects` and `blogs` are collections, sorted by `order` and `date` respectively. `readTime` on a blog post is computed server-side from word count, never stored.

---

## Vector DB Considerations

This site does **not** use a vector database, unlike the RAG chatbot project. The reasoning:

- **Content is structured, not unstructured prose to search semantically.** Profile, projects, and blog posts are fetched by known key (`slug`, `order`, `published`) or listed in full — there's no "find the most relevant document for this query" problem to solve.
- **Search here is keyword search, not semantic search.** `GET /api/blog?q=query` matches on title/excerpt substrings via a MongoDB query, not embedding similarity. The corpus (a few dozen blog posts) is small enough that this is both sufficient and instant, with no embedding cost or extra infrastructure.
- **Pages are pre-rendered (SSG + ISR), not queried per-request through an LLM.** There's no retrieval step feeding an LLM prompt, so there's nothing for a vector index to sit in front of.

If this site ever needed semantic search over blog content (e.g. "find posts related to this one" beyond manually curated `relatedBlogs`), the natural next step would mirror the RAG chatbot's approach: precompute embeddings for post content, store them (Vectra for this scale, given the corpus size) alongside the MongoDB documents, and query at read time. Not needed today because the content volume doesn't justify it.

---

## Project Structure

```
src/
├── app/
│   ├── api/
│   │   ├── blog/route.ts             # GET /api/blog — list + search + tags + pagination
│   │   └── revalidate/route.ts       # POST /api/revalidate — on-demand ISR purge
│   ├── blog/
│   │   ├── page.tsx                  # Blog listing (SSG + ISR)
│   │   └── [slug]/page.tsx           # Blog post (SSG + ISR, generateStaticParams)
│   ├── type/                         # Shared TS types (Project, BlogPost, ProfileData)
│   ├── layout.tsx
│   ├── page.tsx                      # Home page (SSG + ISR)
│   ├── robots.ts
│   └── sitemap.ts
├── components/
│   ├── Header.tsx                    # Home page nav (scroll-based)
│   ├── Footer.tsx
│   ├── HomeClient.tsx                # Hero, About, Skills, Experience, Projects, Contact
│   ├── ProjectsSection.tsx           # Renders project cards from `projects` collection
│   ├── TechChip.tsx                  # Tech-stack icon chip
│   ├── BlogListClient.tsx            # Search, tag filter, sort, pagination (client)
│   ├── MarkdownRenderer.tsx          # Renders blog post markdown
│   ├── MermaidDiagram.tsx            # Renders ```mermaid code blocks as SVG
│   ├── CodeBlock.tsx                 # Syntax-highlighted code blocks
│   └── AnimatedCounter.tsx           # Skill bar percentage animation
├── lib/
│   ├── mongo.ts                      # MongoDB client singleton
│   └── queries.ts                    # getProfile / getProjects / getPublishedPosts / getPostBySlug
└── icon/                             # SVG icon components
scripts/
├── publish-blog-post.mjs             # Upsert a post JSON into `blogs` + trigger revalidate
├── seed-projects.mjs                 # Seed/reset the `projects` collection
├── update-doc.mjs                    # Generic patch: any collection / filter / partial update
└── add-*.mjs                         # One-off scripts used to add specific projects
```

---

## MongoDB Collections

Database: `portfolio-site`

### `profiles`

Single document (`findOne({})`). Drives the entire home page.

```ts
type ProfileData = {
  homeIntroText: string;
  about: {
    aboutText1: string;
    aboutText2: string;
    professionalTech: string[];
    academicTech: string[];
    aiTools: string[];
  };
  workExperience: { title; company; date; location; highlights: string[] }[];
  skills:         { name; level: number; tech }[];
  education:      { degree; school; date; location; highlights: string[] }[];
  socials:        { name; url; iconName }[];
};
```

### `projects`

Sorted by `order` (ascending).

```ts
type Project = {
  slug: string;
  title: string;
  description: string;
  thumbnail: string;
  thumbnailPosition?: string;
  demoUrls: { label: string; url: string }[];
  githubUrl?: string;
  techStack: string[];
  relatedBlogs: { title: string; slug: string }[];
  order: number;
};
```

### `blogs`

One document per post. Filtered by `{ published: true }` in all public queries.

```ts
type BlogPost = {
  slug: string;          // URL path: /blog/<slug>
  title: string;
  date: string;          // "YYYY-MM-DD"
  tags: string[];
  excerpt: string;       // Plain text, shown on listing page
  content: string;       // Full markdown body
  published: boolean;    // false = draft, hidden from site
  githubUrl?: string;
  demoUrl?: string;
};
```

---

## Getting Started

### 1. Install dependencies

```bash
npm install
```

### 2. Set up environment variables

Create `.env` in the project root:

```
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/portfolio-site?retryWrites=true&w=majority
REVALIDATE_SECRET=<any-random-string>
SITE_URL=http://localhost:3000
```

`REVALIDATE_SECRET` and `SITE_URL` are only needed if you want the publish scripts to trigger on-demand ISR revalidation.

### 3. Run locally

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## Content Scripts

| Script | Purpose |
|---|---|
| `node scripts/publish-blog-post.mjs <post.json>` | Upsert a blog post by `slug`, then revalidate `/blog` and `/blog/:slug` |
| `node scripts/seed-projects.mjs` | Seed/reset the `projects` collection |
| `node scripts/update-doc.mjs <collection> '<filter-json>' '<patch-json>'` | Patch any field on any document in any collection |

### Blog post JSON format

```json
{
  "slug": "my-post-slug",
  "title": "Post Title",
  "date": "2026-05-24",
  "tags": ["Next.js", "TypeScript"],
  "excerpt": "Plain text summary shown on the listing page.",
  "content": "# Post Title\n\nMarkdown body...",
  "published": true,
  "githubUrl": "https://github.com/...",
  "demoUrl": "https://..."
}
```

`githubUrl` and `demoUrl` are optional. `published: false` saves a draft that never appears on the site.

---

## API

| Endpoint | Description |
|---|---|
| `GET /api/blog` | All published posts (no `content` field, includes `readTime`) |
| `GET /api/blog?q=query` | Search by title and excerpt |
| `GET /api/blog?tags=Next.js,MongoDB` | Filter by tags |
| `GET /api/blog?sort=asc` | Oldest first (default: newest) |
| `GET /api/blog?page=1&limit=6` | Paginated response: `{ posts, total, page, totalPages }` |
| `POST /api/revalidate?secret=...&path=/blog` | On-demand ISR purge for a given path |

Home, blog list, and single-post pages are server components that query MongoDB directly via `src/lib/queries.ts` — there is no `/api/profile` or `/api/projects` REST endpoint.

---

## Deployment

Deployed on Vercel. Set `MONGODB_URI`, `REVALIDATE_SECRET`, and `SITE_URL` in the Vercel project environment variables. No other configuration needed.
