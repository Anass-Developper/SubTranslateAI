import { DEFAULT_SETTINGS, mergeSettings, needsRetranslation } from '../src/config';
import type { ExtensionSettings } from '../src/types';

describe('réglages', () => {
  it('complète ce qui manque', () => {
    expect(mergeSettings()).toEqual(DEFAULT_SETTINGS);
    expect(mergeSettings({ platforms: { netflix: false } } as never).platforms).toEqual({
      ...DEFAULT_SETTINGS.platforms,
      netflix: false,
    });
  });

  it('corrige les valeurs abîmées', () => {
    const broken = {
      targets: ['es', 'es', 'de', 'it'],
      fontSize: 900,
      verticalPosition: Number.NaN,
      locale: 'xx',
      pinyin: 'oui',
    } as unknown as Partial<ExtensionSettings>;
    expect(mergeSettings(broken)).toMatchObject({
      targets: ['es', 'de'],
      fontSize: 56,
      verticalPosition: 10,
      locale: 'auto',
      pinyin: false,
    });
    expect(mergeSettings({ targets: [] }).targets).toEqual(['fr', 'zh']);
  });

  it('ne retraduit que si les langues ou la prononciation changent', () => {
    expect(needsRetranslation(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, fontSize: 20 })).toBe(false);
    expect(needsRetranslation(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, pinyin: true })).toBe(true);
    expect(
      needsRetranslation(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, targets: ['zh', 'fr'] }),
    ).toBe(true);
  });
});
