import { ContentController } from './controller';

declare global {
  interface Window {
    __subtranslateStarted?: boolean;
  }
}

// La fenêtre de l'extension peut injecter ce script dans une page qui l'a déjà.
if (!window.__subtranslateStarted) {
  window.__subtranslateStarted = true;
  ContentController.create().catch((error: unknown) => {
    console.error('[SubTranslateAI] Démarrage impossible', error);
    window.__subtranslateStarted = false;
  });
}
