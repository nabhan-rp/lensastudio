# 07 — Public REST API v1, AI Governance & External Analytics

This manual covers LensaStudio's developer API, Gemini AI feature controls, editorial blog moderation, and privacy-friendly analytics scripts.

---

## 1. Public Read-Only REST API v1

LensaStudio exposes a versioned, read-only public API for external websites, mobile apps, and headless partner storefronts.

### Authentication
- Issue API keys in **Dashboard -> Admin -> API Keys** (`POST /api/api-keys`).
- Keys use the prefix `lsk_live_...` and are stored exclusively as **SHA-256 hashes** on the server — copy the plaintext key immediately upon creation.
- Pass the key via header:
  ```http
  X-API-Key: lsk_live_xxxxxxxxxxxxxxxxxxxxxxxx
  ```

### Available Endpoints
| Endpoint | Description |
| :--- | :--- |
| `GET /api/v1/openapi.json` | Machine-readable OpenAPI 3.0.3 specification |
| `GET /api/v1/studios` | Verified active studios (filterable by `city`, `category`) |
| `GET /api/v1/studios/:slug` | Detailed studio profile + packages + portfolio |
| `GET /api/v1/packages` | Published photography & rental packages |
| `GET /api/v1/portfolio` | Curated public portfolio gallery |
| `GET /api/v1/blog` | Published editorial blog articles |

Interactive API documentation & live Swagger-style tester is built directly into the app at **`/api-docs`**.

---

## 2. AI Feature Governance (`PATCH /api/governance/ai`)

Super Admins have **Master On/Off Switches** and **Per-Tenant Overrides** for every Gemini AI feature:

| Feature Key | Capabilities Controlled |
| :--- | :--- |
| `aiMasterEnabled` | Global kill-switch across all AI endpoints |
| `aiConciergeEnabled` | Interactive Booking AI Concierge (`/concierge`) |
| `aiMoodboardEnabled` | AI Visual Shot-List & Lighting Moodboard Generator |
| `aiVenueSearchEnabled` | Grounded Venue & Location Scout |
| `aiEditorialAssistantEnabled` | Studio SEO copywriting & blog article drafting assistant |
| `aiGemmaFaqEnabled` | Floating Gemma 4 FAQ Help Widget |

All AI calls execute **server-side** (in `src/server/api.ts` or `src/serverless/cloudflare-worker.ts`) using `GEMINI_API_KEY` — no Gemini API key is ever shipped to the browser.

---

## 3. External Analytics Injectors

Configure zero-code tracking in **Dashboard -> Admin -> Platform Settings**:
- **Google Analytics 4 (GA4)**: Measurement ID (`G-XXXXXXXXXX`)
- **Google Tag Manager (GTM)**: Container ID (`GTM-XXXXXXX`)
- **Meta Pixel**: Pixel ID
- **Plausible Analytics**: Custom domain + self-hosted script URL (privacy-first)
- **Umami Analytics**: Website ID + self-hosted `script.js` URL

Analytics scripts load strictly according to platform settings and respect custom-domain multi-tenancy.

---

## 4. Editorial Blog Governance & Engagement

- **Multi-Author Publishing**: Super Admins and verified Merchants can write rich articles (`/blog`) with draft/published workflows (`allowMerchantBlogPosts` toggle).
- **Engagement**: Visitors can react (Like / Love / Clap / Bookmark), submit 1–5 star ratings, and post comments.
- **Moderation (`allowBlogComments`, `requireCommentApproval`)**: Comments can auto-publish or queue in **Dashboard -> Moderator -> Blog Moderation** (`PATCH /api/blog/comments/:id`) before appearing publicly.
