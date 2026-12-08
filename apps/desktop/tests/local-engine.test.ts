import { describe, expect, it } from 'vitest';

import { LOCAL_ENGINES, activeLocalEngineId, isLocalEngineId } from '../src/local-engine.js';

describe('source-only local engine preview', () => {
  it('keeps the existing model and its database as the standard profile', () => {
    expect(LOCAL_ENGINES.standard.database).toBe('subtitles.db');
    expect(LOCAL_ENGINES.standard.modelId).toBe('hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M');
    expect(LOCAL_ENGINES.light.database).not.toBe(LOCAL_ENGINES.standard.database);
  });

  it('does not activate persisted light preferences in a packaged or ordinary source launch', () => {
    expect(activeLocalEngineId('light', true, ['--local-engine-preview'])).toBe('standard');
    expect(activeLocalEngineId('light', false, [])).toBe('standard');
    expect(activeLocalEngineId('light', false, ['--local-engine-preview'])).toBe('light');
  });

  it('rejects arbitrary model strings from IPC', () => {
    expect(isLocalEngineId('light')).toBe(true);
    expect(isLocalEngineId('hf.co/other/model')).toBe(false);
    expect(isLocalEngineId(null)).toBe(false);
  });
});
