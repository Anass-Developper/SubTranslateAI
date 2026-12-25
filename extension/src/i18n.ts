import type { ServerErrorKind } from './client/server-client';
import type { ExtensionSettings, PlatformId } from './types';

const fr = {
  on: 'Sous-titres activés',
  off: 'Sous-titres coupés',
  ready: 'Prêt',
  starting: 'Le moteur démarre',
  closed: 'L’application est fermée',
  closedText: 'Ouvre SubTranslateAI sur ton PC, puis reviens ici.',
  noModel: 'Il manque le traducteur',
  noModelText: 'Télécharge-le depuis l’accueil de SubTranslateAI.',
  first: 'Première langue',
  second: 'Deuxième langue',
  none: 'Aucune',
  swap: 'Inverser les deux langues',
  pinyin: 'Prononciation du chinois',
  pinyinText: 'Le pinyin s’affiche au-dessus des caractères.',
  listen: 'Écouter cette vidéo',
  listenText: 'Pour une vidéo sans sous-titres. Le texte arrive juste après la voix.',
  found: 'Sous-titres trouvés',
  foundText: '{translated} répliques traduites sur {total}',
  captionsOff: 'Aucun sous-titre affiché',
  captionsOffText:
    'Active les sous-titres dans le lecteur de la vidéo (bouton CC sur YouTube) : ils seront traduits à l’avance.',
  captionsHint: 'Active les sous-titres du lecteur : SubTranslateAI les traduira',
  update: 'L’extension a une mise à jour. Recharge-la, puis recharge la page de la vidéo (F5).',
  updateButton: 'Recharger l’extension',
  mismatch:
    'L’extension et l’application n’ont pas la même version. Installe la dernière version de SubTranslateAI sur ton PC.',
  listenStop: 'Arrêter l’écoute',
  listenNoModel: 'Il faut le modèle d’écoute : télécharge-le dans les réglages de SubTranslateAI.',
  site: 'Toujours activer sur ce site',
  siteText: 'Pour lire les sous-titres de ce site. Chrome te demandera l’autorisation.',
  options: 'Réglages',
  look: 'Affichage',
  size: 'Taille',
  position: 'Hauteur',
  background: 'Fond',
  hideNative: 'Masquer les sous-titres d’origine',
  learning: 'Apprendre',
  shortcuts: 'Raccourcis pendant la vidéo',
  replayKey: 'Réécouter la réplique, deux fois pour la précédente',
  nextKey: 'Réplique suivante',
  saveKey: 'Garder la réplique dans Phrases',
  pinyinKey: 'Afficher ou masquer le pinyin',
  toggleKey: 'Activer ou couper les sous-titres',
  sites: 'Sites',
  generic: 'Autres sites activés',
  advanced: 'Avancé',
  preload: 'Traduire à l’avance',
  preloadText: 'Les répliques suivantes sont prêtes avant d’être dites.',
  warmup: 'Attendre la première traduction',
  warmupText: 'Met la vidéo en pause le temps que la première réplique arrive.',
  debug: 'Afficher le diagnostic',
  language: 'Langue de l’extension',
  auto: 'Comme le navigateur',
  sampleSource: 'We’ve been waiting for you.',
  listening: 'J’écoute la vidéo',
  listenEnded: 'Écoute arrêtée',
  saved: 'Réplique gardée',
  emptyTrack:
    'YouTube n’envoie pas les sous-titres de cette vidéo. Clique sur l’icône SubTranslateAI, puis « Écouter cette vidéo ».',
  copy: 'Copier',
  copied: 'Copié',
  diagnostics: 'Diagnostic',
  offline: 'Ouvre SubTranslateAI sur ton PC pour voir la traduction',
  setup: 'Télécharge le traducteur dans SubTranslateAI',
  reload: 'Recharge la page (F5) pour retrouver la traduction',
  timeout: 'La traduction met trop de temps',
  server: 'Cette réplique n’a pas pu être traduite',
};
export type Key = keyof typeof fr;

