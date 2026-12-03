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

**Démo prête à héberger.** Ouvrir `docs/demo/index.html` dans un navigateur. Cette page statique ne
collecte aucune donnée et montre un dialogue original prétraduit, sans prétendre exécuter Hy-MT2.
Pour la partager, héberger le fichier HTML sur GitHub Pages ou sur le site du projet, puis ajouter
son URL au README. Un lien GitHub vers le fichier source n'est pas une démo web hébergée.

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
