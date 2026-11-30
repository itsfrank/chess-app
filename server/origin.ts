const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Parses a comma-separated `ALLOWED_ORIGINS` list into normalized exact origins. */
export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const origins = new Set<string>();
  if (!raw) return origins;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        origins.add(url.origin);
      }
    } catch {
      // Ignore malformed entries rather than failing open.
    }
  }
  return origins;
}

/**
 * Browsers attach Origin to every cross-site and POST request, so rejecting
 * unknown origins keeps other websites from driving the API.
 * Requests without Origin (curl, same-origin GET) are allowed.
 */
export function isAllowedOrigin(
  origin: string | undefined,
  allowedOrigins?: ReadonlySet<string>,
  allowLoopback = true,
): boolean {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    if (allowedOrigins?.has(url.origin)) return true;
    return allowLoopback && url.protocol === 'http:' && loopbackHosts.has(url.hostname);
  } catch {
    return false;
  }
}
