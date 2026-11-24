import dns from 'dns';
import tls from 'tls';
import type {
  DomainDiagnosticsSnapshot,
  DomainErrorLog,
  DomainPropagationResolverResult,
  TenantDomain,
} from '../types/platform.ts';
import { isPrivateOrReservedHostname, isPrivateOrReservedIp } from './runtime-config.ts';

const dnsPromises = dns.promises;

const HOSTNAME_REGEX = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function normalizeCustomDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/\.$/, '');
}

export function validateCustomDomainHostname(domain: string): { valid: boolean; reason?: string } {
  const normalized = normalizeCustomDomain(domain);
  if (!normalized) return { valid: false, reason: 'Domain hostname is required.' };
  if (isPrivateOrReservedHostname(normalized)) {
    return {
      valid: false,
      reason: 'Private IP ranges, localhost, link-local, and internal hostnames are blocked.',
    };
  }
  if (!HOSTNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      reason: 'Invalid public hostname format (example: studio.clientbrand.com or clientbrand.id).',
    };
  }
  return { valid: true };
}

export function getExpectedCnameTarget(): string {
  return (process.env.CUSTOM_DOMAIN_CNAME_TARGET || 'edge.lensastudio.id').toLowerCase();
}

export function getExpectedARecord(): string {
  return process.env.CUSTOM_DOMAIN_A_RECORD || '34.101.142.88';
}

export function getExpectedAAAARecord(): string {
  return process.env.CUSTOM_DOMAIN_AAAA_RECORD || '2600:1901:0:b2e4::1';
}

interface TlsInspectionResult {
  authorized: boolean;
  protocol: string;
  issuer: string;
  subjectCN: string;
  validTo: string;
  daysRemaining: number;
  errorCode?: string;
  errorMessage?: string;
}

