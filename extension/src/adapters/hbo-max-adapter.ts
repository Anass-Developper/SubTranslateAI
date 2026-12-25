import type { PlatformId } from '../types';
import { BaseDomSubtitleAdapter } from './base-dom-adapter';
import {
  HBO_MAX_NATIVE_SUBTITLE_SELECTORS,
  HBO_MAX_ROW_SELECTOR,
  HBO_MAX_SUBTITLE_SELECTORS,
} from './selectors';

export class HboMaxAdapter extends BaseDomSubtitleAdapter {
  readonly platform: PlatformId = 'hboMax';
  readonly name = 'HboMaxAdapter';
  readonly selectors = HBO_MAX_SUBTITLE_SELECTORS;
  readonly nativeSubtitleSelectors = HBO_MAX_NATIVE_SUBTITLE_SELECTORS;

  /** Deux lignes voisines ne sont séparées par aucune espace dans la page. */
  protected override readText(element: HTMLElement): string {
    const texts: string[] = [];
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) texts.push(walker.currentNode.nodeValue ?? '');
    const separate = element.matches(HBO_MAX_ROW_SELECTOR) ? '' : ' ';
    return texts.join(separate);
  }

  /** Une ligne courte peut répéter un bout de l'autre : « No. » puis « No, wait! ». */
  protected override combine(texts: string[], selector: string): string {
    return selector === HBO_MAX_ROW_SELECTOR ? texts.join(' ') : super.combine(texts, selector);
  }
}
