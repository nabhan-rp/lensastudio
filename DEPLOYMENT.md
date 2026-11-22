# LensaStudio Deployment Guide

## 1. Vercel (Serverless)
- `vercel.json` routes `/api/*`, `/sitemap.xml`, `/robots.txt`, and SSR page requests to `api/index.ts`.
- Set environment variables in Vercel Project Settings: `GEMINI_API_KEY`, `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `APP_URL`.

## 2. Netlify (Functions + Static Edge)
- `netlify.toml` builds `dist/` via `npm run build` and routes API traffic through `netlify/functions/api.ts`.

## 3. Cloudflare Workers / Containers
- `wrangler.toml` serves static `dist/` via Cloudflare Assets (`single-page-application` fallback + `run_worker_first`) and handles `/api/*`, `/sitemap.xml`, and `/robots.txt` via `src/serverless/cloudflare-worker.ts`.
- Works out of the box on `*.workers.dev` with a built-in Edge Demo API (`INITIAL_SEED` + EMVCo QRIS + tickets + blog). Optionally configure `ORIGIN_URL` (Cloud Run / Node backend URL) and/or `GEMINI_API_KEY` in Cloudflare Worker Secrets for PostgreSQL persistence and full AI capabilities.

## 4. AWS Lambda / Self-Hosted Node
- Build the frontend (`npm run build`), then run `npm start` (`node server.ts`) behind NGINX, Cloud Run, or AWS Lambda Web Adapter using `src/serverless/aws-lambda.ts`.

## 5. Optional PHP Shared-Hosting Bridges (`php-bridges/*_php.txt`)
For environments where PHP 8.2+ sits in front of Node or handles webhook relays:
- Rename `php-bridges/qris_gopay_webhook_php.txt` &rarr; `qris_gopay_webhook.php`
- Rename `php-bridges/gemini_proxy_api_php.txt` &rarr; `gemini_proxy_api.php`
- Rename `php-bridges/smtp_whatsapp_relay_php.txt` &rarr; `smtp_whatsapp_relay.php`