const en: Record<Key, string> = {
  on: 'Subtitles on',
  off: 'Subtitles off',
  ready: 'Ready',
  starting: 'The engine is starting',
  closed: 'The app is closed',
  closedText: 'Open SubTranslateAI on your PC, then come back here.',
  noModel: 'The translator is missing',
  noModelText: 'Download it from the SubTranslateAI home page.',
  first: 'First language',
  second: 'Second language',
  none: 'None',
  swap: 'Swap the two languages',
  pinyin: 'Chinese pronunciation',
  pinyinText: 'Pinyin is shown above the characters.',
  listen: 'Listen to this video',
  listenText: 'For a video without subtitles. The text comes just after the voice.',
  found: 'Subtitles found',
  foundText: '{translated} of {total} lines translated',
  captionsOff: 'No subtitles on screen',
  captionsOffText:
    'Turn on subtitles in the video player (the CC button on YouTube): they will be translated ahead.',
  captionsHint: 'Turn on the player’s subtitles and SubTranslateAI will translate them',
  update: 'The extension has an update. Reload it, then reload the video page (F5).',
  updateButton: 'Reload the extension',
  mismatch:
    'The extension and the app have different versions. Install the latest SubTranslateAI on your PC.',
  listenStop: 'Stop listening',
  listenNoModel: 'This needs the listening model: download it in the SubTranslateAI settings.',
  site: 'Always turn on for this site',
  siteText: 'To read this site’s subtitles. Chrome will ask for your permission.',
  options: 'Settings',
  look: 'Display',
  size: 'Size',
  position: 'Height',
  background: 'Background',
  hideNative: 'Hide the original subtitles',
  learning: 'Learning',
  shortcuts: 'Shortcuts during the video',
  replayKey: 'Replay the line, twice for the previous one',
  nextKey: 'Next line',
  saveKey: 'Keep the line in Phrases',
  pinyinKey: 'Show or hide pinyin',
  toggleKey: 'Turn subtitles on or off',
  sites: 'Sites',
  generic: 'Other sites you turned on',
  advanced: 'Advanced',
  preload: 'Translate ahead',
  preloadText: 'Upcoming lines are ready before they are spoken.',
  warmup: 'Wait for the first translation',
  warmupText: 'Pauses the video until the first line arrives.',
  debug: 'Show diagnostics',
  language: 'Extension language',
  auto: 'Same as the browser',
  sampleSource: 'On t’attendait.',
  listening: 'Listening to the video',
  listenEnded: 'Stopped listening',
  saved: 'Line saved',
  emptyTrack:
    'YouTube is not sending this video’s subtitles. Click the SubTranslateAI icon, then “Listen to this video”.',
  copy: 'Copy',
  copied: 'Copied',
  diagnostics: 'Diagnostics',
  offline: 'Open SubTranslateAI on your PC to see the translation',
  setup: 'Download the translator in SubTranslateAI',
  reload: 'Reload the page (F5) to get the translation back',
  timeout: 'The translation is taking too long',
  server: 'This line could not be translated',
};

export type UiLanguage = 'fr' | 'en';
export type Translate = (key: Key) => string;

export function uiLanguage(settings: Pick<ExtensionSettings, 'locale'>): UiLanguage {
  if (settings.locale !== 'auto') return settings.locale;
  const browser =
    (typeof chrome !== 'undefined' ? chrome.i18n?.getUILanguage?.() : undefined) ??
    navigator.language;
  return browser.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export function translator(language: UiLanguage): Translate {
  const dictionary = language === 'fr' ? fr : en;
  return (key) => dictionary[key];
}

export function errorKey(kind: ServerErrorKind): Key {
  return kind === 'aborted' ? 'server' : kind;
}

export const PLATFORM_NAMES: Record<Exclude<PlatformId, 'generic'>, string> = {
  youtube: 'YouTube',
  netflix: 'Netflix',
  primeVideo: 'Prime Video',
  canalPlus: 'Canal+',
  appleTv: 'Apple TV+',
  paramountPlus: 'Paramount+',
  hboMax: 'HBO Max',
  bilibili: 'Bilibili',
};
