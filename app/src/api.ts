import { invoke } from '@tauri-apps/api/core';

export type Ruby = [text: string, reading: string];
export interface Language {
  code: string;
  english: string;
  native: string;
}
export type EngineState =
  | { state: 'stopped' | 'starting' }
  | { state: 'ready'; model: string }
  | { state: 'failed'; reason: string };
export interface Model {
  id: 'hy-mt3-1.8b' | 'hy-mt3-7b' | 'qwen3-asr-0.6b' | 'qwen3-asr-1.7b';
  kind: 'translate' | 'listen';
  name: string;
  license: string;
  vramMb: number;
  bytes: number;
  installed: boolean;
  selected: boolean;
  install: { done: number; total: number; error: string | null } | null;
}
export interface Status {
  version: string;
  translator: EngineState;
  listener: EngineState;
  gpu: [name: string, totalMb: number] | null;
  models: Model[];
  modelsDir: string;
  freeBytes: number | null;
  extensionSeen: number | null;
  serverError: string | null;
  translated: number;
  reused: number;
  remembered: number;
}
export interface Prefs {
  translateModel: string;
  listenModel: string;
  targets: string[];
  modelsDir: string | null;
  idleMinutes: number;
  locale: string | null;
  theme: string | null;
  startupAsked: boolean;
}
export interface Line {
  source: string | null;
  lines: Record<string, string>;
  readings?: Record<string, Ruby[]>;
}
export interface FileOutput {
  path: string;
  cues: number;
  missed: number;
}
export interface Phrase {
  id: number;
  savedAt: number;
  sourceLang: string;
  source: string;
  targetLang: string;
  target: string;
  title: string;
  timeMs: number;
  reading: Ruby[];
  linked: boolean;
}

export const api = {
  status: () => invoke<Status>('status'),
  prefs: () => invoke<Prefs>('prefs'),
  setPrefs: (prefs: Prefs) => invoke<void>('set_prefs', { prefs }),
  languages: () => invoke<Language[]>('languages'),
  translate: (text: string, targets: string[]) => invoke<Line>('translate_text', { text, targets }),
  install: (id: string) => invoke<void>('install_model', { id }),
  pause: (id: string) => invoke<void>('pause_install', { id }),
  remove: (id: string) => invoke<void>('remove_model', { id }),
  processFile: (id: number, path: string, targets: string[], keepSource: boolean) =>
    invoke<FileOutput>('process_file', { id, path, targets, keepSource }),
  phrases: () => invoke<Phrase[]>('list_phrases'),
  openPhrase: (id: number) => invoke<void>('open_phrase', { id }),
  deletePhrase: (id: number) => invoke<void>('delete_phrase', { id }),
  exportPhrases: (path: string) => invoke<number>('export_phrases', { path }),
  forget: () => invoke<number>('forget_lines'),
  reveal: (path: string) => invoke<void>('reveal', { path }),
  openModelsDir: () => invoke<void>('open_models_dir'),
  extensionDir: (open: boolean) => invoke<string>('extension_dir', { open }),
  autostart: () => invoke<boolean>('autostart'),
  setAutostart: (enabled: boolean) => invoke<void>('set_autostart', { enabled }),
};
