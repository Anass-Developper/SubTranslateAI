# SubTranslateAI sur Mac

Statut : pas encore prêt. Il manque un passage réussi du contrôle « macOS » sur GitHub, avec une
vraie traduction.

## Ce qu'il faut

- macOS 13.3 ou plus récent. Une puce Apple (M1 ou plus) est conseillée : la traduction passe par la
  carte graphique. Sur un Mac Intel, le moteur est compilé pendant l'installation (`brew install
cmake`) et n'utilise que le processeur. Ce cas n'a pas été essayé.
- Environ 6 Go libres pour compiler, dont 1,4 Go pour le modèle de traduction.
- Google Chrome. Safari n'est pas pris en charge.

## Installer

Outils, si le Mac ne les a pas :

```bash
xcode-select --install
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
brew install node
```

Puis :

```bash
git clone --branch refonte/v2-rust https://github.com/Anass-Developper/SubTranslateAI.git ~/SubTranslateAI
cd ~/SubTranslateAI
npm ci
npm run engine
npm run build --workspace @subtranslate/extension
npm run tauri --workspace @subtranslate/app -- build --bundles app
cp -R target/release/bundle/macos/SubTranslateAI.app /Applications/
open /Applications/SubTranslateAI.app
```

Dans l'application, télécharge le modèle de traduction proposé (Hy-MT3 1.8B).

## Charger l'extension dans Chrome

1. Ouvre `chrome://extensions` et active **Mode développeur**.
2. Clique sur **Charger l'extension non empaquetée**.
3. Appuie sur `Cmd+Maj+G`, colle `~/SubTranslateAI/extension/dist`, puis valide.

## Sur HBO Max

1. Laisse SubTranslateAI ouvert et recharge la page HBO Max.
2. Lance la vidéo et **active des sous-titres dans le lecteur** : c'est ce texte qui est traduit.
   L'anglais donne les meilleurs résultats.
3. Choisis une ou deux langues dans la fenêtre de l'extension.

Regarde d'abord la liste du lecteur : certaines séries, dont Harry Potter, ont déjà le chinois
officiel, meilleur qu'une traduction automatique. Le logiciel sert alors à afficher deux langues.

## Sur Paramount+

Mêmes étapes. MobLand, vérifié le 25 décembre 2026, n'a que l'anglais et le français : choisis
**British English** dans le menu des sous-titres du lecteur (icône en haut à droite), puis le
chinois dans la fenêtre de l'extension.

## En cas de problème

- **Rien ne s'affiche** : vérifie que `http://127.0.0.1:47841/health` répond, que les sous-titres du
  lecteur sont activés, puis recharge la page.
- **« SubTranslateAI est endommagé »** : l'application n'est pas signée par Apple. Si elle a été
  téléchargée au lieu d'être compilée, lance
  `xattr -dr com.apple.quarantine /Applications/SubTranslateAI.app`.
- **Traduction lente** : ferme les applications lourdes et garde le modèle 1.8B. Le 7B demande un Mac
  de 16 Go.
- **Fichiers MKV ou WebM** : macOS ne sait pas en lire l'audio. MP4, MOV, M4A, MP3, WAV et FLAC marchent.
