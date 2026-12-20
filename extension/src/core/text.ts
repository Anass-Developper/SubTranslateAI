const SPACE_PATTERN = /[\t\u00a0\u2000-\u200b\u202f\u205f\u3000 ]+/gu;
const TECHNICAL_TAG_PATTERN = /<\/?(?:i|b|u|font|c(?:\.[^>]*)?|v(?:\s+[^>]*)?|ruby|rt)>/giu;

export function normalizeDetectedText(value: string): string {
  return value
    .replace(TECHNICAL_TAG_PATTERN, '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.replace(SPACE_PATTERN, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .trim();
}
