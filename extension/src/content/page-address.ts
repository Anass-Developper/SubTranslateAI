import { detectPlatform } from '../platforms';

/** Paramètres sans lesquels l'adresse ne mène plus à la vidéo. Les autres ne sont jamais gardés. */
const NEEDED = { youtube: ['v'], bilibili: ['p'] } as const;

export function pageAddress(location: Pick<Location, 'href' | 'hostname' | 'pathname'>): string {
  const url = new URL(location.href);
  const platform = detectPlatform(location);
  const needed = platform === 'youtube' || platform === 'bilibili' ? NEEDED[platform] : [];
  const kept = new URLSearchParams();
  for (const name of needed) {
    const value = url.searchParams.get(name);
    if (value) kept.set(name, value);
  }
  const query = kept.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
}
