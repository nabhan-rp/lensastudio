/**
 * LensaStudio Full-Stack Automated Audit, Runtime Parity & Concurrency Stress Suite
 *
 * Covers:
 *  1. Unit tests (EMVCo QRIS CRC16, TOTP 2FA, HMAC Demo Session, AES-256-GCM Vault,
 *     Outbound URL Guard, Custom CSS Sanitizer, Custom Domain Validator, RBAC Matrix)
 *  2. Node Express API Integration, Security, Storage Isolation, Backup & Webhook Tests
 *  3. Cloudflare Worker Standalone Runtime Parity & Governance Tests
 *  4. High-Concurrency Stress Tests (50-Way Double-Booking Race + 250-Req Mixed Load Burst)
 */

process.env.LENSA_NO_AUTO_LISTEN = '1';
process.env.LENSA_TEST_NO_VITE = '1';
process.env.APP_ENV = 'demo';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';

import { computeCrc16Ccitt, generateDynamicQrisPayload } from '../src/lib/qris.ts';
import { buildOtpAuthUri, generateTotpCode, generateTotpSecret, verifyTotpCode } from '../src/lib/totp.ts';
import {
  DEMO_ACCOUNT_PRESETS,
  signDemoSessionToken,
  verifyDemoSessionToken,
} from '../src/lib/demo-session.ts';
import { decryptVaultPayload, encryptVaultPayload } from '../src/lib/encrypted-vault.ts';
import {
  assertSafeOutboundUrl,
  isPrivateOrReservedHostname,
  isPrivateOrReservedIp,
} from '../src/lib/runtime-config.ts';
import { sanitizeCustomCss } from '../src/lib/theme-engine.ts';
import { validateCustomDomainHostname } from '../src/lib/domain-checker.ts';
import { getRoleCapabilities } from '../src/lib/rbac.ts';

