import type { PlatformId } from '../types';
import { BaseDomSubtitleAdapter } from './base-dom-adapter';
import {
  PARAMOUNT_PLUS_NATIVE_SUBTITLE_SELECTORS,
  PARAMOUNT_PLUS_SUBTITLE_SELECTORS,
} from './selectors';

export class ParamountPlusAdapter extends BaseDomSubtitleAdapter {
  readonly platform: PlatformId = 'paramountPlus';
  readonly name = 'ParamountPlusAdapter';
  readonly selectors = PARAMOUNT_PLUS_SUBTITLE_SELECTORS;
  readonly nativeSubtitleSelectors = PARAMOUNT_PLUS_NATIVE_SUBTITLE_SELECTORS;
}
