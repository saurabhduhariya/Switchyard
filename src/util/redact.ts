export interface RedactOptions {
  redactEmail?: boolean;
}

/** Characters that end a token value inside headers, flags, JSON or prose. */
const VALUE = `[^\\s"',;}\\]]+`;

/**
 * Redacts sensitive tokens (OAuth tokens, refresh tokens, CSRF tokens, UUIDs, long base64 blocks)
 * and optionally emails from text strings.
 */
export function redact(input: string, options: RedactOptions = {}): string {
  if (!input || typeof input !== 'string') {
    return input;
  }

  let result = input;
  result = result.replace(/ya29\.[A-Za-z0-9._-]+/g, 'ya29.***');
  result = result.replace(/1(\/\/|%2F%2F)[A-Za-z0-9._-]+/g, '1//***');
  result = result.replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer ***');

  // agy hub CSRF token: `x-codeium-csrf-token: <v>`, `--csrf_token <v>` / `--csrf_token=<v>`,
  // and `"csrfToken":"<v>"` in hub_<port>.json. It authorises calls to the local hub.
  result = result.replace(new RegExp(`(x-codeium-csrf-token\\s*:\\s*)${VALUE}`, 'gi'), '$1***');
  result = result.replace(new RegExp(`(--csrf[_-]?token(?:=|\\s+))${VALUE}`, 'gi'), '$1***');
  result = result.replace(new RegExp(`(["']?csrf[_-]?token["']?\\s*[:=]\\s*["']?)${VALUE}`, 'gi'), '$1***');

  // UUIDs (CSRF tokens are UUID-shaped). The first 4 characters stay so log lines can still be told apart.
  result = result.replace(
    /\b([0-9a-f]{4})[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    '[uuid:$1]'
  );

  result = result.replace(/[A-Za-z0-9+/=]{32,}/g, (match) => `[REDACTED_B64_${match.length}]`);

  if (options.redactEmail) {
    result = result.replace(/([a-zA-Z0-9._%+-])[a-zA-Z0-9._%+-]*(@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, '$1***$2');
  }

  return result;
}
