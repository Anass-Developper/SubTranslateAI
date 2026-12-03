# Traduire un fichier SRT en local (bêta)

La commande produit un nouveau fichier de sous-titres français ou chinois simplifié. Elle ne modifie pas les numéros, les timecodes, les éventuelles coordonnées SRT ni le fichier d’origine. La traduction réutilise le moteur local de SubTranslateAI, sans clé API ni service distant.

## Démarrage

1. Lance SubTranslateAI et attends que le moteur local Ollama / Hy-MT2 soit prêt. Il n’est pas nécessaire d’installer l’extension pour traduire un SRT.
2. Depuis le dépôt source, avec Node.js et npm, installe les dépendances et compile la commande une fois.

```sh
npm ci
npm run build:server
```

3. Lance la traduction en précisant le fichier de sortie.

```sh
npm run translate:srt -- "ma vidéo.srt" --from en --to fr --output "ma vidéo.fr.srt"
npm run translate:srt -- "ma vidéo.srt" --to zh --output "ma vidéo.zh.srt"
```

- `--from en|fr|zh` est facultatif. Si tu connais la langue de tout le fichier, précise-la pour aider le moteur. Sans indication, le moteur détecte la langue du texte.
- `--to fr|zh` choisit la langue du nouveau fichier. Pour obtenir les deux, lance la commande deux fois : les traductions déjà en cache peuvent accélérer la deuxième exécution.
- `--port` change le port local si tu l’as modifié dans une installation depuis les sources. La commande contacte uniquement `127.0.0.1` et exige le profil Ollama / Hy-MT2 officiel. Les profils expérimentaux hybrides ou distants sont refusés.
- Pour lire le résultat dans ton lecteur vidéo, charge le nouveau fichier SRT comme piste de sous-titres.

## À savoir

- L’entrée doit être un SRT UTF-8 de 2 Mio maximum, avec au plus 10 000 sous-titres et 2 000 caractères par sous-titre.
- Le texte est traduit, pas l’audio. Le découpage ou le style des lignes peut changer, mais leur plage d’affichage reste la même.
- Un résultat incomplet ne crée pas de fichier. Aucun fichier existant n’est remplacé. Pour garantir cela même si un autre programme écrit en même temps, utilise un disque local prenant en charge les liens physiques, comme NTFS.
- La traduction d’un film peut prendre du temps, surtout sans GPU. Le terminal indique l’avancement. Les traductions peuvent rester dans le cache local de l’application ; utilise l’option de nettoyage du cache si nécessaire.
- La commande est fournie dans ce dépôt. Elle n’est pas installée dans le PATH par l’installateur Windows.
