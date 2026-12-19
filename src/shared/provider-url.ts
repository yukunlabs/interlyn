/** Only loopback model servers can receive translation traffic over plain HTTP. */
export function isLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host === 'localhost.' ||
    host === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

export function providerUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Invalid base URL.';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol !== 'http:') return 'Invalid base URL.';
  return isLoopbackHost(url.hostname) ? null : 'Use HTTPS for a remote model service.';
}

/** Keep the server and API path. Other URL components can contain credentials. */
export function withoutCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, url.split(/[?#]/, 1)[0]?.endsWith('/') ? '/' : '');
  } catch {
    return '';
  }
}
