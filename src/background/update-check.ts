/** Checks the latest GitHub release when the user enables update notifications. */

import { isNewer } from '../core/version';

const RELEASES_PAGE = 'https://github.com/yukunlabs/interlyn/releases/';
const TIMEOUT_MS = 15_000;
const RELEASES_API = 'https://api.github.com/repos/yukunlabs/interlyn/releases/latest';
export const UPDATE_KEY = 'update';

export interface UpdateInfo {
  latest: string;
  url: string;
  checkedAt: number;
}

/** The newer release, or null (up to date, or nothing released yet). Throws if it cannot tell. */
export async function checkForUpdate(
  current: string,
  doFetch: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  now = Date.now(),
): Promise<UpdateInfo | null> {
  const response = await doFetch(RELEASES_API, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const { tag_name: tag, html_url: url } = (await response.json()) as Record<string, unknown>;
  if (typeof tag !== 'string' || typeof url !== 'string' || !url.startsWith(RELEASES_PAGE))
    throw new Error('unexpected release');
  return isNewer(tag, current) ? { latest: tag.replace(/^v/, ''), url, checkedAt: now } : null;
}
