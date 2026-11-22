# 03 — Self-Hosted Node, Cloud Run, Docker, NGINX, Vercel & Netlify

This guide covers all backend-capable runtimes where `server.ts` (or its serverless adapters) connects directly to PostgreSQL and background workers.

---

## 1. Self-Hosted Node.js (VPS / Bare Metal / systemd)

### Build & Start
```bash
npm ci
npm run build
NODE_ENV=production APP_ENV=production LOCK_APP_ENV=true npm start
```

### Recommended `systemd` Service (`/etc/systemd/system/lensastudio.service`)
```ini
[Unit]
Description=LensaStudio SaaS Platform
After=network.target postgresql.service

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/lensastudio
EnvironmentFile=/opt/lensastudio/.env
ExecStart=/usr/bin/node /opt/lensastudio/server.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

---

## 2. NGINX Reverse Proxy (with SSE Support)

```nginx
server {
    listen 80;
    server_name lensastudio.id *.lensastudio.id;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name lensastudio.id *.lensastudio.id;

    # TLS managed by Certbot / ACME / Cloudflare Origin Cert
    ssl_certificate     /etc/letsencrypt/live/lensastudio.id/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/lensastudio.id/privkey.pem;

    client_max_body_size 30M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # Disable buffering for real-time / SSE / long AI responses
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
```

### Caddy Reverse Proxy (On-Demand TLS for Multi-Tenant Custom Domains)
```caddyfile
{
    on_demand_tls {
        ask http://127.0.0.1:3000/api/domains/tls-verify
    }
}

https:// {
    tls {
        on_demand
    }
    reverse_proxy 127.0.0.1:3000
}
```

---

## 3. Docker & Google Cloud Run

### Example `Dockerfile`
```dockerfile
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src ./src
COPY --from=builder /app/tsconfig.json ./tsconfig.json
EXPOSE 3000
CMD ["npm", "start"]
```

### Deploy to Google Cloud Run
```bash
gcloud run deploy lensastudio-origin \
  --source . \
  --region asia-southeast2 \
  --allow-unauthenticated \
  --port 3000 \
  --set-env-vars "NODE_ENV=production,APP_ENV=production,LOCK_APP_ENV=true"
```
Then paste the resulting `https://lensastudio-origin-xxx.a.run.app` URL into Cloudflare Worker's `ORIGIN_URL` variable if using Cloudflare Workers as your edge CDN.

---

## 4. Vercel, Netlify & AWS Lambda

- **Vercel** ([`vercel.json`](../vercel.json)): Automatically serves `dist/` and mounts [`api/index.ts`](../api/index.ts) as a Node serverless function. Add `SQL_*`, `GEMINI_API_KEY`, `APP_ENV`, and `LOCK_APP_ENV` in Vercel Project Settings.
- **Netlify** ([`netlify.toml`](../netlify.toml)): Runs `npm run build` and deploys [`netlify/functions/api.ts`](../netlify/functions/api.ts).
- **AWS Lambda** ([`src/serverless/aws-lambda.ts`](../src/serverless/aws-lambda.ts)): Exports the Lambda handler wrapping Express.

> **Background Polling Note on Serverless Functions**: Vercel/Netlify/Lambda functions freeze between requests, so `server.ts` background timers (`setInterval`) only run continuously on long-lived Node servers (Cloud Run min-instances=1, VPS, Docker). On serverless platforms, trigger `/api/workers/payment-reminders/run` via Cloud Scheduler or cron.

---

## 5. Production Hardening Checklist

1. Set `APP_ENV="production"` and `LOCK_APP_ENV="true"` so runtime UI environment switching is disabled.
2. Verify `dbDriverActive` reports `"postgresql"` in `/api/bootstrap`.
3. Configure `PAYMENT_WEBHOOK_SECRET`, `MIDTRANS_SERVER_KEY`, or `XENDIT_SECRET_KEY` and verify webhook signatures.
4. Set a unique 32+ character `DRIVE_VAULT_SECRET` before linking your Google Drive CDN Vault.
5. Verify Demo Simulator accounts are blocked (`POST /api/auth/demo-login` returns HTTP `403` in `staging` and `production`).
