import type { Ruby } from './api';

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Crée un élément. Le texte passe toujours par des nœuds texte, jamais par du HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value as EventListener);
    else if (name === 'value' || name === 'checked' || name === 'disabled' || name === 'selected')
      (element as unknown as Props)[name] = value;
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  element.append(...children.filter((c): c is Node | string => Boolean(c)));
  return element;
}

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  home: 'M4 5h16v11H4zM8 20h8M7 12h6M15 12h2',
  files: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h4',
  phrases: 'M7 3h10v18l-5-4-5 4z',
  settings:
    'M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  swap: 'M8 4v15M4.5 15.5 8 19l3.5-3.5M16 20V5M12.5 8.5 16 5l3.5 3.5',
  close: 'M6 6l12 12M18 6 6 18',
};
export type Icon = keyof typeof ICONS;

export function icon(name: Icon): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** Texte chinois avec sa prononciation au-dessus de chaque caractère. */
export function ruby(parts: Ruby[]): HTMLElement {
  return h(
    'span',
    { lang: 'zh' },
    ...parts.map(([text, reading]) => (reading ? h('ruby', {}, text, h('rt', {}, reading)) : text)),
  );
}
