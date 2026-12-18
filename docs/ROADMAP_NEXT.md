# Pistes d'évolution du moteur

Le moteur sait déjà charger des scènes USD variées, compiler des graphes
MaterialX multi-matériaux, rendre avec des backends raster et path tracing, et
valider la fidélité des BSDF sur GPU. Les prochaines évolutions doivent donc
prioriser la transformation de ce socle technique en outil de rendu complet,
mesurable, réutilisable et extensible.

Les priorités terminées et leur historique sont regroupés dans
[ROADMAP_DONE.md](ROADMAP_DONE.md). L'alignement sur MaterialX 1.39.6 est
achevé ; son bilan est archivé dans la section de la priorité 28.
Les limites connues sont recensées dans
[INTEGRATION.md](INTEGRATION.md#limites-connues).

Les priorités suivantes visent à passer d'un moteur de rendu MaterialX à un
outil de création : construire des scènes, explorer et documenter les nœuds,
étendre MaterialX à de nouveaux types de shaders, exporter le résultat et
continuer à optimiser le runtime livré au navigateur.

## Priorité 40 : serveur de rendu disponible comme service Windows

Implémentation disponible via `npm run render:service` :
[installation et exploitation](WINDOWS_RENDER_SERVICE.md).
Le wrapper SCM, les configurations privées et le refus du rendu logiciel sont
en place. La validation réelle en session 0 et après redémarrage reste à faire
sur une machine administrable ; cette priorité n'est donc pas encore archivée
parmi les priorités terminées.

Le serveur de rendu distant doit pouvoir être installé et exploité comme un
véritable service Windows, y compris en mode worker de la
[grille de rendu](RENDER_GRID.md), sans terminal ni session utilisateur ouverte.
Le service du tunnel HTTPS ne remplace pas celui du serveur de rendu.

- Fournir les commandes d'installation, désinstallation, démarrage, arrêt et
  redémarrage, avec démarrage automatique au démarrage de Windows et reprise
  après défaillance.
- Définir le compte de service et la configuration persistante : chemins de
  Node.js, Chrome et `dist/`, port, GPU, options de rendu et authentification.
  Protéger les jetons et ne pas les exposer dans les journaux.
- Vérifier réellement l'accès GPU et WebGPU de Chrome depuis un service
  Windows (session 0), après redémarrage et sans utilisateur connecté.
  Signaler explicitement une incompatibilité ; ne pas substituer silencieusement
  un rendu logiciel.
- Assurer un arrêt propre des tâches et des processus Chrome enfants, des
  journaux consultables et un état de santé accessible pour le diagnostic.
- Documenter l'installation, la mise à jour et le dépannage dans
  [REMOTE_RENDER.md](REMOTE_RENDER.md), ainsi que la configuration d'un service
  par GPU dans le guide de grille. Valider un rendu distant de bout en bout
  après redémarrage de Windows, puis les commandes d'arrêt et de reprise.

## Priorités 46 à 50 : aller plus loin avec le son

La priorité 45 (visuels pilotés par le son) est réalisée ; son historique et
son rendu sont dans [ROADMAP_DONE.md](ROADMAP_DONE.md).

Le `SoundShader` ([sound-shader.ts](../src/music/sound-shader.ts)) évalue en
WGSL sur GPU `mainSound(samp, time)` pour chaque échantillon, lit la partition
dans un storage buffer, puis passe par Web Audio (`AudioContext` en lecture,
`OfflineAudioContext` pour l'export vidéo, `ConvolverNode` pour la
réverbération). Deux limites guident les priorités suivantes : chaque
échantillon est calculé sans état (pas de filtre récursif ni de rétroaction),
et le son ignore la scène (objets, caméra, matériaux, collisions).

Contraintes communes :

- rester déterministe : lecture et export vidéo doivent produire le même son ;
- ne pas embarquer de grosses tables WGSL constantes (compilation de plusieurs
  secondes dans Chrome/Dawn) : passer les données par storage buffer et garder
  peu de sites d'appel des fonctions lourdes ;
- documenter chaque ajout dans [SCRIPT_REFERENCE.md](SCRIPT_REFERENCE.md) et le
  skill `skills/materialx-scene-script/SKILL.md`.

### Priorité 46 : son spatialisé 3D

- Attacher une source à un objet de scène (`x.sound = …`), l'auditeur suivant
  la caméra animée.
- Atténuation en distance, panoramique binaural (écarts interauraux de temps et
  de niveau) et effet Doppler, calculés en WGSL à partir des trajectoires
  échantillonnées dans un storage buffer, pour un export identique à la
  lecture ; `PannerNode` HRTF de Web Audio comme variante interactive.
- Exemple : les pas de [araignee.js](../examples/scripts/araignee.js) émis par
  la patte qui se pose.

### Priorité 47 : synthèse avec état (modélisation physique et filtres)

- Ajouter un mode où un thread GPU par voix parcourt son bloc séquentiellement
  et conserve son état d'un bloc à l'autre dans un buffer, en restant
  reproductible lors d'un déplacement dans la barre de temps (reprise depuis un
  état connu ou pré-roulement).