async function inspectTlsCertificate(
  domain: string,
  timeoutMs = 4500
): Promise<TlsInspectionResult> {
  const hostCheck = validateCustomDomainHostname(domain);
  if (!hostCheck.valid) {
    return {
      authorized: false,
      protocol: '',
      issuer: '',
      subjectCN: '',
      validTo: '',
      daysRemaining: 0,
      errorCode: 'BLOCKED_HOST',
      errorMessage: hostCheck.reason || 'Hostname blocked before TLS inspection.',
    };
  }

  let resolvedAddresses: Array<{ address: string; family: number }> = [];
  try {
    resolvedAddresses = await dnsPromises.lookup(domain, { all: true });
  } catch (err: any) {
    return {
      authorized: false,
      protocol: '',
      issuer: '',
      subjectCN: '',
      validTo: '',
      daysRemaining: 0,
      errorCode: err?.code || 'ENOTFOUND',
      errorMessage: err?.message || `Unable to resolve ${domain} prior to TLS probe.`,
    };
  }

  if (
    resolvedAddresses.length === 0 ||
    resolvedAddresses.some((entry) => isPrivateOrReservedIp(entry.address))
  ) {
    return {
      authorized: false,
      protocol: '',
      issuer: '',
      subjectCN: '',
      validTo: '',
      daysRemaining: 0,
      errorCode: 'PRIVATE_IP_BLOCKED',
      errorMessage: `TLS probe blocked: ${domain} resolved to a private or reserved network address.`,
    };
  }

  const targetIp = resolvedAddresses[0].address;

  return new Promise((resolve) => {
    let socket: tls.TLSSocket | null = null;
    let settled = false;

    const finish = (res: TlsInspectionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket && !socket.destroyed) {
        socket.destroy();
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({
        authorized: false,
        protocol: '',
        issuer: '',
        subjectCN: '',
        validTo: '',
        daysRemaining: 0,
        errorCode: 'ETIMEDOUT',
        errorMessage: `TLS handshake timed out after ${timeoutMs}ms on port 443`,
      });
    }, timeoutMs);

    try {
      socket = tls.connect(
        {
          host: targetIp,
          port: 443,
          servername: domain,
          rejectUnauthorized: false,
        },
        () => {
          const cert = socket?.getPeerCertificate(false);
          const authorized = Boolean(socket?.authorized);
          const authErr = socket?.authorizationError
            ? String(socket.authorizationError)
            : '';
          const protocol = socket?.getProtocol?.() || 'TLS';

          const rawIssuer = cert?.issuer
            ? cert.issuer.O || cert.issuer.CN || JSON.stringify(cert.issuer)
            : '';
          const issuerName = Array.isArray(rawIssuer) ? rawIssuer[0] || '' : String(rawIssuer);
          const rawSubjectCn = cert?.subject?.CN || '';
          const subjectCN = Array.isArray(rawSubjectCn) ? rawSubjectCn[0] || '' : String(rawSubjectCn);
          const validToDate = cert?.valid_to ? new Date(cert.valid_to) : null;
          const validTo = validToDate && !isNaN(validToDate.getTime()) ? validToDate.toISOString() : '';
          const daysRemaining = validToDate
            ? Math.ceil((validToDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
            : 0;

          finish({
            authorized: authorized && daysRemaining > 0,
            protocol,
            issuer: issuerName || 'Unknown CA',
            subjectCN,
            validTo,
            daysRemaining,
            errorCode: authorized ? undefined : authErr || 'CERT_UNTRUSTED',
            errorMessage: authorized
              ? undefined
              : `SSL certificate verification failed: ${authErr || 'Untrusted or mismatched SAN/CN'}`,
          });
        }
      );

      socket.on('error', (err: any) => {
        finish({
          authorized: false,
          protocol: '',
          issuer: '',
          subjectCN: '',
          validTo: '',
          daysRemaining: 0,
          errorCode: err?.code || 'TLS_ERROR',
          errorMessage: err?.message || 'Unable to negotiate TLS/SSL on port 443',
        });
      });
    } catch (err: any) {
      finish({
        authorized: false,
        protocol: '',
        issuer: '',
        subjectCN: '',
        validTo: '',
        daysRemaining: 0,
        errorCode: err?.code || 'TLS_INIT_ERROR',
        errorMessage: err?.message || 'TLS probe failed',
      });
    }
  });
}

async function queryDohResolver(
  domain: string,
  expectedCnameTarget: string,
  expectedARecord: string,
  resolver: { name: string; ip: string; url: string }
): Promise<DomainPropagationResolverResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);

  try {
    const res = await fetch(`${resolver.url}?name=${encodeURIComponent(domain)}&type=CNAME`, {
      headers: { Accept: 'application/dns-json' },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        resolverName: resolver.name,
        resolverIp: resolver.ip,
        status: 'error',
        answers: [],
        latencyMs,
        error: `DoH HTTP ${res.status}`,
      };
    }

    const json = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
    let answers = (json.Answer || []).map((a) => String(a.data || '').replace(/\.$/, '').toLowerCase());

    if (answers.length === 0) {
      // Fallback query A record for apex domains
      const aRes = await fetch(`${resolver.url}?name=${encodeURIComponent(domain)}&type=A`, {
        headers: { Accept: 'application/dns-json' },
        signal: controller.signal,
      });
      if (aRes.ok) {
        const aJson = (await aRes.json()) as { Answer?: Array<{ data: string }> };
        answers = (aJson.Answer || []).map((a) => String(a.data || '').trim());
      }
    }

    if (answers.length === 0) {
      return {
        resolverName: resolver.name,
        resolverIp: resolver.ip,
        status: 'missing',
        answers: [],
        latencyMs,
        error: 'No A or CNAME record propagated on this resolver yet',
      };
    }

    const matched =
      answers.includes(expectedCnameTarget.toLowerCase()) || answers.includes(expectedARecord);

    return {
      resolverName: resolver.name,
      resolverIp: resolver.ip,
      status: matched ? 'propagated' : 'mismatch',
      answers,
      latencyMs,
    };
  } catch (err: any) {
    return {
      resolverName: resolver.name,
      resolverIp: resolver.ip,
      status: 'error',
      answers: [],
      latencyMs: Date.now() - started,
      error: err?.name === 'AbortError' ? 'Resolver timed out' : err?.message || 'DoH query failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runFullDomainDiagnostics(
  domainRecord: TenantDomain
): Promise<{
  dnsStatus: TenantDomain['dnsStatus'];
  sslStatus: TenantDomain['sslStatus'];
  sslIssuer: string;
  sslExpiresAt: string;
  snapshot: DomainDiagnosticsSnapshot;
  errors: Array<Omit<DomainErrorLog, 'id' | 'domainId' | 'domain' | 'createdAt'>>;
}> {
  const domain = normalizeCustomDomain(domainRecord.domain);
  const expectedTarget = (domainRecord.expectedTarget || getExpectedCnameTarget()).toLowerCase();
  const expectedIp = getExpectedARecord();
  const errors: Array<Omit<DomainErrorLog, 'id' | 'domainId' | 'domain' | 'createdAt'>> = [];

  let aRecords: string[] = [];
  let aaaaRecords: string[] = [];
  let cnameRecords: string[] = [];
  let txtRecords: string[] = [];

  // 1. A & AAAA Lookup
  try {
    aRecords = await dnsPromises.resolve4(domain);
  } catch (err: any) {
    if (err?.code !== 'ENODATA') {
      errors.push({
        checkStage: 'dns_a',
        severity: 'warning',
        errorCode: err?.code || 'DNS_A_ERROR',
        message: `IPv4 A lookup failed for ${domain}: ${err?.message || err?.code}`,
        remediationHint: `Point apex A record to ${expectedIp} or configure CNAME to ${expectedTarget}.`,
      });
    }
  }

  try {
    aaaaRecords = await dnsPromises.resolve6(domain);
  } catch {
    // Optional IPv6 AAAA record
  }

  // 2. CNAME Lookup
  try {
    cnameRecords = (await dnsPromises.resolveCname(domain)).map((r) =>
      r.replace(/\.$/, '').toLowerCase()
    );
  } catch (err: any) {
    if (domainRecord.verificationMethod === 'cname_txt') {
      errors.push({
        checkStage: 'dns_cname',
        severity: 'error',
        errorCode: err?.code || 'CNAME_MISSING',
        message: `CNAME lookup for ${domain} returned ${err?.code || err?.message}.`,
        remediationHint: `Add a CNAME record on your DNS provider pointing ${domain} -> ${expectedTarget}.`,
      });
    }
  }

  // 3. TXT Ownership Challenge (_lensastudio-verify.<domain>)
  const txtHost = `_lensastudio-verify.${domain}`;
  try {
    const rawTxt = await dnsPromises.resolveTxt(txtHost);
    txtRecords = rawTxt.flat();
  } catch (err: any) {
    // Also probe apex TXT as convenience fallback
    try {
      const rootTxt = await dnsPromises.resolveTxt(domain);
      txtRecords = rootTxt.flat();
    } catch {
      errors.push({
        checkStage: 'dns_txt',
        severity: 'error',
        errorCode: err?.code || 'TXT_MISSING',
        message: `Ownership TXT record not found at ${txtHost} (${err?.code || 'ENOTFOUND'}).`,
        remediationHint: `Create a TXT record at ${txtHost} with exact value: ${domainRecord.verificationToken}`,
      });
    }
  }

  const cnameMatched = cnameRecords.includes(expectedTarget);
  const aMatched = aRecords.includes(expectedIp);
  const txtMatched = txtRecords.includes(domainRecord.verificationToken);

  if (cnameRecords.length > 0 && !cnameMatched && domainRecord.verificationMethod === 'cname_txt') {
    errors.push({
      checkStage: 'dns_cname',
      severity: 'error',
      errorCode: 'CNAME_TARGET_MISMATCH',
      message: `CNAME points to [${cnameRecords.join(', ')}] instead of ${expectedTarget}.`,
      remediationHint: `Update the CNAME target for ${domain} to ${expectedTarget} and lower TTL to 300s.`,
    });
  }

  if (txtRecords.length > 0 && !txtMatched) {
    errors.push({
      checkStage: 'dns_txt',
      severity: 'error',
      errorCode: 'TXT_TOKEN_MISMATCH',
      message: `TXT records found at ${txtHost}, but none match challenge token ${domainRecord.verificationToken}.`,
      remediationHint: `Ensure exact TXT record value "${domainRecord.verificationToken}" without extra quotes or spaces.`,
    });
  }

  // 4. SSL / TLS SNI Certificate Check
  const tlsRes = await inspectTlsCertificate(domain);
  let sslStatus: TenantDomain['sslStatus'] = 'pending';
  if (tlsRes.authorized) {
    sslStatus = tlsRes.daysRemaining <= 14 ? 'expiring_soon' : 'active';
    if (sslStatus === 'expiring_soon') {
      errors.push({
        checkStage: 'ssl_handshake',
        severity: 'warning',
        errorCode: 'CERT_EXPIRING_SOON',
        message: `TLS certificate for ${domain} expires in ${tlsRes.daysRemaining} day(s) (${tlsRes.validTo}).`,
        remediationHint: 'Verify automated ACME / Let\'s Encrypt renewal in Caddy or Certbot.',
      });
    }
  } else {
    sslStatus = 'error';
    errors.push({
      checkStage: 'ssl_handshake',
      severity: 'error',
      errorCode: tlsRes.errorCode || 'SSL_HANDSHAKE_FAILED',
      message: tlsRes.errorMessage || `TLS/SSL verification failed on ${domain}:443.`,
      remediationHint:
        'Ensure DNS resolves cleanly to edge proxy and port 443 serves an SNI certificate covering this hostname.',
    });
  }

  // 5. Multi-Resolver Global Propagation Check (Cloudflare, Google, Quad9)
  const resolvers = [
    { name: 'Cloudflare (Global Anycast)', ip: '1.1.1.1', url: 'https://cloudflare-dns.com/dns-query' },
    { name: 'Google Public DNS', ip: '8.8.8.8', url: 'https://dns.google/resolve' },
    { name: 'Quad9 Security DNS', ip: '9.9.9.9', url: 'https://dns.quad9.net:5053/dns-query' },
  ];

  const propagation = await Promise.all(
    resolvers.map((r) => queryDohResolver(domain, expectedTarget, expectedIp, r))
  );

  const nonPropagated = propagation.filter((p) => p.status !== 'propagated');
  if (nonPropagated.length > 0) {
    errors.push({
      checkStage: 'propagation',
      severity: nonPropagated.length === propagation.length ? 'error' : 'warning',
      errorCode: 'PROPAGATION_INCOMPLETE',
      message: `${nonPropagated.length}/${propagation.length} public DNS resolvers (${nonPropagated
        .map((n) => n.resolverIp)
        .join(', ')}) have not propagated ${expectedTarget}.`,
      remediationHint:
        'Global DNS propagation can take 5–30 minutes depending on upstream TTL. Re-run check once DNS propagates.',
    });
  }

  const routingMatched =
    domainRecord.verificationMethod === 'cname_txt' ? cnameMatched : aMatched || cnameMatched;

  let dnsStatus: TenantDomain['dnsStatus'] = 'pending';
  if (txtMatched && routingMatched) {
    dnsStatus = 'verified';
  } else if (cnameRecords.length > 0 || aRecords.length > 0 || txtRecords.length > 0) {
    dnsStatus = 'misconfigured';
  } else {
    dnsStatus = 'failed';
  }

  return {
    dnsStatus,
    sslStatus,
    sslIssuer: tlsRes.issuer,
    sslExpiresAt: tlsRes.validTo,
    snapshot: {
      aRecords,
      aaaaRecords,
      cnameRecords,
      txtRecords,
      cnameMatched,
      txtMatched,
      aMatched,
      tlsProtocol: tlsRes.protocol,
      tlsAuthorized: tlsRes.authorized,
      tlsIssuer: tlsRes.issuer,
      tlsSubjectCN: tlsRes.subjectCN,
      tlsValidTo: tlsRes.validTo,
      tlsDaysRemaining: tlsRes.daysRemaining,
      propagation,
    },
    errors,
  };
}

export function generateNginxVirtualHostConfig(
  domainRecord: TenantDomain,
  upstreamHost = '127.0.0.1:3000'
): string {
  const domain = normalizeCustomDomain(domainRecord.domain);
  return `# Nginx Multi-Tenant Virtual Host for ${domain} (Merchant ID #${domainRecord.merchantId})
# Requires Certbot / ACME certificate provisioning for SSL termination

server {
    listen 80;
    listen [::]:80;
    server_name ${domain};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${domain};

    ssl_certificate     /etc/letsencrypt/live/${domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${domain}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;

    location / {
        proxy_pass http://${upstreamHost};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Tenant-Merchant-Id "${domainRecord.merchantId}";
    }
}
`;
}

export function generateCaddyfileConfig(
  domainRecord: TenantDomain,
  upstreamHost = '127.0.0.1:3000'
): string {
  const domain = normalizeCustomDomain(domainRecord.domain);
  return `# Caddy v2 On-Demand TLS Configuration for ${domain} (Merchant ID #${domainRecord.merchantId})
# Automatically issues & renews Let's Encrypt TLS certificates with SNI validation

{
    on_demand_tls {
        ask https://${getExpectedCnameTarget()}/api/domains/resolve
    }
}

${domain} {
    tls {
        on_demand
    }

    encode zstd gzip
    reverse_proxy ${upstreamHost} {
        header_up Host {host}
        header_up X-Forwarded-Host {host}
        header_up X-Forwarded-Proto {scheme}
        header_up X-Tenant-Merchant-Id ${domainRecord.merchantId}
    }
}
`;
}
