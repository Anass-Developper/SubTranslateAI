import { errorKey, translator, uiLanguage } from '../src/i18n';

describe("langue de l'interface", () => {
  it('suit le navigateur sauf choix contraire', () => {
    vi.stubGlobal('chrome', { i18n: { getUILanguage: () => 'fr-CA' } });
    expect(uiLanguage({ locale: 'auto' })).toBe('fr');
    expect(uiLanguage({ locale: 'en' })).toBe('en');
    vi.stubGlobal('chrome', { i18n: { getUILanguage: () => 'de' } });
    expect(uiLanguage({ locale: 'auto' })).toBe('en');
  });

  it('a un message pour chaque panne', () => {
    for (const language of ['fr', 'en'] as const) {
      for (const kind of ['aborted', 'timeout', 'offline', 'reload', 'setup', 'server'] as const) {
        expect(translator(language)(errorKey(kind))).toBeTruthy();
      }
    }
  });
});
