# Honest launch plan

The goal is to find real subtitle users and contributors, not to manufacture stars. Publish measurable demos, respond quickly to early reports and keep setup friction low.

## Assets to prepare

- a 30–45 second screen recording showing installation, the extension popup and bilingual playback;
- one screenshot of the desktop control panel;
- one before/after subtitle example using original or freely licensed text;
- a short table with tested GPU, first-translation latency and steady-state latency;
- links to the release, privacy policy and issue tracker.

## English announcement

> I built SubTranslateAI, an open-source Windows app and Chrome/Edge extension for local French/Chinese dual subtitles. It translates existing FR, ZH or EN subtitle tracks with Hy-MT2 through Ollama, keeps the text on your PC, and needs no API key or subscription. The project is an early beta, so feedback on setup, synchronization and streaming-site compatibility is especially useful. Source and download: https://github.com/Anass-Developper/SubTranslateAI

## French announcement

> J'ai créé SubTranslateAI, une application Windows open source avec extension Chrome/Edge pour afficher localement des sous-titres français et chinois. Elle traduit une piste FR, ZH ou EN avec Hy-MT2 via Ollama, sans clé API ni abonnement, et le texte reste sur le PC. Le projet est encore en bêta : les retours sur l'installation, la synchronisation et les sites compatibles sont précieux. Code et téléchargement : https://github.com/Anass-Developper/SubTranslateAI

## Good launch channels

- GitHub Discussions and relevant `awesome-*` lists;
- communities about language learning, Chinese/French learners and local AI;
- Ollama and open-source translation communities;
- a short demo on Reddit, X, LinkedIn or YouTube where self-promotion is allowed;
- direct invitations to a small group of genuine testers with different GPUs.

Always read a community's self-promotion rules. Do not buy stars, trade stars or mass-post identical messages: those users will not become active contributors and artificial engagement can damage trust.

## Metrics worth tracking

- successful first installations;
- weekly active testers who voluntarily report back;
- release downloads;
- setup completion and common failure reasons from user-submitted diagnostics;
- median translation latency by hardware;
- confirmed working websites per release;
- issues resolved and first-time contributors retained.

## Test de lancement : français ↔ chinois

**[Démo publique](https://subtranslateai-demo.wiry-moss-4879.chatgpt.site/).** La page affiche un
dialogue original prétraduit sans prétendre exécuter Hy-MT2. Le code de la démo n’envoie pas les
interactions à une API. Une copie hors ligne est disponible dans `docs/demo/index.html`.

**Premier test : 5 personnes.** Recruter des apprenants francophones du mandarin ou des couples
bilingues, avec des configurations Windows variées. Demander aux testeurs d’essayer d’abord la
démo, puis d’installer la version officielle. Noter le temps actif et le temps de téléchargement
séparément, les blocages et le nombre ayant affiché les deux pistes. Objectif initial : au moins
4 sur 5 réussissent sans aide en moins de 10 minutes de manipulation, hors téléchargement.

**Prix à tester, pas encore activé.** Garder gratuits le moteur local et ses fonctions existantes.
Présenter un pack d’apprentissage facultatif à 19 € pour les premiers acheteurs (29 € ensuite,
en paiement unique) : pinyin, répétition d’une réplique et export Anki. Vérifier quels outils les
testeurs utilisent vraiment et si au moins deux paieraient 19 € avant de construire le paiement.
En attendant, tester une installation accompagnée à 29 € pour un rendez-vous de 30 minutes,
avec disponibilité et périmètre annoncés à l’avance, sans abonnement ni promesse de support
illimité. Ne pas annoncer les fonctions non livrées comme disponibles.

**Repères de marché.** [Dual Subs](https://chromewebstore.google.com/detail/dual-subs-dual-subtitles/fogcfeanonmpekgiapbanpmgbnbbcnib)
présente le double sous-titrage comme gratuit. [Twinread](https://twinread.exotools.dev/pricing)
met surtout en avant des fonctions payantes d’apprentissage et d’export. L'avantage à tester ici
est le duo français-chinois et le traitement local, pas simplement deux lignes à l’écran.

**Distribution.** Traiter en priorité le [ticket Chrome/Edge #3](https://github.com/Anass-Developper/SubTranslateAI/issues/3)
et vérifier les options pour signer l’installateur. Ne pas demander aux testeurs de désactiver
SmartScreen. Tester ensuite l'installation sur un profil Windows neuf et l'affichage des deux
pistes sur une vidéo originale ou librement licenciée.

**Message de recrutement à adapter** (ne publier que là où c’est autorisé) :

> J’ai créé un outil Windows qui affiche les sous-titres français et chinois en même temps,
> avec une traduction qui tourne sur ton PC. Je cherche cinq personnes qui apprennent le
> mandarin ou regardent des vidéos en chinois pour me dire où elles bloquent à l’installation.
> La démo prend 20 secondes et n’installe rien : https://subtranslateai-demo.wiry-moss-4879.chatgpt.site/.

## Après la mise en ligne de la démo

- **Pourquoi ce produit :** apprendre le mandarin à partir de vidéos avec français + chinois
  simplifié, sans compte ni envoi de sous-titres à une API. Ne pas promettre la transcription
  d’une vidéo sans piste ni la prise en charge universelle des lecteurs.
- **Invitation publique :** [ticket bêta](https://github.com/Anass-Developper/SubTranslateAI/issues/41).
  La démo y renvoie. Elle propose un mini-exercice de traduction et quatre cartes Anki
  préparées à l’avance, pour tester si ces fonctions méritent d’être intégrées à l’application.
- **Diffusion externe :** privilégier les ressources d’apprentissage du mandarin. La
  [Chinese Immersion Library](https://github.com/krmanik/chinese-immersion-library/blob/main/CONTRIBUTING.md)
  accepte les suggestions d’outils par issue avec affiliation déclarée. Sur
  [r/languagelearning](https://www.reddit.com/r/languagelearning/comments/1u537kp/announcement_we_are_tightening_the_rules_around/),
  réserver l’annonce au fil « Share Your Resources » et vérifier les règles au moment de publier.
  Éviter les échanges de stars, les sollicitations de votes et les messages non ciblés.
- **Indicateurs :** mesurer séparément clics ou visites vérifiés, téléchargements de chaque
  installateur, retours de personnes ayant réussi le premier test et réponses sur le prix.
  Une étoile ou un téléchargement n’est ni une installation ni une vente.
- **Recette produit :** si la demande est confirmée, essayer un paiement unique plutôt
  qu’un abonnement au départ. Ne pas promettre les fonctions avant leur livraison et
  ne pas retirer les fonctions gratuites existantes.

## Architecture : avant une éventuelle migration Rust

Le navigateur exige toujours une extension. Réécrire le panneau ou le serveur ne supprimera
pas le poids du modèle ni la latence de son exécution. Avant d’introduire Rust, mesurer sur
Windows le poids de l’installateur, le temps d’accès à la première traduction, la mémoire
au repos et la latence par sous-titre (à froid et après chargement du modèle). Tester d’abord
l’installation et un modèle plus léger sans changer la qualité attendue. Si les mesures
montrent que l’enveloppe Electron reste un coût important, comparer une petite application
Tauri et l’app actuelle sur le même scénario, avec l’extension et le protocole local inchangés.