interface TestResult {
  suite: string;
  name: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

const results: TestResult[] = [];

async function runCase(suite: string, name: string, fn: () => Promise<void> | void) {
  const t0 = performance.now();
  try {
    await fn();
    const durationMs = Number((performance.now() - t0).toFixed(1));
    results.push({ suite, name, passed: true, durationMs });
    console.log(`  [PASS] (${durationMs}ms) ${name}`);
  } catch (err: any) {
    const durationMs = Number((performance.now() - t0).toFixed(1));
    const msg = err?.stack || err?.message || String(err);
    results.push({ suite, name, passed: false, durationMs, error: msg });
    console.error(`  [FAIL] (${durationMs}ms) ${name}\n         ${err?.message || err}`);
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function main() {
  const storePath = path.resolve(process.cwd(), '.data', 'lensastudio-store.json');
  const hadOriginalStore = fs.existsSync(storePath);
  const originalStoreBytes = hadOriginalStore ? fs.readFileSync(storePath) : null;

  // Dynamic import after LENSA_NO_AUTO_LISTEN=1 is set
  const { createServer } = await import('../server.ts');
  const workerModule = await import('../src/serverless/cloudflare-worker.ts');
  const worker = workerModule.default;

  const app = await createServer();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const createdStorageKeys: string[] = [];
  const createdBackupKeys: string[] = [];
  let superAdminToken = '';
  let customerToken = '';
  let merchantToken = '';

  const originalWebhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
  const originalKycWebhookSecret = process.env.KYC_WEBHOOK_SECRET;

  try {
    // =========================================================================
    // SUITE 1: UNIT & SECURITY UTILITY TESTS
    // =========================================================================
    console.log('\n=== Suite 1: Unit & Security Utility Tests ===');

    await runCase('Unit', 'EMVCo QRIS dynamic payload & CRC-16/CCITT integrity', () => {
      const payload = generateDynamicQrisPayload({
        merchantName: 'Atelier Nusantara',
        merchantCity: 'Jakarta Selatan',
        merchantId: 'ID2026000010293',
        amountIdr: 4500000,
        referenceCode: 'LNS-TEST-001',
      });
      assert.ok(payload.startsWith('000201010212'), 'Dynamic QRIS header expected');
      assert.ok(payload.includes('54074500000'), 'Amount tag 54 expected');
      const bodyWithoutCrc = payload.slice(0, -4);
      const actualCrc = payload.slice(-4);
      const expectedCrc = computeCrc16Ccitt(bodyWithoutCrc);
      assert.equal(actualCrc, expectedCrc, 'CRC-16/CCITT checksum must match');
    });

    await runCase('Unit', 'TOTP 2FA secret generation, code verification & rejection', () => {
      const secret = generateTotpSecret();
      assert.ok(secret.length >= 26, 'Base32 secret length expected');
      const validCode = generateTotpCode(secret);
      assert.match(validCode, /^\d{6}$/);
      assert.equal(verifyTotpCode(secret, validCode), true);
      const wrongCode = validCode === '000000' ? '999999' : '000000';
      assert.equal(verifyTotpCode(secret, wrongCode), false);
      const uri = buildOtpAuthUri('admin@lensastudio.id', secret);
      assert.ok(uri.startsWith('otpauth://totp/'));
    });

    await runCase('Unit', 'Demo session HMAC token sign, verify & tamper rejection', async () => {
      const preset = DEMO_ACCOUNT_PRESETS.find((p) => p.key === 'demo_super_admin')!;
      const token = await signDemoSessionToken(preset);
      assert.ok(token.startsWith('demo_v1.'));
      const verified = await verifyDemoSessionToken(token);
      assert.ok(verified);
      assert.equal(verified.uid, preset.uid);
      assert.equal(verified.role, 'super_admin');

      // Tamper signature byte
      const tampered = `${token.slice(0, -2)}aa`;
      const tamperedResult = await verifyDemoSessionToken(tampered);
      assert.equal(tamperedResult, null, 'Tampered HMAC token must be rejected');
    });

    await runCase('Unit', 'AES-256-GCM Encrypted Vault round-trip & tamper detection', () => {
      const secretPayload = {
        authMode: 'oauth_refresh_token' as const,
        clientId: 'client-123',
        clientSecret: 'super-secret-xyz',
        refreshToken: 'refresh-token-abc',
        linkedCdnEmail: 'cdn-audit@lensastudio.id',
        linkedAt: new Date().toISOString(),
      };
      const envelope = encryptVaultPayload(secretPayload);
      assert.ok(envelope.length > 40);
      assert.ok(!envelope.includes('super-secret-xyz'), 'Ciphertext must not leak plaintext');
      const decrypted = decryptVaultPayload(envelope);
      assert.ok(decrypted);
      assert.equal(decrypted.clientSecret, 'super-secret-xyz');
      assert.equal(decrypted.refreshToken, 'refresh-token-abc');

      const corrupted = decryptVaultPayload(`${envelope.slice(0, -4)}AAAA`);
      assert.equal(corrupted, null, 'Corrupted AES-GCM ciphertext must return null');
    });

    await runCase('Unit', 'Outbound URL guard blocks loopback, metadata, private IPs & creds', () => {
      const blockedUrls = [
        'http://127.0.0.1:3000/api/health',
        'http://localhost:3100/webhook',
        'http://169.254.169.254/latest/meta-data/',
        'http://10.0.0.5/internal',
        'http://192.168.1.10/admin',
        'http://172.16.0.1/metrics',
        'http://100.64.0.1/cgnat',
        'http://[::1]/loopback',
        'http://[::ffff:127.0.0.1]/mapped',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://2130706433/',
        'https://user:pass@api.example.com/hook',
        'file:///etc/passwd',
        'http://studio.local/hook',
      ];
      for (const bad of blockedUrls) {
        assert.throws(
          () => assertSafeOutboundUrl(bad, { allowHttp: true }),
          `Expected outbound URL to be blocked: ${bad}`
        );
      }
      assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
      assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
      assert.equal(isPrivateOrReservedHostname('metadata.google.internal'), true);

      const safe = assertSafeOutboundUrl('https://api.fonnte.com/send', { allowHttp: false });
      assert.equal(safe.hostname, 'api.fonnte.com');
    });

    await runCase('Unit', 'Custom CSS sanitizer neutralizes style breakouts & active expressions', () => {
      const hostileCss = `
        @import url("https://evil.example/x.css");
        body { color: red; background: url(javascript:alert(1)); width: expression(alert(2)); }
        </style><script>alert(3)</script><style>
        .x { behavior: url(evil.htc); -moz-binding: url(evil.xml); }
      `;
      const cleaned = sanitizeCustomCss(hostileCss);
      assert.ok(!/<\/style/i.test(cleaned), 'Must strip </style>');
      assert.ok(!/<script/i.test(cleaned), 'Must strip <script>');
      assert.ok(!/@import/i.test(cleaned), 'Must strip @import');
      assert.ok(!/javascript:/i.test(cleaned), 'Must strip javascript:');
      assert.ok(!/expression\s*\(/i.test(cleaned), 'Must strip expression(');
      assert.ok(!/behavior\s*:/i.test(cleaned), 'Must strip behavior:');
      assert.ok(!/-moz-binding\s*:/i.test(cleaned), 'Must strip -moz-binding:');
    });

    await runCase('Unit', 'Custom domain validator rejects internal/private hosts & accepts FQDNs', () => {
      assert.equal(validateCustomDomainHostname('localhost').valid, false);
      assert.equal(validateCustomDomainHostname('127.0.0.1').valid, false);
      assert.equal(validateCustomDomainHostname('studio.local').valid, false);
      assert.equal(validateCustomDomainHostname('metadata.google.internal').valid, false);
      assert.equal(validateCustomDomainHostname('booking.luminaatelier.id').valid, true);
    });

    await runCase('Unit', 'RBAC capability matrix enforces strict role boundaries', () => {
      const superCaps = getRoleCapabilities('super_admin');
      const custCaps = getRoleCapabilities('customer');
      const merchCaps = getRoleCapabilities('merchant');
      const techCaps = getRoleCapabilities('staff', 'tech_support');

      assert.equal(superCaps.canManageServerDefaults, true);
      assert.equal(superCaps.canReviewKyc, true);
      assert.equal(custCaps.canManageBusinessSettings, false);
      assert.equal(custCaps.canOperateBookings, false);
      assert.equal(custCaps.canManageUsers, false);
      assert.equal(merchCaps.canOperateBookings, true);
      assert.equal(merchCaps.canManageBusinessSettings, false);
      assert.equal(techCaps.canManageCustomDomains, true);
      assert.equal(techCaps.canReviewKyc, false);
    });

    // =========================================================================
    // SUITE 2: NODE EXPRESS API, SSR, RBAC, STORAGE & WEBHOOK TESTS
    // =========================================================================
    console.log('\n=== Suite 2: Node Express API, SSR, RBAC & Storage Tests ===');

    await runCase('Node API', 'Health, capabilities, bootstrap & safe HTTP response headers', async () => {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.equal(healthRes.headers.get('x-dns-prefetch-control'), 'off');
      assert.equal(healthRes.headers.get('x-powered-by'), null, 'x-powered-by must be disabled');
      assert.equal(healthRes.headers.get('x-frame-options'), null, 'x-frame-options must not block iframe');

      const capRes = await fetch(`${baseUrl}/api/system/capabilities`);
      assert.equal(capRes.status, 200);
      const capJson = (await capRes.json()) as any;
      assert.ok(capJson.runtime);

      const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
      assert.equal(bootRes.status, 200);
      const bootJson = (await bootRes.json()) as any;
      assert.ok(Array.isArray(bootJson.merchants) && bootJson.merchants.length > 0);
    });

    await runCase('Node API', 'SSR HTML metadata & JSON-LD escape hostile route paths + sitemap/robots', async () => {
      const payloadPath = `/blog/test%22%3E%3Cscript%3Ealert(1)%3C/script%3E`;
      const ssrRes = await fetch(`${baseUrl}${payloadPath}`);
      assert.equal(ssrRes.status, 200);
      const html = await ssrRes.text();
      assert.ok(!html.includes('<script>alert(1)</script>'), 'Unescaped script breakout must not appear in HTML');

      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
      assert.equal(sitemapRes.status, 200);
      const sitemapXml = await sitemapRes.text();
      assert.ok(sitemapXml.includes('<urlset'));

      const robotsRes = await fetch(`${baseUrl}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      assert.ok((await robotsRes.text()).includes('Sitemap:'));
    });

    await runCase('Node API', 'Demo login issues valid tokens for Super Admin, Merchant & Customer', async () => {
      const login = async (presetKey: string) => {
        const res = await fetch(`${baseUrl}/api/auth/demo-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ presetKey }),
        });
        assert.equal(res.status, 200, `Demo login failed for ${presetKey}`);
        const json = (await res.json()) as any;
        assert.ok(json.token);
        return json.token as string;
      };
      superAdminToken = await login('demo_super_admin');
      customerToken = await login('demo_customer');
      merchantToken = await login('demo_photographer');
    });

    await runCase('Node API', 'Strict RBAC blocks unauthenticated (401) & customer (403) privileged calls', async () => {
      // Unauthenticated checks -> 401
      const unauthChecks: Array<[string, string, unknown?]> = [
        ['GET', '/api/users'],
        ['PATCH', '/api/settings', { siteTagline: 'nope' }],
        ['POST', '/api/packages', { merchantId: 1, title: 'x', priceIdr: 100000 }],
        ['POST', '/api/api-keys', { label: 'x' }],
        ['GET', '/api/invoices/export'],
      ];
      for (const [method, endpoint, body] of unauthChecks) {
        const res = await fetch(`${baseUrl}${endpoint}`, {
          method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, 401, `Expected 401 for unauth ${method} ${endpoint}, got ${res.status}`);
      }

      // Customer checks -> 403
      const customerChecks: Array<[string, string, unknown?]> = [
        ['GET', '/api/users'],
        ['PATCH', '/api/users/demo-sim-customer/role', { role: 'super_admin' }],
        ['PATCH', '/api/settings', { siteTagline: 'hacked' }],
        ['POST', '/api/api-keys', { label: 'stolen' }],
        ['POST', '/api/packages', { merchantId: 1, title: 'x', priceIdr: 100000 }],
        ['PATCH', '/api/bookings/1', { status: 'confirmed' }],
        ['GET', '/api/invoices/export'],
        ['POST', '/api/notifications/test', { channel: 'email' }],
        ['POST', '/api/qris/generate-custom', { amountIdr: 50000, merchantName: 'X' }],
      ];
      for (const [method, endpoint, body] of customerChecks) {
        const res = await fetch(`${baseUrl}${endpoint}`, {
          method,
          headers: {
            Authorization: `Bearer ${customerToken}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, 403, `Expected 403 for customer ${method} ${endpoint}, got ${res.status}`);
      }

      // Super Admin succeeds
      const usersRes = await fetch(`${baseUrl}/api/users`, {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });
      assert.equal(usersRes.status, 200);
    });

    await runCase('Node API', 'Public API v1 key lifecycle, safe merchant projection & revocation', async () => {
      const openapiRes = await fetch(`${baseUrl}/api/v1/openapi.json`);
      assert.equal(openapiRes.status, 200);

      const noKeyRes = await fetch(`${baseUrl}/api/v1/studios`);
      assert.equal(noKeyRes.status, 401);

      const createKeyRes = await fetch(`${baseUrl}/api/api-keys`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          label: 'Audit Suite Key',
          scopes: ['read:studios', 'read:packages', 'read:portfolio', 'read:blog'],
        }),
      });
      assert.equal(createKeyRes.status, 201);
      const keyData = (await createKeyRes.json()) as any;
      assert.ok(keyData.rawSecretKey && keyData.key?.id);

      const studiosRes = await fetch(`${baseUrl}/api/v1/studios`, {
        headers: { 'X-API-Key': keyData.rawSecretKey },
      });
      assert.equal(studiosRes.status, 200);
      const studiosJson = (await studiosRes.json()) as any;
      assert.ok(Array.isArray(studiosJson.data) && studiosJson.data.length > 0);
      assert.equal(studiosJson.data[0].ownerUid, undefined, 'ownerUid must not leak in public v1');
      assert.equal(studiosJson.data[0].qrisMerchantId, undefined, 'qrisMerchantId must not leak in public v1');

      const revokeRes = await fetch(`${baseUrl}/api/api-keys/${encodeURIComponent(keyData.key.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });
      assert.equal(revokeRes.status, 200);

      const revokedTry = await fetch(`${baseUrl}/api/v1/studios`, {
        headers: { 'X-API-Key': keyData.rawSecretKey },
      });
      assert.ok(
        revokedTry.status === 401 || revokedTry.status === 403,
        `Revoked API key must immediately fail (401/403), got ${revokedTry.status}`
      );
    });

    await runCase('Node API', 'Webhook secret verification rejects invalid/missing secrets', async () => {
      process.env.PAYMENT_WEBHOOK_SECRET = 'audit-webhook-secret-999';
      process.env.KYC_WEBHOOK_SECRET = 'audit-kyc-secret-999';

      const badPay = await fetch(`${baseUrl}/api/webhooks/qris-gopay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'wrong' },
        body: JSON.stringify({ paymentId: 999999, status: 'paid' }),
      });
      assert.equal(badPay.status, 401);

      const badKyc = await fetch(`${baseUrl}/api/webhooks/kyc/verihubs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 999, status: 'verified' }),
      });
      assert.equal(badKyc.status, 401);

      const validPay = await fetch(`${baseUrl}/api/webhooks/qris-gopay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-secret': 'audit-webhook-secret-999',
        },
        body: JSON.stringify({ paymentId: 999999, status: 'paid' }),
      });
      assert.notEqual(validPay.status, 401, 'Valid webhook secret should pass auth guard');
    });

    await runCase('Node API', 'Private vs public storage isolation blocks unauth CDN access to KYC files', async () => {
      const samplePngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const uploadRes = await fetch(`${baseUrl}/api/storage/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${customerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fileName: 'ktp-audit-test.png',
          mimeType: 'image/png',
          contentBase64: samplePngBase64,
          visibility: 'private',
          scope: 'kyc_attachment',
        }),
      });
      assert.equal(uploadRes.status, 201);
      const uploaded = (await uploadRes.json()) as any;
      const key = uploaded.file?.key as string;
      assert.ok(key);
      createdStorageKeys.push(key);

      // Must NOT be served from public CDN endpoint
      const publicTry = await fetch(`${baseUrl}/api/cdn/media/${encodeURIComponent(key)}`);
      assert.ok(
        publicTry.status === 403 || publicTry.status === 404,
        `Private file must be blocked on public CDN, got ${publicTry.status}`
      );

      // Must be readable by owner via private endpoint
      const ownerTry = await fetch(`${baseUrl}/api/storage/private/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert.equal(ownerTry.status, 200);

      // Must be blocked for a different non-admin user (merchant)
      const otherTry = await fetch(`${baseUrl}/api/storage/private/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${merchantToken}` },
      });
      assert.equal(otherTry.status, 403, 'Non-owner non-admin must not read private attachment');

      // Super admin can clean up
      const delRes = await fetch(`${baseUrl}/api/storage/files/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });
      assert.equal(delRes.status, 200);
      createdStorageKeys.pop();
    });

