export const LOCAL_ENGINES = {
  standard: {
    modelId: 'hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M',
    name: 'Hy-MT2-7B',
    modelType: 'hy-mt',
    downloadGb: 4.6,
    freeDiskGb: 8,
    database: 'subtitles.db',
  },
  light: {
    modelId: 'hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M',
    name: 'Hy-MT3-1.8B',
    modelType: 'hy-mt3',
    downloadGb: 1.35,
    freeDiskGb: 4,
    database: 'subtitles-mt3-light.db',
  },
} as const;

export type LocalEngineId = keyof typeof LOCAL_ENGINES;

export function isLocalEngineId(value: unknown): value is LocalEngineId {
  return value === 'standard' || value === 'light';
}

export function activeLocalEngineId(
  saved: LocalEngineId,
  isPackaged: boolean,
  args: readonly string[],
): LocalEngineId {
  return !isPackaged && args.includes('--local-engine-preview') ? saved : 'standard';
}
