import { pageAddress } from '../src/content/page-address';

describe('adresse gardée avec une réplique', () => {
  it.each([
    [
      'https://www.youtube.com/watch?v=abc&list=PL1&pp=suivi&t=12s',
      'https://www.youtube.com/watch?v=abc',
    ],
    ['https://www.youtube.com/shorts/xyz?si=suivi', 'https://www.youtube.com/shorts/xyz'],
    ['https://www.bilibili.com/video/BV1?p=3&spm=suivi', 'https://www.bilibili.com/video/BV1?p=3'],
    ['https://www.netflix.com/watch/81?trackId=9', 'https://www.netflix.com/watch/81'],
    ['https://exemple.fr/film?jeton=secret#a', 'https://exemple.fr/film'],
  ])('%s', (href, expected) => {
    expect(pageAddress(new URL(href) as unknown as Location)).toBe(expected);
  });
});