    await runCase('Node API', 'Encrypted backup snapshot create, list, download & delete round-trip', async () => {
      const createRes = await fetch(`${baseUrl}/api/storage/backups`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ note: 'audit-suite-snapshot' }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as any;
      const backupKey = (created.snapshot?.key || created.backup?.key) as string;
      assert.ok(backupKey);
      createdBackupKeys.push(backupKey);

      const listRes = await fetch(`${baseUrl}/api/storage/backups`, {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as any;
      const listItems = listJson.snapshots || listJson.backups || [];
      assert.ok(listItems.some((b: any) => b.key === backupKey));

      const dlRes = await fetch(
        `${baseUrl}/api/storage/backups/${encodeURIComponent(backupKey)}/download`,
        { headers: { Authorization: `Bearer ${superAdminToken}` } }
      );
      assert.equal(dlRes.status, 200);

      const delRes = await fetch(`${baseUrl}/api/storage/backups/${encodeURIComponent(backupKey)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${superAdminToken}` },
      });
      assert.equal(delRes.status, 200);
      createdBackupKeys.pop();
    });

    await runCase('Node API', 'Booking input validation (400) & duplicate slot conflict (409)', async () => {
      const badDate = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId: 1,
          packageId: 1,
          customerName: 'Bad Date',
          customerEmail: 'bad@example.com',
          sessionDate: 'not-a-date',
          startTime: '10:00',
        }),
      });
      assert.equal(badDate.status, 400);

      const badEmail = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId: 1,
          packageId: 1,
          customerName: 'Bad Email',
          customerEmail: 'invalid-email',
          sessionDate: '2026-12-20',
          startTime: '11:00',
        }),
      });
      assert.equal(badEmail.status, 400);

      const first = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId: 1,
          packageId: 1,
          customerName: 'First Client',
          customerEmail: 'first@example.com',
          sessionDate: '2026-12-21',
          startTime: '14:00',
        }),
      });
      assert.equal(first.status, 201);

      const dup = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId: 1,
          packageId: 1,
          customerName: 'Second Client',
          customerEmail: 'second@example.com',
          sessionDate: '2026-12-21',
          startTime: '14:00',
        }),
      });
      assert.equal(dup.status, 409);
    });

    // =========================================================================
    // SUITE 3: CLOUDFLARE WORKER STANDALONE PARITY TESTS
    // =========================================================================
    console.log('\n=== Suite 3: Cloudflare Workers Runtime Parity Tests ===');

    const edgeEnv: any = {
      APP_ENV: 'demo',
      LOCK_APP_ENV: 'false',
      DRIVE_VAULT_SECRET: 'edge-audit-vault-secret-32bytes!!',
      KYC_WEBHOOK_SECRET: 'edge-kyc-secret-999',
      PAYMENT_WEBHOOK_SECRET: 'edge-pay-secret-999',
    };

    const edgeFetch = (
      route: string,
      init?: RequestInit,
      customEnv: any = edgeEnv
    ): Promise<Response> => {
      const req = new Request(`https://edge.lensastudio.test${route}`, init);
      return worker.fetch(req, customEnv);
    };

    let edgeSuperToken = '';
    let edgeCustomerToken = '';

    await runCase('Edge Worker', 'Health, capabilities, bootstrap & escaped sitemap.xml', async () => {
      const h = await edgeFetch('/api/health');
      assert.equal(h.status, 200);
      const c = await edgeFetch('/api/system/capabilities');
      assert.equal(c.status, 200);
      const b = await edgeFetch('/api/bootstrap');
      assert.equal(b.status, 200);
      const sm = await edgeFetch('/sitemap.xml');
      assert.equal(sm.status, 200);
      assert.ok((await sm.text()).includes('<urlset'));
    });

    await runCase('Edge Worker', 'Demo login & RBAC parity blocks unauth (401) and customer (403)', async () => {
      const loginEdge = async (presetKey: string) => {
        const res = await edgeFetch('/api/auth/demo-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ presetKey }),
        });
        assert.equal(res.status, 200);
        const j = (await res.json()) as any;
        return j.token as string;
      };
      edgeSuperToken = await loginEdge('demo_super_admin');
      edgeCustomerToken = await loginEdge('demo_customer');

      assert.equal((await edgeFetch('/api/users')).status, 401);

      const blockedForCustomer: Array<[string, string, unknown?]> = [
        ['GET', '/api/users'],
        ['PATCH', '/api/users/demo-sim-customer/role', { role: 'super_admin' }],
        ['PATCH', '/api/settings', { siteTagline: 'hacked' }],
        ['POST', '/api/billing/invoices/generate', { merchantId: 1 }],
        ['POST', '/api/api-keys', { label: 'unauthorized' }],
        ['PATCH', '/api/bookings/1', { status: 'confirmed' }],
      ];
      for (const [method, route, body] of blockedForCustomer) {
        const res = await edgeFetch(route, {
          method,
          headers: {
            Authorization: `Bearer ${edgeCustomerToken}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, 403, `Edge expected 403 for customer ${method} ${route}, got ${res.status}`);
      }

      const adminUsers = await edgeFetch('/api/users', {
        headers: { Authorization: `Bearer ${edgeSuperToken}` },
      });
      assert.equal(adminUsers.status, 200);
    });

    await runCase('Edge Worker', 'Rejects private custom domains & validates booking/conflicts', async () => {
      const badDomain = await edgeFetch('/api/domains', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${edgeSuperToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ merchantId: 1, domain: '169.254.169.254' }),
      });
      assert.equal(badDomain.status, 400);

      const first = await edgeFetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId: 1,
          packageId: 1,
          customerName: 'Edge First',
          customerEmail: 'edge1@example.com',
          sessionDate: '2026-12-22',
          startTime: '09:00',
        }),
      });
      assert.equal(first.status, 201);
      const firstJson = (await first.json()) as any;

      const dup = await edgeFetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId: 1,
          packageId: 1,
          customerName: 'Edge Dup',
          customerEmail: 'edge2@example.com',
          sessionDate: '2026-12-22',
          startTime: '09:00',
        }),
      });
      assert.equal(dup.status, 409);

      // Payment simulation must be blocked when env.APP_ENV === 'production'
      const prodEnv = { ...edgeEnv, APP_ENV: 'production', LOCK_APP_ENV: 'true' };
      const simInProd = await edgeFetch(
        `/api/payments/${firstJson.payment.id}/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ simulated: true }),
        },
        prodEnv
      );
      assert.equal(simInProd.status, 403, 'Payment simulation must be blocked in production mode');
    });

    await runCase('Edge Worker', 'API v1 OpenAPI + SHA-256 X-API-Key auth, projection & revoke parity', async () => {
      assert.equal((await edgeFetch('/api/v1/openapi.json')).status, 200);
      assert.equal((await edgeFetch('/api/v1/studios')).status, 401);

      const createdRes = await edgeFetch('/api/api-keys', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${edgeSuperToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          label: 'Edge Audit Key',
          scopes: ['read:studios', 'read:packages'],
        }),
      });
      assert.equal(createdRes.status, 201);
      const created = (await createdRes.json()) as any;
      assert.ok(created.rawSecretKey);

      const studiosRes = await edgeFetch('/api/v1/studios', {
        headers: { 'X-API-Key': created.rawSecretKey },
      });
      assert.equal(studiosRes.status, 200);
      const studiosJson = (await studiosRes.json()) as any;
      assert.equal(studiosJson.data[0].ownerUid, undefined);
      assert.equal(studiosJson.data[0].qrisMerchantId, undefined);

      const revokeRes = await edgeFetch(`/api/api-keys/${encodeURIComponent(created.key.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${edgeSuperToken}` },
      });
      assert.equal(revokeRes.status, 200);

      const afterRevoke = await edgeFetch('/api/v1/studios', {
        headers: { 'X-API-Key': created.rawSecretKey },
      });
      assert.equal(afterRevoke.status, 401);
    });

    await runCase('Edge Worker', 'AI governance kill-switch (403) & honest 503 without GEMINI_API_KEY', async () => {
      // Unconfigured GEMINI_API_KEY returns honest 503 (never fabricated FAQ reply)
      const unconfigured = await edgeFetch('/api/ai/gemma-faq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'How does QRIS work?' }),
      });
      assert.equal(unconfigured.status, 503, `Expected 503 without GEMINI_API_KEY, got ${unconfigured.status}`);

      // Disable global AI via governance endpoint -> 403
      const toggleOff = await edgeFetch('/api/governance/ai', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${edgeSuperToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ globalAiEnabled: false }),
      });
      assert.equal(toggleOff.status, 200);

      const disabledResp = await edgeFetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Recommend a studio' }),
      });
      assert.equal(disabledResp.status, 403, 'Global AI kill switch must return 403');
    });

    // =========================================================================
    // SUITE 4: HIGH-CONCURRENCY STRESS & LOAD BENCHMARKS
    // =========================================================================
    console.log('\n=== Suite 4: High-Concurrency Stress & Load Benchmarks ===');

    await runCase('Stress', '50-Way Simultaneous Double-Booking Race -> exact 1x 201, 49x 409, 0x 5xx', async () => {
      const RACE_COUNT = 50;
      const raceDate = '2026-12-28';
      const raceTime = '10:00';
      const latencies: number[] = [];

      const t0 = performance.now();
      const responses = await Promise.all(
        Array.from({ length: RACE_COUNT }, async (_, idx) => {
          const reqStart = performance.now();
          const res = await fetch(`${baseUrl}/api/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              merchantId: 1,
              packageId: 1,
              customerName: `Race Contender ${idx + 1}`,
              customerEmail: `race${idx + 1}@example.com`,
              sessionDate: raceDate,
              startTime: raceTime,
            }),
          });
          latencies.push(performance.now() - reqStart);
          return res.status;
        })
      );
      const totalMs = Number((performance.now() - t0).toFixed(1));
      latencies.sort((a, b) => a - b);

      const count201 = responses.filter((s) => s === 201).length;
      const count409 = responses.filter((s) => s === 409).length;
      const count5xx = responses.filter((s) => s >= 500).length;

      console.log(
        `         Race telemetry: 50 concurrent POST /api/bookings in ${totalMs}ms | ` +
          `201=${count201}, 409=${count409}, 5xx=${count5xx} | ` +
          `p50=${percentile(latencies, 50)}ms p95=${percentile(latencies, 95)}ms p99=${percentile(latencies, 99)}ms`
      );

      assert.equal(count201, 1, `Expected exactly 1 winning booking (201), got ${count201}`);
      assert.equal(count409, RACE_COUNT - 1, `Expected 49 conflicts (409), got ${count409}`);
      assert.equal(count5xx, 0, `Expected 0 server errors, got ${count5xx}`);

      // Verify exactly 1 booking persisted for that slot
      const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
      const boot = (await bootRes.json()) as any;
      const persistedMatches = (boot.bookings || []).filter(
        (b: any) => b.merchantId === 1 && b.sessionDate === raceDate && b.startTime === raceTime
      );
      assert.equal(persistedMatches.length, 1, 'Store must contain exactly 1 persisted booking for race slot');
    });

    await runCase('Stress', '250-Request Mixed Load Burst (concurrency 25) + JSON store integrity', async () => {
      // Create temporary v1 API key for mixed load
      const keyRes = await fetch(`${baseUrl}/api/api-keys`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ label: 'Stress Burst Key', scopes: ['read:studios'] }),
      });
      const keyJson = (await keyRes.json()) as any;
      const v1Key = keyJson.rawSecretKey as string;

      const TOTAL_REQUESTS = 250;
      const CONCURRENCY = 25;
      const latencies: number[] = [];
      let status2xx = 0;
      let status4xx = 0;
      let status5xx = 0;

      const jobs: Array<() => Promise<void>> = [];
      for (let i = 0; i < TOTAL_REQUESTS; i++) {
        jobs.push(async () => {
          const tReq = performance.now();
          let res: Response;
          const mod = i % 10;
          if (mod === 0) {
            // 25 unique-slot booking writes (10% writes, 90% reads)
            const writeIdx = Math.floor(i / 10);
            const day = String(1 + (writeIdx % 25)).padStart(2, '0');
            const hour = String(9 + (writeIdx % 8)).padStart(2, '0');
            res = await fetch(`${baseUrl}/api/bookings`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                merchantId: 2,
                packageId: 2,
                customerName: `Burst User ${writeIdx}`,
                customerEmail: `burst${writeIdx}@example.com`,
                sessionDate: `2027-01-${day}`,
                startTime: `${hour}:00`,
              }),
            });
          } else if (mod <= 3) {
            res = await fetch(`${baseUrl}/api/health`);
          } else if (mod <= 5) {
            res = await fetch(`${baseUrl}/api/system/capabilities`);
          } else if (mod <= 7) {
            res = await fetch(`${baseUrl}/api/v1/studios`, {
              headers: { 'X-API-Key': v1Key },
            });
          } else {
            res = await fetch(`${baseUrl}/api/bootstrap`);
          }
          await res.arrayBuffer();
          latencies.push(performance.now() - tReq);
          if (res.status >= 200 && res.status < 300) status2xx++;
          else if (res.status >= 400 && res.status < 500) status4xx++;
          else status5xx++;
        });
      }

      let cursor = 0;
      const tStart = performance.now();
      await Promise.all(
        Array.from({ length: CONCURRENCY }, async () => {
          while (cursor < jobs.length) {
            const idx = cursor++;
            await jobs[idx]();
          }
        })
      );
      const elapsedMs = Number((performance.now() - tStart).toFixed(1));
      latencies.sort((a, b) => a - b);
      const rps = Number(((TOTAL_REQUESTS / elapsedMs) * 1000).toFixed(1));

      console.log(
        `         Load telemetry: ${TOTAL_REQUESTS} reqs @ c=${CONCURRENCY} in ${elapsedMs}ms (${rps} req/s) | ` +
          `2xx=${status2xx}, 4xx=${status4xx}, 5xx=${status5xx} | ` +
          `p50=${percentile(latencies, 50)}ms p95=${percentile(latencies, 95)}ms p99=${percentile(latencies, 99)}ms`
      );

      assert.equal(status5xx, 0, `Expected 0 HTTP 5xx under load, got ${status5xx}`);
      assert.equal(status2xx, TOTAL_REQUESTS, `Expected all 250 requests to succeed (2xx), got ${status2xx}`);

      // Verify fallback JSON store integrity if present on disk
      if (fs.existsSync(storePath)) {
        const raw = fs.readFileSync(storePath, 'utf-8');
        const parsed = JSON.parse(raw);
        assert.ok(Array.isArray(parsed.bookings), 'Fallback JSON store must parse cleanly after concurrent writes');
      }
    });
  } finally {
    // Cleanup any leftover test storage or backup files
    for (const key of createdStorageKeys) {
      await fetch(`${baseUrl}/api/storage/files/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }).catch(() => {});
    }
    for (const key of createdBackupKeys) {
      await fetch(`${baseUrl}/api/storage/backups/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }).catch(() => {});
    }

    // Restore original env vars
    if (originalWebhookSecret === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
    else process.env.PAYMENT_WEBHOOK_SECRET = originalWebhookSecret;
    if (originalKycWebhookSecret === undefined) delete process.env.KYC_WEBHOOK_SECRET;
    else process.env.KYC_WEBHOOK_SECRET = originalKycWebhookSecret;

    await new Promise<void>((resolve) => server.close(() => resolve()));

    // Restore original fallback JSON store so live workspace stays spotless
    if (hadOriginalStore && originalStoreBytes) {
      fs.writeFileSync(storePath, originalStoreBytes);
    } else if (!hadOriginalStore && fs.existsSync(storePath)) {
      fs.unlinkSync(storePath);
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log(`\n=============================================================`);
  console.log(`Audit Suite Summary: ${passedCount}/${results.length} passed, ${failedCount} failed`);
  console.log(`=============================================================`);

  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Audit suite crashed:', err);
  process.exit(1);
});
