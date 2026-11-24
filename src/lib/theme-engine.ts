export interface ParsedThemeTokens {
  name: string;
  day: Record<string, string>;
  night: Record<string, string>;
}

export const THEME_PRESETS: Record<string, { label: string; xml: string; css: string }> = {
  archival: {
    label: 'Archival Editorial',
    xml: `<lensastudio-theme name="Archival Editorial" version="1.0">
  <tokens mode="day">
    <canvas>#fafaf9</canvas>
    <surface>#ffffff</surface>
    <foreground>#111111</foreground>
    <muted>#57534e</muted>
    <accent>#b45309</accent>
    <radius>12px</radius>
  </tokens>
  <tokens mode="night">
    <canvas>#09090b</canvas>
    <surface>#121215</surface>
    <foreground>#f4f4f5</foreground>
    <muted>#a1a1aa</muted>
    <accent>#eab308</accent>
    <radius>12px</radius>
  </tokens>
</lensastudio-theme>`,
    css: '/* Archival Editorial */\n.studio-card-frame { border-radius: var(--radius-card); }',
  },
  monochrome: {
    label: 'Silver Gelatin Monochrome',
    xml: `<lensastudio-theme name="Silver Gelatin Monochrome" version="1.0">
  <tokens mode="day">
    <canvas>#ffffff</canvas>
    <surface>#f8f8f8</surface>
    <foreground>#09090b</foreground>
    <muted>#52525b</muted>
    <accent>#18181b</accent>
    <radius>4px</radius>
  </tokens>
  <tokens mode="night">
    <canvas>#050505</canvas>
    <surface>#0e0e10</surface>
    <foreground>#fafafa</foreground>
    <muted>#a1a1aa</muted>
    <accent>#e4e4e7</accent>
    <radius>4px</radius>
  </tokens>
</lensastudio-theme>`,
    css: '/* Silver Gelatin sharp framing */\n.studio-card-frame { border-radius: 4px; }',
  },
  cobalt: {
    label: 'Modern Gallery Cobalt',
    xml: `<lensastudio-theme name="Modern Gallery Cobalt" version="1.0">
  <tokens mode="day">
    <canvas>#f8fafc</canvas>
    <surface>#ffffff</surface>
    <foreground>#0f172a</foreground>
    <muted>#475569</muted>
    <accent>#1d4ed8</accent>
    <radius>14px</radius>
  </tokens>
  <tokens mode="night">
    <canvas>#090d16</canvas>
    <surface>#111827</surface>
    <foreground>#f1f5f9</foreground>
    <muted>#94a3b8</muted>
    <accent>#3b82f6</accent>
    <radius>14px</radius>
  </tokens>
</lensastudio-theme>`,
    css: '/* Modern Gallery Cobalt */\n.studio-card-frame { border-radius: 14px; }',
  },
};

export function parseThemeXml(xmlString: string): ParsedThemeTokens | null {
  if (!xmlString.trim()) return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlString, 'application/xml');
    const parseError = doc.querySelector('parsererror');
    if (parseError) return null;

    const root = doc.querySelector('lensastudio-theme');
    if (!root) return null;

    const result: ParsedThemeTokens = {
      name: root.getAttribute('name') || 'Custom XML Theme',
      day: {},
      night: {},
    };

    const tokenBlocks = Array.from(root.querySelectorAll('tokens'));
    for (const block of tokenBlocks) {
      const mode = block.getAttribute('mode') === 'night' ? 'night' : 'day';
      for (const child of Array.from(block.children)) {
        const key = child.tagName.toLowerCase();
        const val = (child.textContent || '').trim();
        if (val) result[mode][key] = val;
      }
    }
    return result;
  } catch {
    return null;
  }
}

const SAFE_COLOR_TOKEN_RE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)|[a-z]{3,20})$/i;
const SAFE_RADIUS_TOKEN_RE = /^\d{1,3}(\.\d{1,2})?(px|rem|em|%)$/i;

export function sanitizeCustomCss(rawCss: string): string {
  const input = String(rawCss || '').slice(0, 32_000);
  return input
    .replace(/<\/style\s*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?script\b[^>]*>/gi, '')
    .replace(/@import\b[^;\n]*;?/gi, '')
    .replace(/expression\s*\(/gi, '/* blocked */(')
    .replace(/javascript\s*:/gi, 'blocked:')
    .replace(/vbscript\s*:/gi, 'blocked:')
    .replace(/-moz-binding\s*:/gi, '/* blocked */ --blocked-prop:')
    .replace(/behavior\s*:/gi, '/* blocked */ --blocked-prop:');
}

export function applyThemeToDocument(params: {
  themeMode: 'system' | 'day' | 'night';
  themeXml: string;
  customCss: string;
}) {
  const prefersDark =
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark =
    params.themeMode === 'night' || (params.themeMode === 'system' && prefersDark);

  const root = document.documentElement;
  if (isDark) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }

  const parsed = parseThemeXml(params.themeXml);
  const activeTokens = parsed ? (isDark ? parsed.night : parsed.day) : null;

  if (activeTokens) {
    if (activeTokens.canvas && SAFE_COLOR_TOKEN_RE.test(activeTokens.canvas)) {
      root.style.setProperty('--bg-canvas', activeTokens.canvas);
    }
    if (activeTokens.surface && SAFE_COLOR_TOKEN_RE.test(activeTokens.surface)) {
      root.style.setProperty('--bg-surface', activeTokens.surface);
    }
    if (activeTokens.foreground && SAFE_COLOR_TOKEN_RE.test(activeTokens.foreground)) {
      root.style.setProperty('--text-primary', activeTokens.foreground);
    }
    if (activeTokens.muted && SAFE_COLOR_TOKEN_RE.test(activeTokens.muted)) {
      root.style.setProperty('--text-muted', activeTokens.muted);
    }
    if (activeTokens.accent && SAFE_COLOR_TOKEN_RE.test(activeTokens.accent)) {
      root.style.setProperty('--accent-primary', activeTokens.accent);
    }
    if (activeTokens.radius && SAFE_RADIUS_TOKEN_RE.test(activeTokens.radius)) {
      root.style.setProperty('--radius-card', activeTokens.radius);
    }
  }

  let styleTag = document.getElementById('lensastudio-custom-css') as HTMLStyleElement | null;
  if (!styleTag) {
    styleTag = document.createElement('style');
    styleTag.id = 'lensastudio-custom-css';
    document.head.appendChild(styleTag);
  }
  styleTag.textContent = sanitizeCustomCss(params.customCss);
}
