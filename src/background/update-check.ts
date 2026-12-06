/** Checks the latest GitHub release when the user enables update notifications. */

import { isNewer } from '../core/version';

const RELEASES_API = 'https://api.github.com/repos/yukunlabs/interlyn/releases/latest';
export const UPDATE_KEY = 'update';

export interface UpdateInfo {
  latest: string;
  url: string;
  checkedAt: number;
}

/** The newer release, or null (up to date, no release yet, or the check failed). */
export async function checkForUpdate(
  current: string,
  doFetch: typeof fetch = (...args) => fetch(...args),
  now = Date.now(),
): Promise<UpdateInfo | null> {
  try {
    const response = await doFetch(RELEASES_API, {
      headers: { accept: 'application/vnd.github+json' },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
    if (typeof body.tag_name !== 'string' || typeof body.html_url !== 'string') return null;
    if (!body.html_url.startsWith('https://github.com/')) return null;
    return isNewer(body.tag_name, current)
      ? { latest: body.tag_name.replace(/^v/, ''), url: body.html_url, checkedAt: now }
      : null;
  } catch {
    return null;
  }
}