- Ouvrir les cordes Karplus-Strong, guides d'onde (vents, cuivres), filtres
  résonants, delay et chorus à rétroaction, compression.
- Comparer à un traitement CPU en `AudioWorklet` et justifier le choix.

### Priorité 48 : sons d'impact liés aux matériaux et à la physique

Dépend de la priorité 47 pour l'amortissement réaliste.

- Transformer les contacts de la simulation en événements sonores (instant,
  position, énergie d'impact) sans composition manuelle.
- Synthèse modale : fréquences propres et amortissements déduits du matériau
  MaterialX (métal, bois, verre, pierre) ou d'une propriété sonore explicite,
  modes passés par storage buffer.
- Spatialiser ces impacts avec la priorité 46.

### Priorité 49 : acoustique de la scène par ray tracing sonore

- Calculer la réponse impulsionnelle de la géométrie réelle avec le BVH du path
  tracer : premières réflexions, champ diffus et RT60 déduits de coefficients
  d'absorption par matériau.
- Remplacer le `roomImpulse` synthétique par cette réponse, recalculée quand la
  scène ou la position d'écoute change, et la convoluer à l'export.
- Valider sur des volumes contrastés (pièce meublée, couloir, grand hall).

### Priorité 50 : interactivité et entrées audio

- Chemin à faible latence pour les sons déclenchés par `onKey`, boutons ou
  événements de scène, sans recompiler le shader ni attendre l'avance de 1,5 s.
- Jeu en direct au clavier MIDI (Web MIDI), notes ajoutées au buffer de
  partition.
- Export audio seul (WAV) et par pistes (stems).
- Optionnel, à décider : entrée micro ou fichier audio, en écart avec le
  principe actuel « sans fichiers d'instruments externes ».

## Vérifications d'exploitation de la grille de rendu

La priorité 39 est implémentée ; son historique et son rendu sont dans
[ROADMAP_DONE.md](ROADMAP_DONE.md). La procédure d'installation et les limites
sont détaillées dans [RENDER_GRID.md](RENDER_GRID.md).

Le scénario demandé de deux GPU locaux comme deux serveurs indépendants est
validé. Restent à vérifier sur un environnement adapté :

- l'installation et le lancement sous Linux ;
- deux machines physiques, leurs connexions réseau et le proxy HTTPS public ;
- le débit sur des rendus substantiels, incluant transferts et assemblage.
  Le petit test bi-GPU ne montre pas d'accélération.

Pour chaque priorité terminée, fournir un script d'exemple dans
`examples/scripts/`, accessible depuis le menu Scripts, et intégrer son rendu
dans la section correspondante de [ROADMAP_DONE.md](ROADMAP_DONE.md).
