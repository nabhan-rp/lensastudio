/**
 * Safely parse Fetch Response JSON without crashing with
 * "Failed to execute 'json' on 'Response': Unexpected end of JSON input"
 * when an upstream proxy or edge asset handler returns an empty or HTML body.
 */
export async function safeParseJsonResponse<T = any>(
  res: Response
): Promise<{ data: T | null; rawText: string; errorMessage: string | null }> {
  const rawText = await res.text().catch(() => '');
  const trimmed = rawText.trim();

  if (!trimmed) {
    return {
      data: null,
      rawText,
      errorMessage: res.ok
        ? 'Server returned an empty response.'
        : `HTTP ${res.status}${res.statusText ? ` (${res.statusText})` : ''} — empty response body`,
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T & { error?: string };
    const errorMessage =
      !res.ok
        ? parsed?.error || `HTTP ${res.status}${res.statusText ? ` (${res.statusText})` : ''}`
        : null;
    return { data: parsed, rawText, errorMessage };
  } catch {
    const snippet = trimmed.slice(0, 140).replace(/\s+/g, ' ');
    return {
      data: null,
      rawText,
      errorMessage: `Unexpected server response (HTTP ${res.status}): ${snippet}`,
    };
  }
}
