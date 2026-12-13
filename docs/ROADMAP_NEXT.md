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

## Priorité 41 : visualisation musicale sur partition

Créer une animation inspirée des visualisations de mélodies : une partition
sur un plan, des balles lumineuses qui rebondissent de note en note et jouent
la mélodie au moment de chaque impact. Réaliser d'abord une démonstration
complète, puis faire évoluer les éléments nécessaires en fonctionnalité
réutilisable dans le viewer.

À la fin de chaque étape du chantier, réaliser une animation de 10 secondes
illustrant les fonctionnalités disponibles et référencer la vidéo dans le suivi
de la priorité. Utiliser le rendu raster à 512p et 25 images/s ; inclure le son
dès qu'il est disponible.

**Étape 1 — partition :** [script](../examples/scripts/p41-partition.js),
[image](images/p41/p41-etape-1.png) et
[animation muette de 10 secondes](images/p41/p41-etape-1.mp4). Le fichier
MusicXML fourni est gravé sur une texture ; la caméra se déplace sur la
partition. Les coordonnées des notes, les balles et le son restent à réaliser.

**Étape 2 — rebonds :** [script](../examples/scripts/p41-rebonds.js),
[image](images/p41/p41-etape-2.png) et
[animation muette de 10 secondes](images/p41/p41-etape-2.mp4).
Les positions et temps des notes MusicXML pilotent les trajectoires USD des
balles, y compris les notes simultanées d'un accord ; la caméra suit la
partition. La partition est en 4/4 ; comme elle ne donne pas de tempo
(battements par minute), le défaut de 120 noires/minute est signalé et utilisé.
La gravure animable utilise une portée horizontale par instrument et limite
l'image à 8 192 pixels par dimension. Le sous-ensemble et les exclusions sont
décrits dans [SCRIPT_REFERENCE.md](SCRIPT_REFERENCE.md). Les traînées et le
son restent à réaliser.

![Balles sur la partition, étape 2](images/p41/p41-etape-2.png)

**Étape 3 — traînées :** [script](../examples/scripts/p41-trainees.js),
[image](images/p41/p41-etape-3.png) et
[animation muette de 10 secondes](images/p41/p41-etape-3.mp4).
Les traînées sont des segments cylindriques placés le long des trajectoires :
chaque forme apparaît au passage de la balle, puis disparaît après 8 codes
temporels. Une texture émissive leur donne leur aspect lumineux ; les balles
d'accord utilisent le même mécanisme. L'effet est déterministe, sans flou
d'obturateur ni sphères fantômes.

![Traînée derrière une balle, étape 3](images/p41/p41-etape-3.png)

**Étape 4 — synthèse audio :** [script cumulatif](../examples/scripts/p41-trainees.js),
[image](images/p41/p41-etape-4.png) et
[animation de 10 secondes avec son](images/p41/p41-etape-4.mp4).
Le bouton « Play with sound » de la timeline démarre, après clic, les notes
MusicXML en Web Audio ; pause, reprise et déplacement restent liés à l'horloge
audio. Le timbre synthétique est réglable (`sine`, `triangle` ou `square`).
`video()` rend les images déterministes et ajoute la même synthèse dans une
piste audio AAC/Opus. L'export est plafonné à 4 500 images (180 secondes à
25 images/s) ; le rendu raster est encodé en mémoire.

![Visualisation musicale avec son, étape 4](images/p41/p41-etape-4.png)

**Étape 5 — finition visuelle :** [script cumulatif](../examples/scripts/p41-trainees.js),
[image](images/p41/p41-etape-5.png) et
[animation de 10 secondes avec son](images/p41/p41-etape-5.mp4).
La partition est rendue sur fond sombre texturé avec Paper001 ; les lignes de
portée sont des cylindres métalliques éclairés et les têtes/hampes de notes
sont des pièces métalliques 3D. La gravure plate des lignes de portée est
retirée de la texture pour que les cylindres soient réellement visibles ; les
reflets sont renforcés par deux éclairages colorés. La priorité est rendue en
raster à 512p, avec un bloom temps réel optionnel et les segments de traînée
texturés ; le path tracer n'est pas utilisé.

![Traînées lumineuses et portée métallique, étape 5](images/p41/p41-etape-5.png)

**Exemple additionnel — Arabesque :** [script](../examples/scripts/p41-arabesque.js),
[image](images/p41/p41-arabesque.png) et
[animation de 10 secondes avec son](images/p41/p41-arabesque.mp4).
Il lit le MXL complet fourni mais n'anime que les cinq premières mesures
(10 secondes à 120 BPM). Le fichier intégral est conservé comme source ; les
autres mesures et les limites de gravure/export ne sont pas présentées comme
prises en charge. La texture Paper001 d'ambientCG est appliquée au papier
sombre (licence CC0). Les lignes de portée, très fines, sont espacées quatre
fois plus que dans la gravure originale. Les notes sont réduites à un tiers de
leur taille, restent noires et plastiques jusqu'à leur impact, puis prennent
une finition cuivrée. La caméra survole la portée en suivant la trajectoire et
les rebonds de la balle principale avec un mouvement lissé.

![Extrait Arabesque sur papier sombre métallique](images/p41/p41-arabesque.png)

### Démonstration initiale

- Importer une partition MusicXML comme source unique des notes et de leur
  représentation. Générer la partition sur un plan et associer chaque note à
  sa position. Limiter le premier périmètre aux notes, silences, accords et
  mesures simples ; documenter le sous-ensemble accepté et signaler
  explicitement les éléments non pris en charge.
- Calculer les trajectoires depuis les événements musicaux, sans dépendre des
  collisions de particules. Utiliser une balle par voix et, pour les accords,
  des balles supplémentaires pour les notes simultanées. Faire suivre la
  partition par la caméra, sans mouvement cinématographique complexe.
- Utiliser des sphères émissives et des traînées animées. Jouer les notes avec
  Web Audio API après interaction utilisateur, avec quelques timbres synthétiques
  intégrés et sans fichiers d'instruments externes.
- Partager une chronologie entre les impacts et l'audio, y compris pour la
  lecture, la pause et la reprise. Exporter directement depuis le viewer une
  vidéo avec son synchronisé, avec un rendu déterministe image par image.
- Valider d'abord un extrait court à 512p raster et 25 images/s, comprenant
  plusieurs durées de notes, voix et accords. Vérifier les impacts et le son en
  lecture et dans la vidéo exportée ; fournir un script d'exemple et son rendu.

### Évolutions ultérieures

- L'import MIDI avec partition MusicXML est pris en charge via
  `scoreImage(..., { animation: true, midi: "performance.mid" })` : les pistes
  sont associées aux parties, puis les événements par hauteur et occurrence ;
  le MIDI fournit le tempo, le temps, la durée et la vélocité, avec diagnostics
  pour les événements non appariés. Enrichir progressivement la notation prise
  en charge.
- Enrichir les timbres et les mouvements de caméra.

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
