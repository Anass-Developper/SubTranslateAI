import { normalizeDetectedText } from '../src/core/text';

describe("texte de sous-titres dans l'extension", () => {
  it('normalise espaces, retours et balises techniques', () => {
    expect(normalizeDetectedText(' <i>Hello</i>\u00a0  there\r\n friend ')).toBe(
      'Hello there friend',
    );
  });
});
