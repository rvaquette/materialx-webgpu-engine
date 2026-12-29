# Évolutions réalisées du moteur

Historique des priorités traitées de la feuille de route. Les travaux non
encore réalisés sont suivis dans [ROADMAP_NEXT.md](ROADMAP_NEXT.md).
Le backend de rendu Disney mentionné dans certaines entrées historiques a été
supprimé ; le matériau MaterialX `disney_principled` reste disponible.

## Priorité 49 : acoustique de la scène par ray tracing sonore

La réverbération n'est plus une queue synthétique : elle est calculée sur la
géométrie et les matériaux de la scène, mesurée (RT60) et entendue en lecture
comme à l'export vidéo.

**Réalisation :**
[p49-trois-salles.js](../examples/scripts/p49-trois-salles.js) compare trois
volumes fermés vus par leur façade de verre : un salon meublé, « sourd » (plafond
de dalles acoustiques, grand tapis, canapé et fauteuils de velours, rideaux), un
couloir de marbre et un grand hall de pierre au parquet de chêne.
`roomAcoustics()` mesure chacun ; la liste « Salle » choisit celle que l'on
entend (claquements de mains puis quelques notes de piano, et la queue de
réverbération). L'exemple s'affiche en raster, qui reste jouable pendant le
rendu ; l'image ci-dessous est rendue en path tracing.

| Salle | Volume | RT60 250 / 1000 / 4000 Hz | Sabine (1 kHz) |
|---|---|---|---|
| Salon meublé | 54 m³ | 0,54 / 0,31 / 0,20 s | — (mobilier) |
| Couloir de marbre | 43 m³ | 2,57 / 1,69 / 0,92 s | ≈ 1,75 s |
| Grand hall | 1344 m³ | 3,65 / 3,95 / 2,31 s | — (piliers) |

| Trois salles (path tracing) |
|---|
| ![Salon, couloir et grand hall vus par leur façade de verre](images/p49/p49-trois-salles.png) |

- **Ray tracing sonore** ([room-acoustics.ts](../src/music/room-acoustics.ts)) :
  des rayons d'énergie partent de la source (directions stratifiées), traversent
  un BVH de niveau supérieur sur les boîtes des maillages puis le BVH de chaque
  maillage (celui du path tracer, rajusté si les points sont animés), et
  rebondissent en partie de façon spéculaire, en partie selon Lambert. Trois
  bandes (250, 1000, 4000 Hz) ; l'air absorbe les aigus. Un rayon s'arrête à
  −60 dB, après 3 s ou 400 rebonds, ou quand il quitte la scène.
- **Matériaux :** les classes de P48 (métal, verre, bois, pierre, plastique)
  plus le tissu (très rugueux ou avec `sheen` / `fuzz_weight`), lues sur la
  surface MaterialX résolue de chaque instance (`standard_surface`,
  `open_pbr_surface`) ; coefficients d'absorption et de diffusion par bande.
- **Réception :** une sphère de 0,5 m autour de l'auditeur reçoit l'énergie de
  chaque segment qui la traverse (énergie × corde / volume, une intensité), en
  cases de 1 ms ; le RT60 vient de la décroissance de Schroeder (−5 à −35 dB,
  ou −25 dB). Validé contre Sabine et Eyring dans une boîte fermée, et contre
  la seule réflexion du sol en plein air.
- **Réponse impulsionnelle :** calée sur l'arrivée du son direct (sinon chaque
  réflexion arrive en retard d'un trajet direct : un écho de 76 ms dans le hall).
  Des impulsions de signe aléatoire, d'autant plus denses que le temps avance
  (en t², comme les réflexions d'une salle), portent l'énergie de chaque case de
  1 ms par bande et passent par les filtres de bande (biquads RBJ) : les
  premières réflexions restent des clics distincts, la queue devient dense. Un
  premier essai en bruit filtré étalait les premières réflexions en un souffle
  perçu comme un écho. L'histogramme tardif est lissé sur une fenêtre qui
  grandit avec le temps (bruit du nombre de rayons). Oreilles décorrélées,
  réponse relative au son direct, `ConvolverNode` sans normalisation, au débit
  du contexte audio en lecture et du son à l'export (avec 3 s de pré-roulement).
- **Scripts interactifs :** un choix fait dans une liste (ou un appui) pendant
  le corps du script, par exemple pendant un rendu, était perdu ; il est
  désormais gardé et traité à l'ouverture de la session.
- **Performances :** les rayons ont chacun leur suite aléatoire, si bien que des
  parts tracées séparément s'additionnent au même résultat : le calcul est
  réparti sur des Web Workers (repli sur le fil principal). Le cœur sans
  allocation (BVH aplatis, triangles regroupés dans l'ordre des feuilles) est
  2,7 fois plus rapide que la première version. La réponse est mise en cache par
  état de la scène et placement.
- **Script :** `await roomAcoustics({ source, listener, rays })` renvoie
  `{ bands, rt60, lineOfSight, escaped, rays }` après le chargement de la scène
  construite jusque-là ; `sound.room = true` ou `{ source, listener, rays }`
  (positions ou objets scriptés) remplace `reverb`. Par défaut, l'auditeur est la
  caméra et la source 1 m devant elle.
- **Tests :** décroissance conforme à Sabine et Eyring et plus longue dans un
  grand volume, échappement en plein air et instant de la réflexion du sol,
  énergie, décorrélation, calage sur le son direct et premières réflexions
  distinctes (facteur de crête) de la réponse impulsionnelle, matières lues sur une
  surface MaterialX, validation de `room`, et `roomAcoustics()` dans les scripts.

## Priorité 48 : sons d'impact liés aux matériaux et à la physique

Les rebonds des particules et les frappes calculées par un script sonnent comme
la matière frappée, déduite de son matériau MaterialX, et s'entendent depuis
leur point d'impact.

**Réalisation :** deux scripts.
[p48-interrupteurs.js](../examples/scripts/p48-interrupteurs.js) reprend
« Lightswitch polyrhythm » de Polyfjord : huit bras articulés basculent huit
interrupteurs à deux faces (face du haut pour allumer, du bas pour éteindre),
chacun de 3 à 10 fois par cycle de 12 s ; chaque appui claque comme le plastique
du basculeur sur le bois de sa plaque, et un servo ronronne pendant le geste.
[p48-xylophone-matieres.js](../examples/scripts/p48-xylophone-matieres.js) fait
jouer à un bras un « xylophone » de sept matières : chaque barre sonne comme son
matériau MaterialX (acier, laiton, verre, chêne, ardoise, marbre, plastique) et
sa longueur.

| Interrupteurs (path tracing) | Xylophone de matières (path tracing) |
|---|---|
| ![Bras articulés devant des interrupteurs lumineux](images/p48/p48-interrupteurs.png) | ![Bras et mailloche au-dessus de barres de matières différentes](images/p48/p48-xylophone-matieres.png) |

- **Contacts :** une variante GPU de la simulation de particules rejoue chaque
  vie de chaque particule avec les mêmes pas et enregistre les rebonds sur le
  sol et la sphère (instant, position, vitesse), triés pour un ordre
  reproductible ; un rebond s'entend à l'instant où il est affiché (vérifié).
- **Matières :** préréglages métal, verre, bois, pierre et plastique (rapports
  de modes de barre, de coque, de planche, de bloc, de plaque), mis à l'échelle de
  l'objet (plus grand : plus grave et plus long), amortissement croissant avec
  la fréquence. Un objet scripté donne sa matière par son `standard_surface` ou
  `open_pbr_surface` (métallique, transmissif, chaud et mat, rugueux) ; des modes
  explicites restent possibles. Modes et impacts passent par le storage buffer
  spatial du son.
- **Synthèse :** `impactScore` somme pour chaque impact ses modes amortis,
  légèrement désaccordés d'un coup à l'autre et plus sourds pour un coup faible,
  chacun entendu depuis son point (gains, retards, échos de hauteur de P46).
  Le modèle modal étant linéaire, la somme des réponses de chaque coup équivaut
  à des résonateurs excités : pas besoin d'état, et chaque coup se place dans
  l'espace ; les modèles non linéaires restent possibles avec `voice` (P47).
- **Script :** `sound.impacts` reçoit des `ParticleSystem` (sol et sphère) ou des
  frappes `{ time, position, speed }`, avec une matière par nom, objet ou modes.
- **Limites :** rebonds des particules seulement (pas de contacts entre objets
  ni de surfaces quelconques) ; 65 536 rebonds par source, 8 sources ; matières
  déduites de valeurs non connectées du matériau.
- **Tests :** préréglages, classement des surfaces, impacts et données GPU
  (vitest) ; sur GPU : rebonds d'une chute libre (instants, vitesses, position
  affichée) et sur une sphère, mode du métal à 520 Hz et son extinction lente,
  bois éteint en moins d'une demi-seconde, et chaîne complète des particules aux
  impacts entendus (Playwright, WebGPU).

## Priorité 47 : synthèse avec état (modélisation physique et filtres)

Le `SoundShader` calcule désormais aussi des sons qui dépendent de leur passé :
cordes pincées, guides d'onde, filtres résonants, écho réinjecté, chorus,
compression, tout en restant identique en lecture, après un déplacement dans la
barre de temps et en export vidéo.

**Réalisation :** [script](../examples/scripts/p47-harpe.js) et
[image](images/p47/p47-harpe.png). Une harpe de 12 cordes pincées accompagne
une clarinette passée dans un filtre résonant qui s'ouvre et se ferme ; le
mélange passe par un chorus, un écho et un compresseur. À l'image, chaque corde
vibre selon l'énergie du son à sa hauteur (`audioSpectrum`, priorité 45).

![Harpe de bois aux cordes dorées, trois cordes lumineuses et élargies](images/p47/p47-harpe.png)

- **Voix :** `fn voice(note, index, n)` est appelée pour chaque note,
  échantillon après échantillon, par un thread GPU par note (128 simultanées),
  avec une mémoire de 4096 nombres remise à zéro au début de la note. Les voix
  écrivent dans des voies (une par note), sommées en parallèle au mélange.
- **Effets :** `fn effects(input, samp, time)` traite le mélange dans l'ordre
  du temps depuis 0, par un seul thread, avec 131 072 nombres de mémoire.
- **Reproductibilité :** le rendu avance par blocs de 16 384 échantillons
  alignés. Une voix continue d'un bloc au suivant, ou est recalculée depuis le
  début de sa note après un saut ; l'état des effets est enregistré tous les
  12 blocs (environ 4,5 s, 64 états gardés) et repris du dernier état
  antérieur après un saut en arrière. Les mêmes opérations dans le même ordre
  donnent les mêmes échantillons, au bit près (vérifié).
- **Bibliothèque :** `pluck` (Karplus-Strong accordé par un passe-tout),
  `reed` (clarinette en guide d'onde d'après STK), `svf` (filtre à variables
  d'état de Simper), `echo`, `chorus`, `compress`, et `stateLoad`,
  `stateStore`, `stateSize` pour des modèles écrits dans le script.
- **Décision, GPU plutôt qu'`AudioWorklet` :** un traitement CPU en
  `AudioWorklet` aurait une latence plus faible, mais il faudrait écrire les
  voix en JavaScript, hors du code WGSL du son, les rejouer à part pour
  l'export, et un seul thread audio calculerait toutes les notes. Sur GPU, les
  voix et les effets restent dans le même shader et le même rendu par blocs que
  `mainSound`, l'export et l'analyse (P45) les reçoivent sans code
  supplémentaire, et les notes simultanées se calculent en parallèle. Mesure :
  environ 8 fois le temps réel sur le GPU intégré de développement pour le
  morceau d'exemple (81 notes, chorus, écho, compresseur).
- **Limites :** 128 notes simultanées au plus ; une note très longue est
  recalculée depuis son début après un saut ; un long son avec effets est
  calculé depuis 0 au premier saut lointain, puis repris des états enregistrés.
- **Tests :** validation et code généré (vitest) ; sur GPU : justesse et
  extinction de la corde, justesse de la clarinette, filtre, échos réinjectés,
  niveau compressé, et échantillons identiques au bit près entre un rendu d'un
  seul tenant et des rendus par sauts, y compris depuis un état enregistré
  (Playwright, WebGPU).

## Priorité 46 : son spatialisé 3D

Le `SoundShader` entend la scène depuis la caméra : chaque note peut être
placée, des objets peuvent émettre, et chaque oreille reçoit son gain et son
retard. Tout est calculé en WGSL dans le shader de son, si bien que la lecture
et l'export vidéo produisent le même son.

**Réalisation :** [script](../examples/scripts/p46-ronde-sonore.js) et
[image](images/p46/p46-ronde-sonore.png). Huit cloches en cercle sonnent tour à
tour autour d'une caméra qui tourne : la ronde passe d'une oreille à l'autre et
derrière la tête. Une luciole bourdonnante décrit un huit qui frôle la caméra,
avec son effet Doppler, et passe au-dessus puis en dessous d'elle (indice de
hauteur). Les pas de [araignee.js](../examples/scripts/araignee.js) s'entendent
depuis le point où chaque pied se pose, en contrebas.

![Cloches dorées en cercle et trajectoire en huit d'une luciole](images/p46/p46-ronde-sonore.png)

- **Auditeur :** la caméra. Sa trajectoire le long des clés est échantillonnée
  à 60 Hz dans un storage buffer (œil, droite, avant) ; sans clés, c'est la
  caméra du moment, relue à chaque bloc de son.
- **Sources :** `position` facultative des notes, et `sound.emitters` (objets
  scriptés, de leur `translate` ou leurs `translateKeyframes`, ou positions
  fixes), placés avec les notes dans un second storage buffer.
- **WGSL :** `spatial(position, time)` donne gains et retards par oreille :
  atténuation en 1/distance, ombre de la tête (jusqu'à 9,5 dB), son de dos
  assourdi, retard distance / `speedOfSound` plus différence interaurale de
  Woodworth (0,66 ms au plus). `emitterSpatial(i, time)` résout le retard par
  point fixe à partir de la position au départ du son : Doppler exact d'une
  source en mouvement. `spatialScore` et `spatialVoice` jouent les instruments
  de la bibliothèque, chaque oreille interpolée entre deux échantillons, avec un
  seul site d'appel des voix (compilation rapide).
- **Indice de hauteur** (`sound.elevation`) : modèle structurel de Brown et
  Duda (1998), cinq échos d'oreille externe (0,05 à 0,4 ms) et un écho d'épaule
  dont les retards suivent l'élévation et l'azimut ; ils creusent les creux
  spectraux qui distinguent le haut du bas et l'avant de l'arrière.
  `spatialDirection`, `spatialEcho` et `emitterSource` servent aux voix écrites
  dans le script, une seule boucle gardant un seul appel de la voix. Coût
  environ ×7 par son placé ; effet générique, surtout audible au casque sur des
  sons riches en aigus.
- **Décision :** pas de `PannerNode` HRTF. Il aurait donné une réponse plus
  immédiate à la souris, mais pas le même son en lecture et en export, ni de
  Doppler ; la proposition `x.sound = …` est devenue `sound.emitters`, `sound`
  désignant déjà sur une `ImplicitSurface` le son qu'elle analyse.
- **Limites :** pas de filtrage spectral de l'ombre de la tête ; échos d'oreille
  identiques devant-dessus et derrière ; retards plafonnés à 1 s ; l'analyse
  (P45) entend depuis l'origine.
- **Tests :** validation, données GPU et repère de l'auditeur (vitest), API de
  script (`emitters` résolus depuis des objets animés), et sur GPU : écart
  interaural de temps et de niveau, gain en distance, Doppler à 621 Hz pour une
  source à 440 Hz approchant à 100 unités/s, retards des échos d'oreille selon
  la hauteur et écho d'épaule des seules sources au-dessus (Playwright, WebGPU).

## Priorité 45 : visuels pilotés par le son (audio-réactif)

Le son d'un `SoundShader` étant déterministe, son niveau et son spectre sont
calculables à chaque instant, identiques en lecture, en déplacement dans la
barre de temps et en export vidéo. Ils pilotent désormais la géométrie, les
matériaux et les simulations, comme les `iChannel` audio de Shadertoy.

**Réalisation :** [script](../examples/scripts/p45-anneau-spectral.js) et
[image](images/p45/p45-anneau-spectral.png). Un anneau de 72 barres danse sur
les 24 premières secondes de Korobeiniki (piano et basse du moteur) : chaque
barre suit une bande du spectre lue en WGSL par `audioSpectrum` (graves devant,
aigus au fond), et la sphère centrale bat au niveau du son, lu en JavaScript
par `soundAnalysis` et gravé en clés d'échelle. Aucune table de données n'est
écrite dans le code WGSL.

![Anneau de barres lumineuses de hauteurs variées autour d'une sphère dorée](images/p45/p45-anneau-spectral.png)

- **Analyse sur GPU :** le son est rendu par blocs de 8 s, puis analysé par
  deux passes de calcul ([sound-analysis.ts](../src/music/sound-analysis.ts)) :
  une FFT réelle de 2048 points (46 ms à 44,1 kHz) en mémoire de workgroup par
  image, et, pour les bandes plus étroites qu'un de ses bins (sous environ
  220 Hz), une fenêtre de Hann quatre fois plus longue toutes les quatre images,
  interpolée entre elles : les notes de basse restent séparées. 60 images par
  seconde, 64 bandes logarithmiques de 30 Hz à 16 kHz ; niveau RMS sur
  [−60, 0] dB et bandes sur [−75, −15] dB, ramenés à [0, 1]. L'image k décrit la
  fenêtre qui se termine à k/60 s. Dix minutes de son sont analysées en environ
  2 s (contre une quinzaine sur le CPU) ; l'analyse est mise en cache pour les
  reconstructions de scène et les scripts.
- **WGSL :** la propriété `sound` d'une `ImplicitSurface` ou d'une `Simulation`
  place l'analyse dans le buffer de grille de la scène et donne au champ
  (`sdf`, `attributes`, `shade`, `sky`) ou aux passes `audioLevel(time)` et
  `audioSpectrum(time, x)`, interpolés entre images et bandes. Les matériaux
  MaterialX la reçoivent par `attributes()`. Raster, path tracing et volumes
  lisent la même analyse.
- **JavaScript :** `await soundAnalysis(sound)` renvoie `level(t)`,
  `spectrum(t, x)` et `frequency(x)`, mêmes valeurs qu'en WGSL, pour animer par
  clés n'importe quel objet de façon synchrone avec l'export.
- **Correction :** une piste son donnée par `soundtrack()` avant la création des
  objets d'un script n'était plus jouée, le chargement de la scène la retirant ;
  elle est désormais réappliquée après chaque chargement.
- **Limites :** l'analyse porte sur le son sec (avant la réverbération de salle)
  et sur ses 10 premières minutes ; un son sans fin est analysé sur toute sa
  barre de temps (10 minutes). Les valeurs sont en mono.
- **Tests :** interpolation et mise en page de la grille (vitest), analyse GPU
  d'une sinusoïde et d'une basse de part et d'autre d'une frontière de bloc
  (Playwright, WebGPU), API de script et persistance USD du lien `sound`.

## Priorité 44 : simulations GPU sur grille (buffers multi-passes)

Transposer en script de scène les shaders Shadertoy à plusieurs buffers, dont
l'état évolue d'image en image, sans passer par le path tracing : la simulation
tourne en temps réel dans la vue raster.

**Réalisation :** [script](../examples/scripts/p44-paint-streams.js),
[image](images/p44/p44-paint-streams.png) et
[vidéo raster 1280×720, 30 i/s, 12 s](images/p44/p44-paint-streams.mp4).
Le script porte « Paint streams » de michael0884
([Shadertoy WtfyDj](https://www.shadertoy.com/view/WtfyDj), CC BY-NC-SA 4.0) ;
dans la vue, il démarre à zéro et avance en temps réel (60 i/s sur une grille de
800 × 450 cellules et trois passes).

![Deux jets de peinture orange et bleue qui se croisent et s'étalent au fond](images/p44/p44-paint-streams.png)

- **`Simulation` :** nouvelle classe de script (`code`, `passes`, `width`,
  `height`, `rate`). Chaque passe est une fonction WGSL évaluée par cellule ;
  elle écrit un buffer de `vec4` 32 bits (`vec4f` ou bits bruts `vec4u`) et lit
  les autres avec `gridLoad`, `gridLoadBits` et `gridSample`, selon l'ordre des
  buffers Shadertoy (passes précédentes du même pas, autres buffers du pas
  précédent).
- **Lecture par les surfaces :** `ImplicitSurface.simulation` donne au champ
  (`sdf`, `attributes`, `shade`, `sky`) les mêmes fonctions ; le passage Image
  d'un Shadertoy se transpose dans `sky(rd, time, uv)`. Le raster et le path
  tracer lisent la même grille.
- **Temps déterministe :** l'instant t montre l'état après
  `floor(t × rate) + 1` pas ; les pas manquants sont calculés quand le temps
  avance et la simulation repart de zéro quand il recule. Lecture, curseur et
  export vidéo donnent donc les mêmes images. `onFrame` + `setTime` reproduit
  l'animation continue de Shadertoy.
- **Moteur :** toutes les simulations d'une scène partagent un buffer de
  stockage (`src/scene/simulation.ts`, `src/render/simulation-runtime.ts`) ;
  les réglages voyagent dans l'attribut USD `engine:implicit` de la surface.

À grille et instant égaux (412 × 232, 11,5 s), le portage reproduit l'aperçu
Shadertoy :

| Shadertoy | Moteur |
|---|---|
| ![Original](images/p44/p44-shadertoy-original.png) | ![Moteur](images/p44/p44-paint-streams-412x232.png) |

### Deuxième démonstration : lapin de verre et étoiles prisonnières

**Réalisation :** [script](../examples/scripts/p44-iridescent-bunny.js),
[image](images/p44/p44-iridescent-bunny.png) et
[vidéo raster 1280×720, 30 i/s, 12 s](images/p44/p44-iridescent-bunny.mp4).
Le script porte « iridescent bunny trapped star » d'aladin
([Shadertoy 7flcW2](https://www.shadertoy.com/view/7flcW2), CC BY-NC-SA 4.0),
dont les buffers dépassaient le premier modèle : un Volume 128³ (le champ de
distance appris du lapin), un Buffer A qui lit la cubemap de la basilique
Saint-Pierre, et une interface à la souris (glisser, barre des aspects,
curseurs). Le moteur a été étendu en conséquence :

- **Buffers de tailles propres, 3D et précalculés :** une passe peut être
  `{ name, width, height, depth, once }` ; `gridLoad3`, `gridSample3` et
  `bufferSize` lisent les buffers 3D ; une passe `once` n'est calculée qu'au
  premier pas.
- **Entrées pilotées par le script :** `sim.inputs` (64 nombres, `gridInput(i)`)
  atteint la simulation en cours sans reconstruire la scène ; le clavier
  (`onKey`) remplace la barre et les curseurs.
- **Environnement et caméra dans le WGSL utilisateur :** `envSample(d, lod)` et
  `envSize()` lisent la carte latlong de la scène dans les passes et les
  surfaces implicites, `cameraEye()` donne la position de la caméra du viewer,
  qui remplace celle de l'original.
- **Correctifs :** limite du code WGSL portée à 262 144 caractères ; une
  `DomeLight.texture` relative suit désormais l'URL de la page (elle échouait
  sans message) ; `gridSample`/`gridSample3` n'ont qu'un site d'appel de
  lecture.

![Lapin de verre irisé devant un damier, avec la barre des six aspects](images/p44/p44-iridescent-bunny.png)

| Shadertoy (412 × 232, 6 s) | Moteur (1280 × 720, 6 s) |
|---|---|
| ![Original](images/p44/p44-bunny-shadertoy-original.png) | ![Moteur](images/p44/p44-iridescent-bunny.png) |

Sur NVIDIA T500, la première image s'affiche en moins de 5 s et la vue tourne
à 60 images par seconde. Écart restant : l'anticrénelage adaptatif de
l'original (`fwidth`, interdit en flux de contrôle non uniforme en WGSL) est
omis.

### Troisième démonstration : attracteur d'Aizawa en volume

**Réalisation :** [script](../examples/scripts/p44-volume-attractor.js),
[image](images/p44/p44-volume-attractor.png) et
[vidéo raster 1280×720, 30 i/s, 4 s, remplissage du volume](images/p44/p44-volume-attractor.mp4).
Le script porte « VOLUME ATTRACTOR » d'alro
([Shadertoy fXKSDw](https://www.shadertoy.com/view/fXKSDw), CC BY-NC-SA 4.0)
avec les fonctions déjà disponibles : une passe 3D 128³ qui calcule la
distance au tube de l'attracteur une tranche par pas (6 000 pas de Runge-Kutta
par voxel), `cameraEye()` à la place du Buffer A de caméra, et la cubemap de la
galerie des Offices (Emil Persson, CC BY 3.0) en carte latlong. Seul ajout au
moteur : chaque pas de simulation est soumis séparément, pour que les pas
lourds de la construction du volume ne s'accumulent pas dans un même tampon de
commandes (chien de garde des pilotes). 60 images par seconde en 1280 × 720 sur
NVIDIA T500.

![Tube doré de l'attracteur d'Aizawa enroulé en sphère](images/p44/p44-volume-attractor.png)

| Shadertoy (348 × 192, 2,7 s) | Moteur (1280 × 720, 2 s) |
|---|---|
| ![Original](images/p44/p44-attractor-shadertoy-original.png) | ![Moteur](images/p44/p44-volume-attractor.png) |

### Quatrième démonstration : ombres volumétriques sur un bruit dynamique

**Réalisation :** [script](../examples/scripts/p44-volumetric-shadows.js),
[image](images/p44/p44-volumetric-shadows.png) et
[vidéo raster 1280×720, 30 i/s, 8 s](images/p44/p44-volumetric-shadows.mp4).
Le script porte « 2-pass volumetric shadows » de FabriceNeyret2
([Shadertoy 7XKXWh](https://www.shadertoy.com/view/7XKXWh), CC BY-NC-SA 4.0).
Sa texture de bruit 3D statique est remplacée par une texture dynamique, une
passe 3D 32³ régénérée à chaque pas, et un réglage `PRECISE` compare
l'intégration de l'original à une intégration plus juste : pas plus fin et
décalé par pixel, intégration exacte par pas, brouillard et halo intégrés
analytiquement, volume d'ombre dédié au sol. Le détail figure dans la
[référence des scripts](SCRIPT_REFERENCE.md#simulations-gpu-sur-grille-simulation).
Évolutions du moteur :

- **`Simulation.stateless`** : quand chaque pas ne dépend que de son instant,
  seul le dernier pas est calculé ; un pas lent ne fait plus rattraper les
  précédents.
- **`setTime` attend la fin des pas de simulation** qu'il a soumis : une boucle
  `onFrame` dont le pas dépasse une image n'empile plus de travail dans la file
  du GPU (en mode précis, la vue tombait à 1,4 image par seconde ; elle tient
  30 images par seconde sur NVIDIA T500).

| Shadertoy (348 × 192, 4 s) | `PRECISE = false` (3 s) | `PRECISE = true` (3 s) |
|---|---|---|
| ![Original](images/p44/p44-shadows-shadertoy-original.png) | ![Réglage original](images/p44/p44-volumetric-shadows-original.png) | ![Réglage précis](images/p44/p44-volumetric-shadows.png) |

Limites : pas d'`iMouse` (remplacé par les `inputs`), d'`iChannel` de texture
plane ou d'audio, ni de buffers cubiques ; une scène reconstruite recalcule ses
pas jusqu'à l'instant courant.

## Priorité 42 : reproduction fidèle de la visualisation de référence

Produire l'animation la plus proche possible de
[Melody Visualization Experiment: Tetris Theme (Korobeiniki)](https://www.youtube.com/watch?v=It9DOTaFA7Q)
(Polyfjord, 62 s, 4K60 HDR, Blender Cycles, papier Paper001 d'ambientCG).
La démonstration Korobeiniki de la priorité 41 en reprend le principe en
raster ; cette priorité comble les écarts visuels, sonores et de production.
L'apparence est recréée avec les moyens du moteur, sans copier d'images de la
vidéo.

**Réalisation :** [script](../examples/scripts/p42-korobeiniki.js),
[partition](../public/examples/music/korobeiniki-piano.musicxml),
[image](images/p42/p42-korobeiniki-10s-1024x768.png) et
[vidéo path tracing 1024×768, 60 i/s, 16 échantillons, 10 s avec son](images/p42/p42-korobeiniki-10s-1024x768.mp4).
Le script s'ouvre en aperçu raster ; `MODE = "final"` puis les exports
décommentés produisent le rendu final, par segments de la plage `VIDEO`.

![Formes lumineuses violette (main droite) et verte (main gauche) sur la partition en relief](images/p42/p42-korobeiniki-10s-1024x768.png)

Choix retenus, validés au fil de la priorité :

- **Partition :** l'arrangement pour piano « Korobeiniki Tetris Theme Russian
  Folk Song » fourni (MuseScore, déclaré dans le domaine public), en entier :
  89 mesures, 1 023 notes jouées, environ 150 s.
- **Interprétation :** les notes sont celles de l'exécution, lues par
  l'itérateur de lecture d'OpenSheetMusicDisplay : reprises, fins
  alternatives, D.C./D.S./coda, changements de tempo, liaisons, point d'orgue
  (note doublée, au plus 3 s), arpèges roulés, notes d'agrément, ornements,
  transposition, mesures répétées. Les nuances de chaque portée (`<sound
  dynamics>`, nuances écrites, soufflets) donnent la `velocity` des notes.
- **Gravure vectorielle :** `scoreImage(…, { vector: true })` grave la
  partition en SVG, sans la limite de 8 192 pixels, et retourne les contours de
  chaque élément dans les coordonnées des notes. La primitive `Extrusion` les met
  en relief en encre noire satinée.
- **Papier :** Paper001 clair avec couleur, normale et rugosité (cartes 1K,
  CC0), éclairé en lumière rasante.
- **Formes lumineuses :** une par voix (main droite violette, main gauche
  verte) : tête sphérique émissive prolongée par un `Tube` de même rayon dont
  le matériau ne garde que les dernières fractions de seconde et l'affine vers
  l'arrière. Une `SphereLight` confondue avec la tête (`translateKeyframes`)
  éclaire le papier et projette des ombres. Les têtes des notes frappées
  s'allument de la couleur de leur voix.
- **Caméra :** elle vise le milieu des deux voix et recule selon leur écart,
  pour garder les deux portées dans le cadre ; la distance constante garde la
  mise au point de la profondeur de champ (`LensShader`).
- **Son :** timbre `piano` avec réverbération de salle déterministe, en
  lecture comme dans la vidéo exportée, au volume des nuances.
- **Rendu :** path tracing (résolutions `"1024x768"`, `"1280x720"`,
  `"1920x1080"` ou libres), débruitage de chaque image
  (`video(…, { denoise: true })`), tone mapping ACES. Les longs rendus se
  lancent sur l'application compilée (`npm run build:static`, puis
  `npm run script -- … --static dist`), qui affiche la progression en images
  et le temps restant. Le rendu vidéo peut être réparti par plages de temps,
  y compris sur la grille avec un téléphone Android
  ([RENDER_GRID.md](RENDER_GRID.md)) ; sur NVIDIA T500, 1024×768 à 16
  échantillons demande environ 5,3 s par image.

### Améliorations de l'impact visuel

Sept améliorations cumulatives, activées par `const STEPS = n;` dans le script
(0 : rendu de base). Chaque étape est illustrée par une vidéo path tracing de
5 s en 256 × 256 à 60 i/s avec le son (16 échantillons, 48 à l'étape 7).

| Étape | Effet | Vidéo |
|---|---|---|
| 0 | Rendu de base | ![étape 0](images/p42/p42-etape0.png) [vidéo](images/p42/p42-etape0.mp4) |
| 1 | Ambiance sombre : ciel froid faible, lumière chaude rasante, voix éclairant le papier | ![étape 1](images/p42/p42-etape1.png) [vidéo](images/p42/p42-etape1.mp4) |
| 2 | Impact : flash de la tête de note, onde lumineuse qui s'élargit, écrasement de la forme | ![étape 2](images/p42/p42-etape2.png) [vidéo](images/p42/p42-etape2.mp4) |
| 3 | Arcs selon l'intervalle et la durée, traînée de 0,8 s, flou de mouvement (obturateur ½ image, 4 sous-images) | ![étape 3](images/p42/p42-etape3.png) [vidéo](images/p42/p42-etape3.mp4) |
| 4 | Caméra : plus rasante, oscillation lente de ±10°, cadre resserré sur les notes longues, tremblement sur les basses, recul final | ![étape 4](images/p42/p42-etape4.png) [vidéo](images/p42/p42-etape4.mp4) |
| 5 | Nuances : la vélocité MusicXML règle flash, onde, écrasement et tremblement | ![étape 5](images/p42/p42-etape5.png) [vidéo](images/p42/p42-etape5.mp4) |
| 6 | Post-traitement : bloom large, vignettage, contraste, saturation, légère aberration chromatique | ![étape 6](images/p42/p42-etape6.png) [vidéo](images/p42/p42-etape6.mp4) |
| 7 | Qualité finale : 48 échantillons, 3 rebonds (1920 × 1080 dans le script) | ![étape 7](images/p42/p42-etape7.png) [vidéo](images/p42/p42-etape7.mp4) |

Évolutions du moteur apportées par la priorité : gravure vectorielle et
interprétation complète des partitions, primitives `Extrusion` et `Tube`,
`translateKeyframes` sur les lumières, `visibilityKeyframes` et
`scaleKeyframes`, timbre piano et réverbération, débruitage des vidéos,
résolutions libres, bloom du `LensShader`, progression des rendus vidéo et
worker Android de la grille de rendu.

Écarts restants avec la référence :

- pas de vidéo finale de toute la partition en haute qualité : en
  1920 × 1080 à 48 échantillons, 10 s demandent une dizaine d'heures sur un
  seul GPU ; les rendus publiés sont des extraits ;
- rendu SDR 8 bits au lieu de 4K HDR ;
- quelques échantillons débruités par image au lieu d'un rendu Cycles convergé ;
- flou de mouvement limité à 4 sous-images par image ;
- le post-traitement n'offre ni grain ni température de couleur : la teinte
  chaude/froide vient des lumières ;
- le path tracer compile les paramètres de matériau par objet (au plus
  environ 500 objets) : les têtes allumées ne sont créées que dans la plage
  rendue, d'où un rendu par segments ;
- la lumière portée par les voix reste discrète quand la caméra recule pour
  cadrer les deux portées.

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

**Korobeiniki :** [script](../examples/scripts/p41-korobeiniki.js),
[partition](../public/examples/music/korobeiniki.musicxml),
[image](images/p41/p41-korobeiniki.png) et
[animation d'environ 23,3 secondes avec son](images/p41/p41-korobeiniki.mp4).
La partition suit la mélodie traditionnelle russe en 4/4 à 144 BPM : les
quatre mesures d'ouverture sont suivies de la section suivante deux fois et
d'une reprise de deux mesures de cadence. Ces quatorze mesures complètes durent
environ 23,3 secondes ; l'export suit les mesures écrites et n'est pas tronqué
à une durée fixe.
Elle n'emploie pas l'arrangement sonore spécifique au jeu Tetris. La partition
MusicXML fournit les notes et leurs positions ; le script applique la texture Paper001
d'ambientCG au papier sombre (licence CC0) et dessine lui-même les lignes et les
notes. Les lignes de portée sont une encre sombre mate, comme dans la vidéo de
référence, plutôt que des cylindres métalliques émissifs. Elles restent très
fines et sont espacées quatre fois plus que dans la gravure originale. Les
têtes conservent l'échelle de la gravure sur les
deux axes du plan malgré cet étirement vertical : pleines pour les noires et les
croches, évidées pour les blanches ; hampes et drapeaux rendent les durées
reconnaissables. Avant leur frappe, les notes
restent noires et plastiques ; ensuite, elles deviennent très lumineuses et le
restent. La trace est un trait chaud à cœur blanc, renforcé par le bloom raster.
La caméra reste derrière la balle, près du papier, et vise la note suivante avec
un mouvement lissé.

![Extrait Korobeiniki sur papier sombre à portée encrée](images/p41/p41-korobeiniki.png)

### Démonstration initiale

- Importer une partition MusicXML comme source unique des notes et de leur
  représentation. Générer la partition sur un plan et associer chaque note à
  sa position. Limiter le premier périmètre aux notes, silences, accords et
  mesures simples ; documenter le sous-ensemble accepté (la priorité 42 l'a
  depuis étendu à toute la notation interprétée).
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

Réalisées par la [priorité 42](#priorité-42--reproduction-fidèle-de-la-visualisation-de-référence) :
import MIDI avec partition MusicXML (tempo, temps, durées et vélocités
appariés, avec diagnostics), interprétation complète de la notation (reprises,
sauts, changements de tempo, liaisons, point d'orgue, arpèges, agréments,
ornements, transposition, nuances), timbre `piano` avec réverbération et
caméra cadrant plusieurs voix.
## Priorité 39 : rendu distribué sur plusieurs machines (grille de rendu)

Le viewer répartit des plages indépendantes d'échantillons du path tracer
MaterialX entre serveurs authentifiés, puis assemble leurs contributions HDR
linéaires pondérées avant post-traitement. Les builds et scènes doivent être
compatibles ; les doublons et chevauchements sont refusés. Les ressources
doivent déjà être présentes dans un même build `dist` complet sur chaque machine.

L'UI configure la grille, importe les connexions, affiche les progrès par
serveur et télécharge l'image finale. Pause, reprise, annulation, sauvegarde
des lots dans IndexedDB et réattribution après panne sont disponibles.
Le [script d'installation](../scripts/install-render-grid.mjs) Windows/Linux
installe les dépendances manquantes, génère une configuration privée et des
lanceurs, puis vérifie localement GPU, authentification et build. Le proxy
HTTPS, les pilotes et le pare-feu restent à configurer séparément.
Procédure et limites : [RENDER_GRID.md](RENDER_GRID.md).

Conformément au scénario demandé, deux serveurs locaux ont effectivement
rendu sur **NVIDIA T500 et Intel Iris Xe** sous Windows. Le test réel couvre
l'UI, pause/reprise, annulation sans sortie finale, reprise sans nouveau
travail et arrêt du serveur Intel avec récupération par NVIDIA.
Le build statique, 200 tests Vitest et 7 tests Node ciblés ont réussi.

À 128×128 et 8 spp, l'erreur HDR relative face au même budget sur NVIDIA seul
est **0,0100 %**, sous le seuil de 2 %. Le temps distribué est **37,85 s**
contre **29,66 s** sur un GPU : aucun gain sur ce petit rendu.
Le parcours UI avec pause/reprise prend **44,15 s**, assemblage et préparation
du téléchargement compris. Les [mesures](images/p39/validation.json) ne sont
pas un benchmark de gros rendus. L'installation Linux, deux machines physiques
et le proxy public n'ont pas été testés.

L'[exemple](../examples/scripts/p39-grille-rendu.js), disponible dans le menu
Scripts, prépare une scène statique. Voici l'image assemblée par les deux GPU :

![Rendu assemblé de la grille bi-GPU](images/p39/p39-grille-rendu.png)

## Priorité 35 : étude d'un agent local de reconstruction de scène

L'[étude](RECONSTRUCTION_STUDY.md) propose une orchestration locale, des
contrats d'étapes et des garde-fous pour construire une scène éditable depuis
une image avec Copilot, sans confondre traitement local et inférence distante.
Elle expose les incertitudes, les prérequis et le consentement avant tout envoi.

Une scène aveugle fixe a été comparée à trois images synthétiques internes ;
les mesures, leurs limites et des seuils pour le futur prototype sont
documentés. Aucun modèle n'a été testé ni choisi dans cette étude, qui ne
fournit pas de reconstruction automatique. Les matériaux détaillés et la
vidéo restent des travaux ultérieurs.

L'[exemple](../examples/scripts/p35-reference-aveugle.js) est la scène aveugle
utilisée pour cette comparaison :

![Rendu de la scène aveugle de calibration](images/p35/p35-reference-aveugle.png)

## Priorité 33 : projets portables et sauvegarde des ressources

Les projets `.mxproject` version 2 incorporent les scènes scriptées, les
textures simples et les glTF locaux avec leurs fichiers utilisés. Les scènes
en ligne restent des références explicites, dont les dépendances transitives
doivent rester accessibles. Le dialogue présente les ressources et les
erreurs ; les projets version 1 restent lisibles. Les limites, notamment les
substitutions de textures et les ressources nécessaires à la réexécution des
scripts et au rendu distant, sont précisées dans [SCRIPTING.md](SCRIPTING.md#enregistrer-et-rouvrir-un-projet).

La restauration d'une scène texturée a été vérifiée entre contextes navigateur
isolés puis sur un téléphone Android physique : le projet créé sur ordinateur
a été transmis à l'entrée de fichier du téléphone par l'outil de test, rouvert
sans la texture d'origine et réenregistré. Le sélecteur de fichiers natif et
un transfert manuel ne sont pas couverts par ce test automatisé.

L'[exemple](../examples/scripts/p33-projet-portable.js) utilise une texture
incorporée lors de la sauvegarde du projet :

![Rendu de l'exemple de projet portable](images/p33/p33-projet-portable.png)

## Priorité 32 : suivi des tâches locales et distantes

La vue **Tâches**, accessible sur ordinateur et mobile, rassemble le rendu
interactif, les scripts locaux et distants et leurs sorties, les captures
turntable ainsi que les exports image, vidéo, scène, AOV et matériau. Elle
présente état, progression, résultat et commandes applicables. L'historique est
temporaire ; les aperçus internes, diagnostics et projets ne sont pas suivis.

La pause du rendu interactif conserve l'accumulation si la scène ne change pas ;
une relance la réinitialise. Les vidéos et turntables sont annulables mais ne
reprennent pas partiellement ; les captures et exports de matériaux et scènes
ne sont pas interruptibles. La pause du script s'applique à la prochaine
instruction et ne suspend pas une capture déjà lancée. La déconnexion interrompt
le flux distant et entraîne l'annulation côté serveur : la reprise après
reconnexion n'est pas disponible. Les fichiers déjà reçus restent téléchargés.
Les téléchargements sont signalés comme lancés et non comme terminés sur disque.
Les possibilités et limites détaillées figurent dans [SCRIPTING.md](SCRIPTING.md#suivi-des-tâches).

Les tests couvrent les transitions, erreurs, annulations, déconnexion, résultats
et commandes sur ordinateur et mobile émulé ; les événements du serveur distant
sont simulés. Aucun téléphone physique n'a été testé.

L'[exemple](../examples/scripts/p32-suivi-taches.js) produit un rendu, une image
et une vidéo, suivis dans la vue commune :

![Rendu de l'exemple de suivi des tâches](images/p32/p32-suivi-taches.png)

## Priorité 31 : parcours de rendu et d'export unifiés

Les parcours Projet, Créer, Rendre et Exporter sont accessibles sur ordinateur
et mobile. Le panneau Rendu réunit les moteurs raster, path tracing et Disney,
avec des préréglages Brouillon, Équilibré et Final modifiables ; les réglages
avancés restent accessibles et conservés lors des changements de moteur.

L'assistant regroupe les exports d'image, de vidéo et de scène,
indique les options et limites avant lancement et affiche progression, résultat
ou erreur. La vidéo MP4 ou WebM nécessite un codec compatible et ne prend pas
en charge Disney. La destination est le dossier de téléchargement du navigateur.
Le GLB ne conserve ni l'environnement ni les animations. Le dialogue Projet
regroupe l'ouverture et l'enregistrement sur ordinateur et mobile ; les projets
restent limités aux scènes de primitives scriptées sans textures ni dépendances
externes.

Les tests couvrent les réglages et les exports réels, y compris sur le build
statique et en émulation mobile. Aucun test sur téléphone physique n'a été
effectué. La priorité est validée par l'utilisateur.

L'[exemple](../examples/scripts/p31-rendu-export.js) produit une image, une
scène et une vidéo de caméra animée :

![Scène de l'exemple de rendu et d'export](images/p31/p31-rendu-export.png)

## Priorité 30bis : graphe de scène complet pour les scripts

Le graphe représente les constructeurs de scène et les commandes publiques,
conserve les références et l'ordre des instructions et synchronise ses
modifications avec le script, sans exécution automatique. Il permet d'ajouter,
supprimer et relier des nœuds, d'éditer leurs propriétés et d'organiser les
instructions, sur ordinateur et mobile.

Les constructions JavaScript non représentables, notamment les fonctions SDF,
restent conservées mais verrouillent l'édition graphique. Les ressources et
les contraintes dépendant de l'exécution ne sont pas toutes vérifiées à
l'import ; les nœuds incomplets sont signalés. Le brouillon, les scripts
enregistrés et les projets préservent les identifiants et la disposition ; les
exports `.js` et liens de partage transportent uniquement le code.

Les tests couvrent les familles de nœuds et de commandes, les conversions, la
persistance et les parcours desktop et mobile en navigateur émulé. Aucun test
sur téléphone physique n'a été effectué. La priorité est validée par l'utilisateur.

L'[exemple de scène](../examples/scripts/p30bis-graphe-scene.js) partage un
matériau entre plusieurs primitives :

![Scène du graphe étendu](images/p30bis/p30bis-graphe-scene.png)

## Priorité 30 : scripting tactile et édition guidée

Sur mobile, l'éditeur propose les vues Code, Paramètres, Graphe, Console et
Résultat, une barre de saisie et des commandes d'exécution, de pause, d'arrêt
et de sauvegarde. Les paramètres exposés sont modifiables sans réécrire le
code ; les graphes proposent une sélection et des formulaires tactiles.
Le brouillon est enregistré automatiquement et les erreurs permettent de
revenir à la ligne concernée.

Le graphe de scène reste un prototype à import limité ; son extension fait
l'objet de la priorité 30bis. Les parcours ont été testés sur ordinateur et
en navigateur émulant un mobile, y compris sur le build statique. Aucun test
automatisé sur téléphone physique n'a été effectué, faute d'appareil connecté.
La priorité est validée par l'utilisateur.

L'[exemple paramétrable](../examples/scripts/p30-atelier-tactile.js) expose la
couleur et la rugosité de la sphère :

![Sphère de l'atelier tactile](images/p30/p30-atelier-tactile.png)

## Priorité 29 : atelier adaptatif et pilotage du rendu

L'atelier propose sur ordinateur les dispositions Création, Matériaux,
Animation et Rendu, avec réinitialisation et panneaux ancrables ou détachables.
Sur mobile, la navigation Vue, Scène, Script et Rendu affiche un panneau à la
fois ; les réglages de caméra restent accessibles.

Les commandes proches de l'image indiquent l'état et la progression du rendu
interactif. La pause conserve l'accumulation tant qu'elle est valide ; l'arrêt
conserve l'image et la relance repart de zéro, avec confirmation si nécessaire.
Ces commandes ne pilotent pas les scripts ni les captures indépendantes.

La priorité est validée par l'utilisateur. Les parcours ont été testés sur
ordinateur et en viewport mobile, notamment sur le build statique ; aucun test
automatisé sur téléphone physique n'a été effectué, faute d'appareil connecté.

L'[exemple de rendu progressif](../examples/scripts/p29-atelier.js) illustre
l'atelier :

![Rendu progressif de l'atelier](images/p29/p29-atelier.png)

## Priorité 21 : création et rendu de poils et de cheveux

`HairSystem` génère, à graine fixe, des mèches en tubes triangulés depuis une
surface émettrice. Densité, longueur, épaisseur, orientation, peignage,
courbure, ondulation, regroupement et matériau sont scriptables et éditables
dans le graphe Scène. Le système est un maillage unique, plafonné à 5 000 mèches
et 240 000 triangles.

Les exemples du [pelage court](../examples/scripts/p21-short-fur.js) et de la
[coiffure](../examples/scripts/p21-coiffure.js) affichent leurs ombres en
raster et en path tracing ; leurs variantes déclaratives sont
[p21-fur-graph.js](../examples/scripts/p21-fur-graph.js) et
[p21-coiffure-graph.js](../examples/scripts/p21-coiffure-graph.js).

| Exemple | Raster | Path tracing |
|---|---|---|
| Pelage court | ![Pelage court en raster](images/p21/p21-short-fur/p21-short-fur-raster.png) | ![Pelage court en path tracing](images/p21/p21-short-fur/p21-short-fur-pathtracing.png) |
| Coiffure | ![Coiffure en raster](images/p21/p21-coiffure/p21-coiffure-raster.png) | ![Coiffure en path tracing](images/p21/p21-coiffure/p21-coiffure-pathtracing.png) |

Le forward raster emploie une carte de profondeur directionnelle pour les
opaques ; les lumières surfaciques seules, l'alpha, les volumes, les matériaux
transmissifs et le displacement ne projettent pas d'ombre. Les limites de
résolution et d'éclairage sont détaillées dans [HAIR_FUR.md](HAIR_FUR.md).
Le test navigateur vérifie la projection et la mise à jour des ombres après
déplacement de la fourrure et de la lumière.

## Priorité 26 : sélection, édition et mouvements de caméra

Les caméras USD peuvent être sélectionnées ; l'interface et l'API script
permettent les vues nommées, transitions, clés, lecture, arrêt et édition sur
timeline. Projection, champ de vision, cible, clipping et profondeur de champ
(path tracing MaterialX) sont réglables ; les changements caméra sont couverts
par undo/redo et les poses, vues, clés et lentilles sont conservées dans les
projets `.mxproject`. Le même état caméra est partagé par raster et path tracing.

Le script [p26-camera-motion.js](../examples/scripts/p26-camera-motion.js)
illustre deux vues, deux clés et l'export vidéo :
[p26-camera-motion.mp4](images/p26/p26-camera-motion.mp4). Les tests caméra
couvrent les paramètres, les limites de clipping, le changement de backend,
la profondeur de champ, la timeline et la persistance du projet.

## Priorité 28 : écarts avec l'implémentation officielle de MaterialX

Le [guide comparatif](MATERIALX_COMPATIBILITY.md) donne une référence officielle
épinglée (MaterialX 1.39.6), un inventaire et une matrice conditionnelle de 823
NodeDefs, les extensions du moteur, les limites par backend, les écarts sourcés
et des stratégies d'export illustrées par des exemples. MaterialXView officiel
a chargé et rendu `p28-standard.mtlx`.

Les sondes de rendu couvrent 555 variantes numériques dans chacun des backends
raster et path tracing : les 555 cas correspondent au calcul GPU isolé dans ce
scénario synthétique, sans différence ni erreur. La matrice conserve néanmoins
184 NodeDefs `unknown` par backend ; les essais ne prouvent pas l'équivalence
avec le renderer officiel, ni celle de textures, closures ou graphes arbitraires.
Les limites non vérifiées sont exposées comme telles plutôt que présentées
comme des capacités ou une conformité globale.

### Alignement sur MaterialX amont 1.39.6

Le Core et les workflows sont épinglés à l'amont officiel `670d0928`. Le fork
`MaterialX-rva` a été intégré sur `mx-upstream-1.39.6` (`a3aabb27`), en
conservant `viewer.js` ; les builds natif et JavaScript/WASM ont réussi. Le
moteur prend en charge les nouveaux espaces couleur et leur héritage, et
aligne `standard_surface.thin_walled` sur le nodegraph officiel. Le détail des
limites et des vérifications est dans le
[guide de compatibilité](MATERIALX_COMPATIBILITY.md).

La validation a passé 555/555 probes raster et path tracing, le typecheck,
886 tests ciblés, le build statique, dix goldens GPU path tracing et quatre
scénarios PT Android. Les huit références P17 ont été actualisées après les
évolutions du transport volumique et des closures, sans élargir les tolérances.

## Surfaces implicites SDF définies par script

`Sdf` reçoit une fonction JavaScript de distance signée et des bornes locales
explicites. Les scripts définissent les primitives, fractales et opérateurs
qu'ils souhaitent composer, sans dépendre d'une liste de formes codée dans le
moteur. L'extraction CPU par marching tetrahedra génère un maillage indexé avec
normales et UV ; raster et path tracing le rendent ensuite avec les mêmes
matériaux MaterialX que les autres objets. USD enregistre le maillage et les
bornes ; le script `.mxproject` conserve la fonction qui permet de le reconstruire.

La résolution est bornée à 12–96 intervalles sur le plus grand axe ; une
extraction est refusée au-delà de 1 000 000 d'échantillons ou 250 000
triangles. Cette approche évite un backend de ray marching dédié, au prix
d'une surface polygonisée dont le détail dépend de la résolution.

L'exemple [sdf-studio.js](../examples/scripts/sdf-studio.js) définit une union
lisse, une soustraction lisse et un Mandelbulb dans le script, puis génère un
rendu par backend :

| Raster | Path tracing |
|---|---|
| ![Surfaces SDF en raster](images/sdf/sdf-studio-raster.png) | ![Surfaces SDF en path tracing](images/sdf/sdf-studio-pathtracing.png) |

## Rendu NPR / toon par ImageShader

`ImageShader` applique un mode cel-shading par quantification de luminance et
des contours écran détectés au contraste de couleur. Le même post-traitement
fonctionne après les rendus raster et path tracing MaterialX ; il stylise
l'image finale, sans modifier les BSDF ou le transport lumineux. Les contours
ne s'appuient pas sur les normales ou la profondeur et peuvent suivre les
détails contrastés des textures et de l'éclairage.

L'exemple [npr-toon.js](../examples/scripts/npr-toon.js) génère une image par
backend. Les paramètres et limites sont décrits dans
[SCRIPT_REFERENCE.md](SCRIPT_REFERENCE.md#shaders-denvironnement-et-dimage).

| Raster | Path tracing |
|---|---|
| ![Rendu NPR/toon raster](images/npr/npr-toon-raster.png) | ![Rendu NPR/toon path tracing](images/npr/npr-toon-pathtracing.png) |

## Priorité 20 : systèmes de particules animés

`ParticleSystem` crée un système scriptable à géométrie instanciée et matériau
MaterialX partagé. L'émission continue ou par impulsion, la graine, la durée
de vie, la boîte d'émission, les vitesses, la gravité, le vent, la turbulence,
la taille et les collisions sont configurables. Les préréglages `waterfall`,
`mist`, `sparks`, `rain` et `snow` facilitent leur création. Les traînées
utilisent les positions antérieures du même occupant.

La simulation est exécutée sur GPU aux instants de la timeline. Les positions
sont relues pour actualiser les instances et les structures des deux backends ;
le path tracing réévalue le système aux sous-instants de l'obturateur. Il n'y
a pas d'objectif de cadence d'affichage. Les collisions concernent un plan
horizontal et une sphère statique ; les points et sprites GPU natifs et les
collisions sur maillage arbitraire ne sont pas implémentés. Les limites
complètes sont dans la [référence](SCRIPT_REFERENCE.md#systèmes-de-particules).

Les scripts sont disponibles dans le menu Scripts :

- [Cascade et embruns](../examples/scripts/p20-waterfall.js) :
  [vidéo raster](images/p20/p20-waterfall-raster.mp4),
  [vidéo path tracing avec obturateur](images/p20/p20-waterfall-pathtracing.mp4).
- [Gerbe d'étincelles](../examples/scripts/p20-sparks.js) :
  [vidéo raster](images/p20/p20-sparks-raster.mp4),
  [vidéo path tracing avec obturateur](images/p20/p20-sparks-pathtracing.mp4).

Les tests [GPU](../tests/playwright/particle-compute.spec.ts),
[viewer et obturateur](../tests/playwright/particle-viewer.spec.ts) et
[vidéos](../tests/playwright/particle-video.spec.ts) vérifient les scénarios
réels ; les résultats dépendent du navigateur et de l'adaptateur utilisés.

![Cascade et embruns](images/p20/p20-waterfall.png)

![Gerbe d'étincelles](images/p20/p20-sparks.png)

## Priorité 18 : déformation volumique de surfaces complexes

Les primitives, surfaces complexes et maillages USDA statiques importés acceptent
une pile non destructive et partageable de déformeurs : courbure, torsion,
effilement, cisaillement, vague, vent, sphérisation, treillis de Bézier et
champs MaterialX ou NanoVDB. Les champs peuvent intégrer un écoulement sur
plusieurs pas. Les paramètres et le temps sont animables ; le viewer réévalue
les piles compatibles sur GPU et recalcule les normales et tangentes ainsi que
les structures de rendu. La timeline permet la lecture, la pause et la sélection
du temps. Le path tracing peut accumuler des instants de l'obturateur pour le
flou de mouvement. L'export USD conserve la géométrie et ses échantillons
temporels ainsi que les paramètres `engine:` des déformeurs.

L'exemple [p18-deformers.js](../examples/scripts/p18-deformers.js) est
accessible dans le menu Scripts. Les animations sont fournies sous forme de
vidéos et d'USD :

- [Drapeau](../examples/scripts/p18-animated-wind.js) :
  [raster](images/p18/p18-animated-wind.mp4),
  [flou path tracing](images/p18/p18-animated-wind-blur.mp4),
  [USD](images/p18/p18-animated-wind.usda).
- [Ruban](../examples/scripts/p18-animated-ribbon.js) :
  [raster](images/p18/p18-animated-ribbon.mp4),
  [flou path tracing](images/p18/p18-animated-ribbon-blur.mp4),
  [USD](images/p18/p18-animated-ribbon.usda).
- [Treillis sur maillage importé](../examples/scripts/p18-imported-lattice.js) :
  [raster](images/p18/p18-imported-lattice.mp4),
  [flou path tracing](images/p18/p18-imported-lattice-blur.mp4),
  [USD](images/p18/p18-imported-lattice.usda).
- [Champ MaterialX](../examples/scripts/p18-materialx-field.js) :
  [vidéo](images/p18/p18-materialx-field.mp4), [USD](images/p18/p18-materialx-field.usda).
- [Champ NanoVDB](../examples/scripts/p18-nanovdb-field.js) :
  [vidéo](images/p18/p18-nanovdb-field.mp4), [USD](images/p18/p18-nanovdb-field.usda).

Les positions GPU sont relues sur CPU pour recalculer les flux et actualiser les
structures de rendu. Les USD sans positions de base ou avec callback `deform`
utilisent les échantillons précuits. Une grille NanoVDB indisponible ou trop
volumineuse déclenche un avertissement et le recours aux échantillons USD ;
Vec3d est converti en flottants 32 bits pour le GPU. L'import de maillage est
limité aux couches USDA statiques explicites, sans import des transformations,
matériaux et attributs USD complexes.

`node scripts/bench-p18.mjs` vérifie les calculs GPU et les changements d'image
des trois scènes, hors écran et dans la timeline Chrome headless. À titre
indicatif, sur NVIDIA Turing à 512 × 512, les images du canvas capturées sur
huit secondes étaient en moyenne à 55,3, 59,3 et 56,4 images/s pour le drapeau,
le ruban et le treillis. Cette mesure dépend du matériel et de la charge ; elle
ne constitue ni une cadence imposée ni une mesure d'affichage sur un écran physique.

![Ruban tordu et sphère déformée par treillis](images/p18/p18-deformers.png)

## Priorité 23 : paramètres de shaders déclarés par script

`expose(nœud, "entrée", "libellé"?)` déclare une entrée littérale modifiable
dans l'onglet **Paramètres**. Les types et valeurs sont conservés et seuls les
paramètres déclarés sont affichés. Leur modification actualise les shaders
concernés sans réexécuter le script, y compris les matériaux, les volumes, la
dispersion et les shaders d'environnement, de post-traitement, d'AOV et de
filtre de lumière.

L'exemple [p23-shader-parameters.js](../examples/scripts/p23-shader-parameters.js),
accessible dans le menu Scripts, expose un matériau de surface et un shader d'image.
La [référence](SCRIPT_REFERENCE.md#variantes-usd-et-paramètres-de-matériau)
précise le cycle de vie des contrôles et les limites de réapplication.

![Paramètres de surface et de post-traitement](images/p23/p23-shader-parameters.png)

## Priorité 1 : rendu progressif intelligent

Faire de l'accumulation path tracing un processus pilotable par une cible de
qualité plutôt que par un nombre fixe d'échantillons.

- Estimation du bruit résiduel et de la convergence par zone.
- Échantillonnage adaptatif avec priorité aux pixels les plus bruités.
- Arrêt automatique à une cible de convergence ou à un budget de temps.
- Affichage du nombre d'échantillons, du débit, du temps estimé et de la variance.
- Denoising progressif spatial, puis éventuellement temporel.
- AOV albédo, normales, profondeur, émission, transmission et variance.
- Comparaison déterministe du rendu brut et du rendu débruité.

**Première étape implémentée :** le path tracer estime l'intervalle de confiance
relatif à 95 % de la luminance, réduit les mesures dans une grille de 8 × 8
zones et affiche une carte de convergence dans le viewer. La mesure commence à
8 samples par pixel et est recalculée environ tous les 8 balayages, en pleine résolution.
Elle est informative uniquement : elle ne modifie ni l'ordre d'échantillonnage
ni l'arrêt du rendu.

**Deuxième étape implémentée :** la case « Echantillonnage adaptatif » du backend
Path tracing MaterialX active un mode optionnel, désactivé par défaut. Après au
moins 64 samples effectifs par pixel, les pixels dont l'incertitude estimée est
inférieure ou égale à la cible de bruit (5 % par défaut, désormais configurable)
sont calculés une fois tous les 8 balayages. Les pixels encore bruités restent
calculés à chaque balayage. Les sondes sont décalées entre pixels et peuvent
réactiver un pixel après un événement lumineux rare.

La séquence aléatoire et le jitter utilisent alors le nombre de samples propre
au pixel ; les balayages sautés ne consomment pas de samples. Le mode uniforme
de référence est conservé. Changer de mode relance l'accumulation ; la prévisualisation
basse résolution reste uniforme. Le compteur affiche des **balayages**, et non
des spp identiques partout, lorsque l'adaptatif est actif. La carte continue
d'utiliser les comptes et moments effectivement accumulés par pixel.

Cette première version évite du travail par retour anticipé dans le shader :
elle ne compacte pas les files GPU et ne garantit pas de gain de temps sur
toutes les scènes. Une scène très bruitée peut rester échantillonnée partout.
La décision porte sur la luminance de la radiance accumulée, pas sur la
chrominance ni la variance du fond recomposé aux contours. Le seuil statistique
n'est pas une garantie d'erreur : l'arrêt intermittent dépend des échantillons
observés, peut introduire un biais de sélection et manquer des événements rares
malgré les sondes régulières.

**Troisième étape implémentée :** le backend Path tracing MaterialX propose deux
limites optionnelles, désactivées par défaut :

- « Arret automatique (convergence) » exige que tous les pixels soient mesurables
  et sous la cible configurable, après au moins 64 balayages pleine résolution.
  Trois mesures distinctes consécutives doivent satisfaire cette condition.
  Un pixel encore bruité, une zone incomplète ou une erreur de lecture GPU
  interrompt cette série. Cet arrêt reste fondé sur une estimation de luminance,
  avec les limites statistiques décrites ci-dessus.
- « Budget actif (secondes) » limite le temps cumulé des lots GPU pleine
  résolution terminés. La valeur 0 signifie illimité. Le temps de compilation,
  de prévisualisation, de pause, d'inactivité entre lots et de débruitage CPU
  n'est pas compté. Ce n'est pas un chronométrage GPU précis : la durée inclut
  la soumission et l'attente de fin du lot. L'arrêt intervient à la fin d'un
  lot, donc le budget peut être dépassé de la durée d'un lot.

La première limite atteinte arrête l'accumulation sans modifier la pause manuelle.
Le temps actif et le motif sont affichés ; exposition et tonemapping restent
utilisables. « Relancer le rendu » remet à zéro l'image, le chronomètre et les
mesures, puis reprend le rendu. Changer les limites conserve l'accumulation et
le temps déjà écoulé ; désactiver la limite atteinte permet de continuer.
Une nouvelle scène, une modification de caméra ou de transport, un changement
de résolution ou de mode adaptatif réinitialise également la progression.
Les limites ne s'appliquent ni au raster ni au backend Disney et sont conservées
lors d'une récupération du périphérique WebGPU.

La cible de bruit relative se règle de 0,5 % à 25 % (5 % par défaut). Le même
seuil pilote l'échantillonnage adaptatif, la réduction des mesures, l'arrêt de
convergence et l'estimation du temps restant. Le modifier conserve les samples
et le temps actif, mais remet à zéro la série de confirmation et relance la
mesure par zone sur l'accumulation pleine résolution existante, même en pause.

**Quatrième étape implémentée :** le viewer affiche le débit moyen depuis la
dernière remise à zéro, en spp/s uniformes ou en balayages/s adaptatifs. Ce débit
utilise les balayages complets et le temps actif des lots terminés : ce n'est ni
le nombre de rayons/s, ni un débit de samples effectifs en mode adaptatif.
Le budget restant est affiché séparément, borné à zéro ; un budget nul reste
présenté comme illimité. Les pauses et périodes d'inactivité ne le font pas diminuer.

Après une mesure complète à au moins 64 spp uniformes, le temps actif restant
vers la cible de bruit configurée est extrapolé avec la loi en `1/sqrt(N)`, à partir
du pire pixel mesuré et du débit moyen. Cette projection reste informative même
si l'arrêt automatique est désactivé ; elle exclut les trois mesures de
confirmation et ne prédit pas le temps mural. Une valeur nulle indique que la
cible de bruit est estimée atteinte, pas que l'arrêt automatique est confirmé.
Des événements rares ou une évolution de la variance peuvent invalider la projection.
En mode adaptatif, l'estimation de convergence est explicitement indisponible :
les balayages ne correspondent plus à un nombre uniforme de samples.

Le bruit RMS des zones et le bruit maximal sont affichés à partir de la dernière
mesure complète. En mode uniforme, la variance normalisée moyenne est reconstruite
par `RMS^2 * N / 1.96^2` : c'est la variance de luminance divisée par
`max(abs(luminance), 0.01)^2`, pas une variance HDR absolue. Cette reconstruction
est indisponible en adaptatif, faute de comptes par pixel dans la réduction CPU.
Une mesure incomplète ou une erreur de lecture GPU n'alimente pas ces estimations.
Tous les indicateurs suivent les remises à zéro existantes, sans lecture GPU supplémentaire.

L'exposition et le choix du tonemapping (linéaire, Reinhard ou ACES Filmic) s'appliquent à
l'affichage des trois backends, y compris en pause ou après arrêt automatique,
sans réinitialiser les échantillons accumulés. Une image débruitée mise en cache
est invalidée puis recalculée avec les nouveaux réglages d'affichage.

**Cinquième étape implémentée :** le sélecteur d'affichage du Path tracing
MaterialX propose « Rendu final », « Albedo diffus », « Normales (monde) »,
« Profondeur », « Variance de luminance », « Émission primaire » et
« Transmission matériau ». Changer entre rendu final et variance conserve les
samples. Sélectionner un guide réinitialise l'accumulation ; en pause, il faut
la reprendre. Seul le guide choisi est stocké ; les limites configurées sont
conservées.
Les AOV sont bruts : ni exposition, ni tonemapping, ni débruitage. Le rendu final
retrouve ses réglages et son éventuelle image débruitée ; aucun débruitage
supplémentaire n'est lancé tant qu'une vue AOV est sélectionnée.

Les guides sont moyennés sur les mêmes rayons primaires que la radiance, après
le test d'opacité, sans tirage aléatoire ni intersection supplémentaire. L'albédo
est celui des lobes diffus de la closure évaluée (textures incluses), avec encodage
sRGB pour l'affichage : un matériau purement spéculaire apparaît noir. Les normales
de shading, orientées vers le rayon incident, sont exprimées en espace monde,
renormalisées puis remappées de [-1, 1] à [0, 1]. La profondeur est la distance
depuis l'origine du rayon primaire, en unités de scène ; le gris vaut `1/(1+d)`.
Les valeurs sont conditionnées aux impacts de surface : le fond et les volumes
sans surface primaire sont noirs. Ce ne sont pas des passes après réfraction.

La variance est la variance HDR absolue de luminance des samples, `M2/(N-1)`,
et non celle de la moyenne ni la mesure relative de convergence. Elle utilise
le compte effectif du pixel, même en adaptatif ; l'affichage en gris `V/(1+V)`
compresse la dynamique, et le magenta signale moins de deux samples. Les tuiles non encore calculées reprennent les AOV de la prévisualisation basse
résolution. Ces vues ne sont pas proposées en raster ni dans le backend Disney.
L'émission primaire est la valeur EDF du matériau au premier impact accepté,
moyennée sur tous les rayons (les rayons sans surface contribuent zéro). Elle
ne comprend ni l'émission rencontrée aux rebonds indirects ni les sources
analytiques/environnementales ; l'affichage compresse les valeurs HDR par
`E/(1+E)` puis les encode en sRGB. L'AOV de transmission additionne les teintes
pondérées des lobes `translucent` et `dielectric_transmission`, puis clampe à
[0, 1] et encode en sRGB. Il ne comprend ni atténuation Fresnel ni radiance
réfractée. Le viewer n'accumule que l'AOV sélectionné : un vec4 par pixel, soit
16 octets/pixel en plus du préfixe radiance/moments de 32 octets. Beauté et
variance n'allouent pas ce sidecar ; le buffer fait alors 32 octets/pixel,
contre 48 pour une vue AOV. La prévisualisation basse résolution utilise le
même format à un quart du nombre de pixels, soit environ 40 octets par pixel
de sortie en beauté/variance et 60 en vue AOV pour les deux buffers réunis.
Changer d'AOV réinitialise l'accumulation pour éviter de mélanger des guides ;
passer d'une vue AOV à beauté/variance copie le préfixe radiance/moments et
libère le sidecar. Les buffers suivent les remises à zéro et redimensionnements
existants, sans nouvelle liaison storage ni changement du format de référence.
L'AOV sélectionné peut être exporté à la demande en PNG 8 bits, tel qu'affiché,
ou en PFM flottant 32 bits sans transformation d'affichage. Le PFM est
monochrome pour la variance et RGB pour les autres vues ; les lignes suivent
l'ordre bas-vers-haut du format. Les guides conditionnés aux impacts sont
moyennés par leur couverture, tandis que l'émission reste moyennée sur tous les
rayons. Les pixels non encore échantillonnés et la variance calculée avec moins
de deux samples sont marqués NaN. Le fichier reflète la résolution courante du
path tracer, qui peut être inférieure à la résolution finale pendant la
prévisualisation. La lecture GPU pour l'export est temporaire et n'ajoute pas de
buffer persistant.

Le débruiteur spatial actuel reste inchangé. Le débruitage guidé et temporel
est différé afin de ne pas augmenter les buffers GPU persistants sans décision
explicite sur le compromis mémoire et temps de calcul.

La comparaison brute/débruitée est accessible en vue « Rendu final » lorsque le
débruiteur est activé et l'accumulation en pause. Le viewer recalcule alors le
débruitage depuis l'image figée et affiche le brut à gauche, le résultat
débruité à droite. Les deux côtés correspondent ainsi à la même accumulation ;
la comparaison disparaît à la reprise ou à toute modification de caméra,
résolution, exposition, tonemapping ou paramètres de rendu. Aucun buffer GPU
persistant supplémentaire n'est nécessaire.

La compilation des modules WGSL indépendants est lancée par lots concurrents,
avec un maximum de quatre tâches, et les pipelines GPU utilisent les API
asynchrones quand elles sont disponibles. La génération du code WGSL reste
synchrone sur le thread principal, mais le viewer cède l'exécution entre les
générations d'un lot ; cette approche n'utilise pas de Web Worker.

**Critère d'aboutissement :** le viewer peut atteindre une qualité cible sans
réglage manuel du nombre de samples, tout en exposant une mesure reproductible
de la convergence.

## Priorité 2 : API de bibliothèque réutilisable

Séparer le moteur du viewer ImGui afin de pouvoir l'intégrer dans d'autres
applications.

**Première étape implémentée :** le point d'entrée TypeScript
[`src/engine.ts`](../src/engine.ts) charge une scène USD et pilote les backends
du moteur sur un canvas WebGPU, sans démarrer ImGui.

```ts
import { MaterialXEngine } from './src/engine.ts';

const engine = await MaterialXEngine.create(canvas);
await engine.loadUsd(sceneUrl);
await engine.render({
  backend: 'pathtracing',
  targetNoise: 0.05,
});

// Quand le rendu n'est plus nécessaire :
engine.dispose();
```

`render()` applique la configuration sans attendre une image ni la convergence ;
`onStatus` permet de suivre le rendu. En path tracing MaterialX, `targetNoise`
active l'arrêt automatique ; sans cible explicite le rendu reste progressif.
Le moteur configure le canvas et, par défaut, possède son périphérique WebGPU.
Si un périphérique est fourni, `dispose()` le laisse au code appelant.
L'[exemple minimal](../examples/engine/index.html) est accessible à
`/examples/engine/` avec `npm run dev`. Ce point d'entrée est utilisable
depuis les sources Vite ; aucun paquet autonome n'est encore publié.

**Deuxième étape implémentée :** `engine.objects` liste les objets rendus et leur
chemin de prim USD. `engine.setMaterial()` remplace le matériau d'un objet sans
réécrire le fichier de scène. Sans deuxième argument, la méthode restaure
l'affectation d'origine.

```ts
await engine.setMaterial('/World/Triangle', { url: './orange.mtlx' });
await engine.setMaterial('/World/Triangle'); // Restaurer le matériau USD
```

Les URL relatives sont résolues par rapport à la page hôte. Si
`engine.isCompiledScene` vaut `true`, fournir aussi `compiledUrl`, l'URL du
manifeste `material.json` compatible avec la scène. L'exemple minimal permet
d'appliquer puis de restaurer un matériau dans une scène source.

**Troisième étape implémentée :** `createHeadless()` permet de capturer un
rendu raster sans canvas, ImGui ni boucle d'animation. `capture()` déclenche
le rendu puis renvoie les pixels `RGBA8` après tonemapping, de haut en bas,
sans octets de remplissage entre les lignes.

```ts
const engine = await MaterialXEngine.createHeadless({ width: 640, height: 480 });
try {
  await engine.loadUsd(sceneUrl);
  const { width, height, rgba } = await engine.capture();
  // Passer les pixels à un encodeur ou les comparer à une image de référence.
} finally {
  engine.dispose();
}
```

**Quatrième étape implémentée :** remplacer `capture()` par
`capture({ backend: 'pathtracing', samples: 16 })` pour lancer le path tracing
MaterialX hors écran. Chaque appel repart de zéro et calcule le nombre demandé
d'échantillons par pixel à pleine résolution, sans aperçu, convergence
automatique, échantillonnage adaptatif ni débruitage. Les lots GPU sont bornés
et l'image n'est résolue qu'après le dernier balayage. `capture()` sans option
reste en raster.

Ces captures sont prévues pour un navigateur compatible WebGPU, y compris sans
fenêtre visible si le runner donne accès à WebGPU. L'API ne fournit pas de
runtime Node.js, d'encodeur PNG ni de capture Disney.

**Cinquième étape :** `npm run test:headless-capture` vérifie dans Chrome les
captures raster et path tracing du triangle USD source, sans canvas. Le test
contrôle le format RGBA8 à une largeur non alignée, distingue le triangle du
fond et compare les captures entre elles sur le même périphérique, sans image
de référence propre à un GPU. Il nécessite Node.js 22 ou plus, Chrome et les
assets MaterialX (`MX_CORE_DIR`, `MX_LIB_ROOT`).

Le workflow GitHub Actions lance le raster sur Linux avec SwiftShader
(`MX_CAPTURE_RASTER_ONLY=1`) et échoue si aucun adaptateur WebGPU n'est
disponible. Le test complet a réussi sous Windows ; sous Linux avec
SwiftShader, la première capture path tracing n'a pas terminé dans le délai
de six minutes. L'exécution sur le runner GitHub Actions reste à confirmer.

**Sixième étape :** l'application hôte peut choisir où servir les fichiers
d'exécution via `runtimeAssets`, avec `create()` ou `createHeadless()` :

```ts
const engine = await MaterialXEngine.createHeadless({
  width: 640,
  height: 480,
  runtimeAssets: {
    materialxCore: '/engine-assets/core/',
    materialxLibraries: '/engine-assets/libraries/',
    openUsd: '/engine-assets/openusd/',
  },
});
```

Le premier répertoire contient `JsMaterialXCore.js` et son WASM ; le deuxième
contient l'arborescence standard MaterialX ; le troisième contient `index.js`
et les fichiers associés aux bindings OpenUSD. OpenUSD n'est chargé qu'à la
rencontre d'une couche binaire et nécessite toujours l'isolation inter-origines
(COOP/COEP). Les chemins relatifs utilisent l'URL de base de la page ; les
champs omis conservent les emplacements du viewer. Si les fichiers sont servis
depuis une autre origine, celle-ci doit autoriser leur chargement par CORS.

**Septième étape :** le moteur peut être installé comme paquet npm local.
Depuis le dépôt, générer l'archive :

```powershell
npm run build:engine-package
npm pack .\build-engine
```

Installer le `.tgz` produit avec `npm install <chemin-vers-le-tgz>` dans
l'application hôte, puis utiliser le point d'entrée public :

```ts
import { MaterialXEngine } from 'materialx-webgpu-engine';
```

Le paquet fournit un module ESM pour navigateur et ses déclarations
TypeScript, sans ImGui, scènes de démonstration ni fichiers d'exécution
MaterialX/OpenUSD. L'application hôte sert ces fichiers et indique leurs URL
via `runtimeAssets`. Le paquet reste privé ; cette étape ne publie rien.

`npm run test:engine-package` installe l'archive dans une application
TypeScript temporaire, vérifie ses types, compile l'application avec Vite
et valide une capture raster WebGPU dans Chrome depuis les URL de l'hôte.
Le test nécessite Node.js 22 ou plus, Chrome et les assets MaterialX
(`MX_CORE_DIR`, `MX_LIB_ROOT`).

Avec `MX_CAPTURE_PATH_TRACING=1`, ce même test vérifie aussi le path tracing
du paquet installé : il capture le triangle à 1, 2, puis de nouveau à 1
échantillon par pixel. Les deux captures à 1 échantillon doivent être
identiques octet pour octet ; celle à 2 doit différer. Le test du paquet reste
en raster par défaut. Les deux modes ont été vérifiés dans Chrome sous
Windows ; le workflow Linux n'exécute pas le path tracing.

Cette première version ne garantit pas encore l'équivalence pour des graphes
dépendant de la position ou des normales propres à chaque géométrie ; les autres
reliquats sont listés dans [ROADMAP_NEXT.md](ROADMAP_NEXT.md#priorité-13-baking-et-export--reliquats).

Les travaux restants sont suivis dans [ROADMAP_NEXT.md](ROADMAP_NEXT.md).

**Huitième étape :** le contrat public est stabilisé en version 0.1.0. Les
signatures des deux points d'entrée et tous les types qu'elles atteignent sont
figés dans [engine-api.md](engine-api.md), généré par `npm run api:engine` à
l'aide du compilateur TypeScript. `npm test` et le workflow GitHub échouent si
l'API change sans mise à jour du rapport, et indiquent la première ligne
modifiée. [ENGINE_API.md](ENGINE_API.md) décrit les garanties d'exécution, les
règles de compatibilité des versions 0.x et le journal du paquet.

**Neuvième étape :** l'adaptateur `<materialx-viewer>`, exporté par
`materialx-webgpu-engine/element`, intègre le moteur dans une application
existante sans framework. Ses attributs pilotent la scène, le moteur et la
taille ; ses événements remplacent les callbacks ; `setMaterial()` et les
changements d'attributs sont exécutés dans l'ordre. `npm run
test:engine-package` le vérifie depuis le paquet installé, dans Chrome. Les
adaptateurs React et Three.js n'ont pas été retenus.

**Dixième étape :** les exemples couvrent l'élément dans une page
([element.html](../examples/engine/element.html)) et le rendu automatisé.
`npm run render:engine` rend une scène et des variantes de matériaux en PNG,
en raster ou en path tracing, uniquement via `createHeadless()` et `capture()`.

**Onzième étape :** la capture raster headless est confirmée sur le runner
GitHub Actions : Ubuntu 24.04, Chrome 157 et SwiftShader, test réussi sans
saut. Le path tracing est intégré au workflow
[engine-pathtracing.yml](../.github/workflows/engine-pathtracing.yml). Ce
workflow s'exécute sur un runner auto-hébergé portant le label `webgpu`. Il se
lance à la demande, ou à chaque push et pull request si la variable de dépôt
`WEBGPU_RUNNER` vaut `true`. Il vérifie les captures headless et le paquet
installé en path tracing, puis publie en artefact les rendus de
`render:engine`. La publication du paquet dans un registre n'est pas souhaitée
pour l'instant : il reste privé.

**Critère d'aboutissement atteint :** une application extérieure peut charger
une scène et effectuer un rendu raster ou path tracing avec le paquet installé,
sans dépendre du code interne du viewer.

## Priorité 3 : éditeur de matériaux MaterialX

Étendre l'édition de paramètres actuelle vers un véritable atelier MaterialX
dans le navigateur :

**Première étape :** dans **Matériaux → Graphe du matériau**, le viewer affiche
le graphe de surface résolu de l'objet sélectionné. Les terminaux et les entrées
connectées permettent de naviguer entre les nœuds. Les types et les valeurs
résolues sont consultables sans relancer la compilation. Si le graphe n'est pas
fourni, par exemple pour une scène uniquement précompilée, le panneau l'indique.

**Deuxième étape :** le bouton **Voir le graphe**, à côté du rendu, ouvre
un diagramme défilable de l'objet sélectionné. Les nœuds sont disposés
des entrées vers les sorties ; sélectionner un nœud met ses liens en
surbrillance et affiche ses entrées. Le diagramme reste en lecture seule.

**Troisième étape :** les nœuds du diagramme sont déplaçables à la souris
ou avec les flèches du clavier. Les liens suivent le déplacement et le bouton
**Réinitialiser la disposition** restaure le placement automatique. La
disposition est conservée à la réouverture tant que le même graphe est chargé ;
elle ne modifie pas le matériau et n'est pas enregistrée dans le fichier USD.

**Quatrième étape :** le diagramme permet de modifier les entrées numériques
et booléennes déjà éditables dans le viewer. **Appliquer les valeurs** met à
jour l'aperçu via le même mécanisme que le panneau de paramètres ; les entrées
connectées restent en lecture seule. Les changements ne sont pas sauvegardés
dans les fichiers source.

**Cinquième étape :** sur une entrée littérale éditable de surface, **Insérer
un Constant** crée et connecte un nœud de même type (`float` ou `color3`)
en conservant la valeur courante. Sur ce nœud, **Revenir à une valeur
littérale** retire le nœud et réinjecte sa valeur dans l'entrée. Cette
première opération de topologie est limitée aux entrées pilotées par un
uniforme, hors entrées à unité ou espace colorimétrique explicites. Le
viewer recompile sans relire l'USD ; le document source n'est pas modifié.

**Sixième étape :** **Exporter .mtlx** télécharge un nouveau document MaterialX
avec les valeurs déjà appliquées et les connexions du graphe résolu. Ce premier
export couvre `standard_surface` et `open_pbr_surface` avec des entrées
littérales ou alimentées par des nœuds `constant` (`float` et `color3`). Il
utilise la bibliothèque standard MaterialX et ne réécrit pas le document source.
Un message explique le refus pour les graphes hors de ce périmètre, par exemple
les shaders USD, les textures, le déplacement et les volumes.

**Septième étape :** le même export accepte aussi certaines variantes
standard de `add`, `multiply`, `clamp`, `mix` et `noise2d` (`float` et
`color3`), ainsi que `checkerboard` (`color3`) et `texcoord` (`vector2`).
Les connexions et les nœuds partagés sont conservés sans fichier de texture.
Les variantes non prises en charge et les définitions personnalisées restent
refusées.

**Huitième étape :** **Exporter .mtlx** produit automatiquement un ZIP
lorsque le graphe utilise des nœuds `image` statiques (`float` ou `color3`).
Décompresser l'archive, puis ouvrir le `.mtlx` : les fichiers originaux sont
dans `textures/` et les chemins du document sont relatifs. Les images statiques
partagées sont dédupliquées. L'export est refusé si une image HTTP(S) est
inaccessible ou si le total des textures dépasse 64 Mio. Les graphes sans image
téléchargent toujours un `.mtlx` seul. L'extension aux UDIM et aux séquences est
décrite plus loin ; les sources locales temporaires restent non prises en charge.

**Neuvième étape :** le diagramme affiche les diagnostics de résolution
à côté des entrées du nœud de surface : entrée ignorée car absente du NodeDef,
interface introuvable avec repli sur la valeur par défaut, ou connexion vers
un nœud manquant ou non pris en charge. Ces indications ne changent pas le rendu.

**Dixième étape :** le bouton **Bibliothèque de matériaux**, à côté du rendu,
ouvre le catalogue existant. La recherche combine des mots du nom et du dossier,
sans distinction de casse ou d'accent. L'étoile marque un matériau comme favori ;
le filtre **Favoris uniquement** peut être combiné avec la recherche. Les
favoris sont conservés dans le navigateur. Choisir un résultat applique le
matériau à l'objet sélectionné, comme depuis le sélecteur ImGui.

**Onzième étape :** un Constant créé dans le diagramme peut aussi être
connecté à d'autres entrées littérales éditables de la surface. Les entrées
doivent accepter le même type et la plage de valeurs du Constant. Modifier
le Constant met à jour toutes ses connexions ; retirer un lien secondaire
restaure la valeur précédente de l'entrée. Le Constant ne peut être retiré
qu'après ses liens secondaires.

**Douzième étape :** dans **Voir le graphe**, deux emplacements **A** et **B**
permettent de mémoriser puis de réafficher le matériau appliqué à l'objet
sélectionné, valeurs et connexions comprises. **Afficher A/B** remplace l'état
actif sans changer la caméra ; fermer le diagramme permet de voir le rendu
en entier. Les variantes sont propres à l'objet et ne sont conservées qu'en
mémoire, jusqu'au rechargement de la scène.

**Treizième étape :** une fois les deux variantes enregistrées, **Différences
A/B** affiche les nœuds ajoutés ou retirés et présente les valeurs et
connexions modifiées dans deux colonnes. Cette comparaison du graphe résolu
ne bascule pas le matériau actif et ne relance pas le rendu.

**Quatorzième étape :** **Exporter A** et **Exporter B** téléchargent
directement la variante enregistrée sans l'appliquer à l'objet. Le suffixe
`_A` ou `_B` distingue les fichiers. Les règles habituelles s'appliquent :
`.mtlx` seul ou ZIP avec textures. L'export est durable, mais ne recharge
pas automatiquement les emplacements A/B dans le viewer.

**Quinzième étape :** avec le moteur Disney sélectionné, **Voir le graphe**
affiche les approximations ou le motif de refus de conversion du matériau
de l'objet sélectionné. Le diagnostic utilise le même convertisseur que le
rendu, sans compiler de pipeline ni charger de textures. Il est recalculé
après les modifications appliquées et ne valide pas la scène entière.

**Seizième étape :** l'export du matériau courant et des variantes A/B
conserve aussi les nœuds de calcul standard `subtract`, `divide`, `absval`,
`min` et `max` en `float` ou `color3`, y compris les variantes couleur/scalaires
prévues par la bibliothèque standard. Les connexions sont conservées dans le
document `.mtlx` : les calculs ne sont pas remplacés par des constantes.

**Dix-septième étape :** après avoir enregistré A et B, **Comparer les rendus
A/B** génère deux aperçus côte à côte, en raster ou en path tracing avec un
nombre fixe d'échantillons par pixel pour chaque variante (de 1 à 64).
Les captures hors écran reprennent le cadrage de la scène, à une résolution
limitée à 256 pixels sur le plus grand côté. Elles ne changent ni le matériau
actif ni le moteur du viewer. Fermer le graphe annule la comparaison.

**Dix-huitième étape :** l'export conserve les transformations UV standard
`place2d` et `rotate2d`. Dans un ZIP texturé, les images conservent leurs
connexions aux transformations (y compris les nœuds partagés) et les
paramètres de placement et de rotation restent éditables dans le `.mtlx`.

**Dix-neuvième étape :** **Remplacer le lien** redirige une connexion
secondaire créée dans le diagramme vers un autre Constant compatible, en
une seule opération. **Retirer le lien** rétablit toujours la valeur
littérale qui précédait la toute première connexion. Les connexions
primaires et celles du graphe source ne sont pas modifiées par cette commande.

**Vingtième étape :** **Insérer un Multiply** remplace une valeur scalaire
éditable compatible par sa multiplication avec un facteur initial de `1`.
Le facteur s'édite dans `in2`, entre `0` et `1`. **Revenir à une valeur
littérale** supprime le nœud et conserve le produit. Le nœud reste
exportable en `.mtlx` tant qu'il est connecté.

**Vingt-et-unième étape :** **Insérer un Multiply** est aussi proposé sur
les entrées `color3` compatibles. Le même facteur scalaire multiplie R, V
et B. Le `.mtlx` conserve le nœud standard `ND_multiply_color3FA` et le
retrait du nœud conserve le résultat sous forme de littéral `color3`.

**Vingt-deuxième étape :** modifier `in2` met à jour les uniformes des
pipelines raster et path tracing MaterialX déjà prêts, sans les recompiler.
L'accumulation repart pour le nouveau matériau. Disney prépare à nouveau
ses données matériau au prochain rendu Disney, sans reconstruire le raster.
L'insertion et le retrait du Multiply restent des modifications de topologie.

**Vingt-troisième étape :** **Insérer un Add** est proposé sur les entrées
`float` compatibles dont les deux bornes sont connues. Le décalage `in2`
démarre à `0` et peut être négatif ou positif dans les limites de l'entrée
de surface. Son édition réutilise les uniformes des pipelines MaterialX ;
le `.mtlx` conserve le nœud standard `ND_add_float` et son retrait conserve
la somme sous forme de littéral.

**Vingt-quatrième étape :** si un matériau ne précise pas une borne pour
**Add**, le diagramme reprend la borne correspondante du NodeDef MaterialX.
Une borne écrite sur l'entrée reste prioritaire. Cela rend **Add** disponible,
par exemple, sur une rugosité standard dont le NodeDef fixe la plage à
`[0, 1]`, sans modifier les règles des autres commandes d'édition.

**Vingt-cinquième étape :** **Insérer un Min** plafonne une entrée `float`
compatible ; **Insérer un Max** lui donne un plancher. Le seuil `in2` démarre
à la borne haute pour Min et à la borne basse pour Max : l'insertion ne
change pas la valeur rendue. Le seuil s'édite dans la plage du matériau ou
du NodeDef, sans recompiler les pipelines MaterialX déjà prêts. L'export
`.mtlx` conserve le nœud standard ; son retrait conserve la valeur calculée.

**Vingt-sixième étape :** une sortie d'un nœud arithmétique ajouté par
l'éditeur (Multiply, Add, Subtract, Divide, Power, Min ou Max) peut être reliée à une
autre entrée de surface littérale compatible, comme un Constant. Les liens secondaires
peuvent être remplacés ou retirés ; le retrait restaure le littéral d'origine.
Les plages de sortie sont vérifiées avant de proposer un lien afin de ne pas
élargir silencieusement les valeurs permises par l'entrée destinataire.

**Vingt-septième étape :** **Insérer un Subtract** est proposé sur les entrées
`float` compatibles dont les bornes sont finies. Le décalage `in2` démarre à
`0` et ses limites garantissent que la différence reste dans la plage de
l'entrée. Les uniformes existants sont réutilisés ; l'export `.mtlx` conserve
`ND_subtract_float` et le retrait conserve le résultat calculé.

**Vingt-huitième étape :** **Insérer un Divide** est proposé sur les entrées
`float` compatibles dont la plage est finie et non négative. Le facteur
`in2` démarre à `1` et reste strictement positif ; sa plage garantit un
quotient compris entre la valeur initiale et la borne haute de l'entrée.
L'export `.mtlx` conserve `ND_divide_float` et le retrait conserve le quotient.

**Vingt-neuvième étape :** **Insérer un Power** est proposé sur les entrées
`float` positives à bornes finies, lorsque l'exposant peut varier sans
dépassement de la borne haute. Il démarre à `1`, préserve donc la valeur
initiale, et ses limites excluent les résultats hors plage. L'export `.mtlx`
conserve `ND_power_float` ; le retrait conserve la puissance calculée.

**Trentième étape :** **Add** et **Subtract** fonctionnent aussi sur les
entrées `color3` dont chaque composante possède des limites finies. Un unique
décalage scalaire est borné par l'intersection des plages R, V et B ; les
limites `uimin/uimax` vectorielles des NodeDefs `color3` sont conservées lors
de la résolution. L'export utilise `ND_add_color3FA` ou
`ND_subtract_color3FA`, et le retrait conserve les trois composantes calculées.

**Trente-et-unième étape :** **Min** et **Max** s'appliquent aussi aux entrées
`color3`. Leur seuil scalaire initial est neutre pour les trois composantes ;
ses bornes communes empêchent le plafonnement ou le plancher de sortir une
composante de sa plage déclarée. L'export conserve les NodeDefs
`ND_min_color3FA` et `ND_max_color3FA`.

**Trente-deuxième étape :** l'éditeur ajoute depuis un port tout NodeDef des
bibliothèques MaterialX chargées, quel que soit son type, et ne propose que
les sorties de type identique au port choisi. Il peut aussi relier une sortie
existante, refuse les cycles et restaure la source précédente au débranchement.
Les entrées numériques du nouveau nœud restent éditables et l'export conserve
le NodeDef et les sorties nommées. Les catégories sans lowering WGSL sont
signalées dans la liste et sur chaque nœud atteignable du graphe ; leur
contribution peut être remplacée par une valeur neutre au rendu. Les entrées
littérales non numériques sont éditables ; les chemins `filename` restent en
lecture seule jusqu'au rechargement des assets. Les opérations ajoutées
précédemment, dont **Mix**, restent disponibles par ce même catalogue au lieu
d'ajouter un parcours dédié. La disposition active est mémorisée localement par
objet et matériau ; les variantes A/B utilisent aussi des emplacements de
disposition distincts.

**Trente-troisième étape :** les snapshots A/B sont mémorisés dans le stockage
local du navigateur, par scène, objet et emplacement. Ils sont restaurés à la
demande après rechargement de la scène, graphes, valeurs et paramètres compris ;
les ressources GPU ne sont pas persistées et sont recompilées à la restauration.

**Trente-quatrième étape :** le NodeDef standard `randomcolor` est évalué par
WGSL, avec son seed, ses plages de teinte/saturation/luminosité et le hash du
bruit cellulaire MaterialX. Les entrées `float` et `integer` sont prises en
charge ; le nœud n'est plus signalé comme non pris en charge dans le catalogue.

**Trente-cinquième étape :** le NodeDef standard `grid` produit le motif UV
régulier ou décalé, avec tiling, offset et épaisseur des lignes. Le calcul suit
le nodegraph MaterialX et son résultat est aussi évalué par la référence CPU.

**Trente-sixième étape :** le NodeDef standard `crosshatch` génère ses deux
diagonales, avec tiling, offset, épaisseur et décalage des rangées. Le calcul
reproduit la distance aux segments du nodegraph MaterialX et est couvert par la
référence CPU.

**Trente-septième étape :** le NodeDef standard `tiledcircles` génère le motif
régulier ou décalé, avec contrôle du diamètre, du tiling et de l'offset. Le
lowering reproduit les trois cercles du motif décalé ainsi que le motif régulier
du nodegraph MaterialX ; l'évaluation CPU est couverte par les tests.

**Trente-huitième étape :** le NodeDef standard `tiledcloverleafs` génère le
motif de trèfles régulier ou décalé, avec contrôle de la taille, du tiling et de
l'offset. Les formes sont évaluées comme l'union des quatre cercles du
nodegraph MaterialX, y compris dans les trois cellules du motif décalé.

**Trente-neuvième étape :** les NodeDefs `hexagon` et `tiledhexagons` sont
évalués selon le nodegraph MaterialX, y compris son motif régulier et ses trois
cellules décalées. Le lowering WGSL partage la primitive hexagonale ; les tests
couvrent aussi la référence CPU.

**Quarantième étape :** les primitives `line`, `circle` et `cloverleaf` sont
prises en charge dans les graphes de surface et évaluées en WGSL et sur CPU.
Le trèfle partagé corrige l'échelle de `tiledcloverleafs` ; `crosshatch` inclut
la frontière de ses lignes. Un segment dégénéré est traité comme un point.

**Quarante-et-unième étape :** les rampes `ramplr`, `ramptb` et `ramp4` ainsi
que `checkerboard` sont évalués sur CPU et reconnus dans les graphes de
surface. Leurs lowerings WGSL existants restent partagés entre les variantes
scalaires, vectorielles et colorées correspondantes.

**Quarante-deuxième étape :** les opérations `absval`, `fract`, `floor`, `ceil`
et `modulo` sont reconnues dans les graphes de surface. Les variantes entières
de `floor` et `ceil` produisent une valeur entière WGSL ; `modulo` accepte aussi
les arguments positionnels de l'IR. `fract` utilise `x - floor(x)` pour éviter
une erreur de pliage de constantes négatives observée sur WebGPU.

**Quarante-troisième étape :** les nœuds de composition `over`, `in`, `out`,
`mask`, `matte` et `disjointover` prennent en charge les couleurs RGBA et le
paramètre `mix` selon les formules MaterialX. `inside` et `outside` appliquent
un masque scalaire aux valeurs `float`, `color3` et `color4`. Ces opérations
sont évaluées sur CPU et en WGSL et reconnues dans les graphes de surface.

**Quarante-quatrième étape :** les réductions `mincomponent` et `maxcomponent`
prennent en charge les vecteurs de 2 à 4 composantes et les couleurs à 3 ou
4 composantes ; leur sortie est scalaire. `trianglewave` reproduit le nodegraph
standard, avec une période de 1 et un maximum de 0,5 (malgré le commentaire
MaterialX indiquant 1).
Ces nœuds sont évalués sur CPU et en WGSL et reconnus dans les graphes.

**Quarante-cinquième étape :** les dix transformations de couleur explicites
`cmlib` vers Rec.709 linéaire sont prises en charge pour `color3` et `color4`,
sur CPU et en WGSL : gamma Rec.709, ACEScg/AP1, sRGB, Adobe RGB et Display P3.
Les conversions conservent l'alpha et les valeurs hors gamut prévues par les
nodegraphs MaterialX. Elles ne modifient pas le décodage automatique des textures :
ajouter une conversion sRGB explicite après une texture déjà décodée la décodera
une seconde fois.

**Quarante-sixième étape :** les opérations `creatematrix`, `determinant`,
`transpose`, `invertmatrix` et `transformmatrix` prennent en charge les matrices
33 et 44 sur CPU et en WGSL. Les vecteurs-colonnes suivent l'ordre MaterialX ;
la création depuis des colonnes `vector3` remplit la quatrième coordonnée
homogène selon le NodeDef. Les transformations couvrent les coordonnées 2D
homogènes et les vecteurs 3D/4D. Les entrées non connectées utilisent les
identités des NodeDefs, et les catégories sont reconnues par les diagnostics
des graphes de surface.

**Quarante-septième étape :** le nœud `bump` réévalue son entrée de hauteur
aux texels voisins dans le path tracer compute, puis transforme la normale
obtenue avec la normale, la tangente et la bitangente du matériau. Les
diagnostics de graphes de surface reconnaissent aussi `bump`, `heighttonormal`,
`ramp`, `ramp_gradient`, `luminance` et `viewdirection`.

**Quarante-huitième étape :** `hextilednormalmap` échantillonne les trois
tuiles hexagonales, réoriente les normales tangentes de chaque tuile avant leur
fusion, respecte `flip_g` et applique `strength` avec la normale, la tangente
et la bitangente du matériau. Le lowering réutilise le graphe IR partagé des
images hexagonales et reste évaluable sur CPU, en raster et dans le path tracer.

**Quarante-neuvième étape :** les opérations de composition `premult`,
`unpremult`, `plus`, `minus`, `difference`, `screen`, `overlay`, `burn` et
`dodge` sont reconnues dans les graphes de surface et évaluables sur CPU et en
WGSL. `overlay` sélectionne sa formule selon le fond ; `burn` et `dodge`
retournent zéro pour les composantes dont le dénominateur est inférieur à
`1e-8`, même lorsque `mix` ne vaut pas 1, conformément à l'implémentation
GLSL MaterialX. Pour `unpremult`, un alpha nul laisse la couleur inchangée,
comme indiqué par le NodeDef.

**Cinquantième étape :** les ajustements `hsvadjust`, `saturate`, `contrast` et
`colorcorrect` sont évaluables sur CPU et en WGSL et reconnus dans les graphes
de surface. `colorcorrect` applique la saturation par luminance avant gamma,
lift, gain, contraste et exposition, conformément au nodegraph MaterialX.
Les conversions RGB/HSV gèrent aussi les couleurs à quatre composantes et les
teintes négatives ; `luminance` respecte ses coefficients et conserve l'alpha.

**Cinquante-et-unième étape :** les bruits cellulaires `cellnoise2d` et
`cellnoise3d` utilisent le hash entier de MaterialX sur CPU et en WGSL, à la
place de l'approximation précédente : leur résultat change donc pour les
graphes existants. `randomfloat` prend en charge les NodeDefs à entrée flottante
et entière, leurs bornes et leur seed ; la variante flottante multiplie
l'entrée par 4096 avant le hash, contrairement à la variante entière.
`randomcolor` partage ce hash et accepte également les arguments positionnels.

**Cinquante-deuxième étape :** la catégorie des textures 2D prend en charge
`latlongimage` pour les graphes de surface, en raster et dans le path tracer.
La direction et la rotation, éventuellement connectées, produisent les
coordonnées du nodegraph MaterialX ; l'image utilise un adressage périodique
en U, miroir en V et un filtrage linéaire hors UDIM. Les UDIM et les registres
de textures et samplers utilisent les chemins existants. Un nom de fichier vide
utilise la couleur `default` ; un nom dynamique non résolu produit un avertissement. Comme pour
les autres images du moteur, un fichier nommé mais introuvable ne garantit pas
encore l'utilisation de cette couleur. `triplanarprojection` est traité à la
soixante-quatorzième étape.

**Cinquante-troisième étape :** le nœud procédural 2D `flake2d` expose les
quatre sorties MaterialX : identifiant, valeur aléatoire, présence et normale
du flocon. Son évaluation CPU et WGSL utilise le même voisinage cellulaire et
les mêmes paramètres `size`, `roughness`, `coverage` et repère de surface que
la bibliothèque MaterialX. La taille doit être non nulle. Chaque sortie
connectée recalcule actuellement le motif ; ce nœud peut donc être coûteux.
La variante `flake3d` est traitée à la soixante-treizième étape.

**Cinquante-quatrième étape :** le lowering reconnaît `blur` et reproduit le
nodegraph de la bibliothèque standard MaterialX, qui est actuellement un
pass-through documenté plutôt qu'un flou effectif. Un `size` non nul ou
dynamique déclenche un avertissement explicite ; l'implémentation ne prétend
donc pas fournir la convolution gaussienne décrite par le NodeDef.

**Cinquante-cinquième étape :** les opérations mathématiques `crossproduct`
et `distance` sont acceptées dans les graphes de surface. Elles réutilisent
leurs lowerings WGSL et CPU existants et des tests vérifient le produit vectoriel
et la distance euclidienne sur des vecteurs 3D.

**Cinquante-sixième étape :** le nœud mathématique `round` est accepté pour les
sorties flottantes et vectorielles ainsi que pour la variante entière du NodeDef.
Cette dernière convertit explicitement le résultat arrondi en `i32` dans le WGSL,
comme dans les implémentations MaterialX.

**Cinquante-septième étape :** les six opérations trigonométriques `sin`, `cos`,
`tan`, `asin`, `acos` et `atan2` sont reconnues dans les graphes de surface.
Les lowerings CPU et WGSL existants traitent les scalaires et vecteurs en radians ;
les entrées omises reprennent les valeurs du NodeDef chargé. Pour `atan2`, l'ordre
des entrées est `iny`, puis `inx`, y compris pour les appels IR positionnels.

**Cinquante-huitième étape :** les opérations booléennes `and`, `or`, `xor` et
`not` sont reconnues dans les graphes de surface. Les arguments nommés et
positionnels sont évalués de la même façon sur CPU et en WGSL, avec `false`
comme valeur d'entrée par défaut selon les NodeDefs MaterialX.

**Cinquante-neuvième étape :** les comparaisons `ifequal`, `ifgreater`,
`ifgreatereq` et le sélecteur `switch` sont reconnus dans les graphes de
surface. Les comparaisons à sortie booléenne et les branches matricielles sont
prises en charge sur CPU et en WGSL. `switch` suit les dix entrées du nodegraph
MaterialX : une entrée omise vaut zéro, les indices négatifs sélectionnent
`in1` et un sélecteur supérieur ou égal à 10 retourne zéro. Ce comportement
remplace l'ancien écrêtage sur la dernière entrée fournie.

**Soixantième étape :** les opérations vectorielles `dotproduct`, `magnitude`,
`normalize`, `reflect` et `refract` sont reconnues dans les graphes de surface
et évaluées sur CPU et en WGSL. Réflexion et réfraction utilisent la normale
de surface par défaut et le rapport `ior` du nodegraph MaterialX ; la réflexion
totale interne renvoie un vecteur nul. Pour une entrée nulle, `normalize`
renvoie explicitement zéro sur CPU et GPU, au lieu de dépendre d'un résultat
GLSL indéfini.

**Soixante-et-unième étape :** les ajustements `smoothstep` et `remap` sont
reconnus dans les graphes de surface et acceptent des arguments IR nommés ou
positionnels. Les bornes scalaires peuvent s'appliquer à chaque composante.
Pour `smoothstep`, la borne haute est prioritaire lorsque les bornes sont égales
ou inversées ; pour `remap`, des bornes d'entrée égales renvoient `outlow`
plutôt que le résultat indéfini de la division GLSL. L'évaluation CPU de `mix`
respecte désormais les poids vectoriels composante par composante, comme WGSL.

**Soixante-deuxième étape :** les opérations `power`, `safepower`, `sqrt`,
`ln` et `exp` sont reconnues dans les graphes de surface. Les exposants
scalaires des variantes vectorielles sont diffusés aussi pour les appels IR
positionnels, et `safepower` conserve le signe de sa base. Comme auparavant,
`ln` retourne zéro pour une entrée non positive ; les entrées hors domaine de
`sqrt` ou `power` ne sont pas garanties identiques entre CPU et GPU.

**Soixante-troisième étape :** les opérations de canaux `combine2/3/4`,
`separate2/3/4` et `extract` sont utilisables dans les graphes de surface.
`combine2` assemble aussi les entrées vectorielles des variantes à quatre
composantes, et `combine4` accepte les arguments IR positionnels. `extract`
restitue une colonne entière pour les matrices 3 × 3 et 4 × 4 ; `separate`
respecte les valeurs par défaut déclarées et signale les sorties invalides.
Les indices d'extraction doivent rester dans les bornes : le GPU ne garantit
pas de résultat hors limites et l'évaluation CPU signale les indices matriciels
invalides. Un nœud personnalisé `swizzle` reste non pris en charge et est
signalé comme tel, indépendamment des swizzles internes du compilateur ; la
bibliothèque standard chargée ne définit pas de NodeDef `swizzle`.

**Soixante-quatrième étape :** les masques procéduraux `splitlr` et `splittb`
sont évaluables sur CPU et en WGSL, avec des entrées nommées ou positionnelles,
des coordonnées UV connectées ou géométriques et des sorties scalaires,
vectorielles ou colorées. À l'égalité avec `center`, le moteur choisit la
valeur droite ou haute. Contrairement à l'implémentation GLSL MaterialX utilisant
les dérivées, les deux moteurs de rendu conservent une frontière abrupte sans
antialiasing analytique ; cette approximation déclenche un avertissement.

**Soixante-cinquième étape :** les transformations `place2d`, `rotate2d` et
`rotate3d` sont reconnues dans les graphes de surface et évaluables sur CPU et
en WGSL. `place2d` prend en charge les arguments positionnels et les deux ordres
MaterialX ; un ordre négatif utilise SRT et un ordre supérieur à 1 renvoie zéro,
comme le sélecteur du nodegraph. Sans coordonnée fournie, sa valeur par défaut
est `(0, 0)` plutôt que l'UV géométrique. `rotate3d` utilise l'axe Y par défaut
et le sens de rotation MaterialX corrigé : cela modifie aussi les bruits 3D
unifiés utilisant ce calcul. Les échelles nulles et les axes de rotation nuls
ne garantissent pas de résultat défini.

**Soixante-sixième étape :** `range` utilise l'ordre positionnel des NodeDefs
MaterialX : entrée, bornes d'entrée, gamma, bornes de sortie, puis `doclamp`.
Avec un gamma positif, des bornes d'entrée égales renvoient la borne basse de
sortie, composante par composante, comme pour le `remap` du moteur. Si
`doclamp` est actif et les bornes de sortie inversées, le moteur les ordonne
avant écrêtage. Pour `clamp`, des bornes inversées restent indéfinies sur GPU.
Les cas de gamma nul ou négatif ne garantissent pas un résultat défini.

**Soixante-septième étape :** les modifications de topologie du graphe
MaterialX, y compris les connexions et les variantes A/B, ne relisent plus l'USD.
En raster, seuls les shaders, pipelines et liaisons du matériau modifié sont
préparés ; la géométrie, les autres matériaux et les textures inchangées sont
conservés. Les deux qualités raster déjà préparées sont mises à jour. Leurs
pipelines inutilisés sont conservés pour les retours arrière, dans la limite de
16 par qualité, en plus des pipelines actifs. Une erreur de préparation conserve
l'ancien graphe et les anciennes ressources ; une édition devenue obsolète à
cause d'une modification concurrente est rejetée.

En path tracing MaterialX, la géométrie et les variantes de matériaux inchangés
sont réutilisées, mais le shader commun est réassemblé et recompilé. L'accumulation
repart de zéro ; une capture en cours est annulée. La compilation GPU est
différée jusqu'au prochain rendu : si elle échoue, l'édition reste appliquée et
l'erreur est affichée ; revenir à un graphe valide permet de relancer le rendu.
Le backend Disney reconstruit ses données au prochain rendu. Les graphes de
déplacement et de volume sont également réévalués : une modification du
déplacement, ou la présence d'un volume, conserve la reconstruction complète des
ressources depuis la géométrie source, sans rechargement USD.

**Soixante-huitième étape :** le graphe affiche un aperçu du matériau sur
l'objet sélectionné ou sur un shaderball, en raster ou en path tracing MaterialX
(de 1 à 64 échantillons par pixel). L'aperçu rapide raster est de 64 × 64 pixels ;
le path tracing reste en 256 × 256. L'image est actualisée
à l'ouverture, après application des valeurs ou modification du graphe, et lors
du changement de support ou de moteur. Les captures isolent le matériau et la
géométrie, reprennent l'éclairage, l'exposition et la direction de vue, et
n'interrompent pas le viewer principal. Les demandes sont sérialisées : seule
la plus récente est affichée ; fermer le graphe annule l'aperçu en cours, même
si une compilation GPU déjà lancée peut encore se terminer.

Le déplacement est recuit avant le cadrage. Pour une ancienne scène compilée
sans ressources éditables, l'objet conserve sa géométrie déjà déplacée et le
shaderball utilise le déplacement extrait du graphe ; si la texture nécessaire
est absente du paquet, l'erreur est affichée. La classification raster des
matériaux `UsdPreviewSurface` opaques a aussi été corrigée : ils écrivent de
nouveau la profondeur au lieu d'être traités comme transparents.

**Soixante-neuvième étape :** l'export du matériau courant ou des variantes A/B
préserve les paramètres et connexions des textures, y compris les interfaces
résolues et les noms fournis par des nœuds `constant`. Le ZIP contient les
fichiers originaux et conserve les substitutions `<UDIM>`, `{frame}`,
`{0Nframe}` et les jetons `[nom]` résolus dans le document. Les tuiles UDIM
éparses proviennent de l'inventaire de la scène ou des métadonnées de la scène
compilée, sans sonder de tuiles au hasard. Les mêmes règles s'appliquent aux
différentes images d'une projection triplanaire.

Une séquence nécessite un `framerange` entier et fini, par exemple `1-24` ;
les fichiers inclus correspondent aux numéros de cette plage. `frameoffset`
et `frameendaction` restent éditables et ne décalent pas l'inventaire.
L'archive contient les valeurs courantes des jetons : les modifier ensuite peut
nécessiter d'y ajouter les textures correspondantes. Les NodeDefs personnalisés
restent des références et doivent être disponibles dans l'application cible.

L'export est refusé explicitement si un nom dynamique ou un jeton n'est pas
résolu, si une plage est absente ou invalide, si une tuile ou une image
inventoriée est inaccessible, ou si les fichiers originaux ne sont pas
disponibles. Il est limité à 10 000 fichiers et 64 Mio de textures.

**Soixante-dixième étape :** les conversions numériques `convert` de la
catégorie standard des canaux utilisent le type et la valeur par défaut de
l'entrée du NodeDef, même lorsque celle-ci est omise. Les conversions depuis
un booléen produisent maintenant un WGSL valide ; vers un booléen, le CPU
normalise aussi les entiers non nuls à `true`. L'optimisation conserve ces
résultats. Les conversions vers `surfaceshader` appartiennent à une autre
catégorie et ne sont pas incluses dans cette étape.

**Soixante-et-onzième étape :** les opérations mathématiques `sign` et
`invert` sont reconnues dans les graphes de surface. Les variantes scalaires,
vectorielles et colorées sont évaluées sur CPU et en WGSL, y compris les
variantes `invert` à montant scalaire. Les valeurs par défaut et les arguments
IR nommés ou positionnels sont pris en charge.

**Soixante-douzième étape :** les nœuds de surface `transformpoint`,
`transformvector` et `transformnormal` convertissent entre `object`/`model`
et `world`, sur CPU et en WGSL, en raster et en path tracing MaterialX. Les
matrices sont propres à chaque instance, y compris pour l'opacité. La
translation affecte les points mais pas les vecteurs ; les normales utilisent
la transposée inverse et sont renormalisées. Les espaces égaux ou vides
conservent la valeur d'entrée, avec normalisation pour les normales. Un espace
inconnu ou dynamique déclenche un avertissement et un repli identité ; une
matrice singulière ou dont l'inverse ne tient pas en flottants GPU est refusée
si son inverse est nécessaire.

Lorsqu'ils alimentent une transformation, les nœuds `position`, `normal`,
`tangent` et `bitangent` respectent `object`/`model` et `world`, y compris au
travers de nœuds intermédiaires. Leur espace par défaut est `object`. Les
attributs locaux sont interpolés avant transformation ; le repère tangent utilise
son orientation et, en l'absence de tangente, une base calculée depuis la
normale. Seul l'indice de tangente 0 est pris en charge. Un espace géométrique
inconnu ou dynamique et un autre indice de tangente déclenchent un avertissement.
Les nœuds géométriques hors des entrées de transformation conservent leur
comportement historique en espace monde ; les normales monde utilisées ailleurs
restent approximatives sous échelle non uniforme.

Le path tracer partage les attributs locaux par géométrie entre les instances et
les récupère aussi sur un cache de géométrie préparée. Dès qu'un matériau en a
besoin, ils ajoutent trois indices par triangle de la scène et onze flottants par
sommet concerné partagé, plus un sommet factice, dans le buffer UV existant ;
les limites de taille des buffers GPU continuent de s'appliquer. Un déplacement
doit être cuit avant cette étape, comme le fait le viewer ; le prépass GPU non
cuit est explicitement refusé pour ces matériaux. Les coefficients de volume qui nécessitent les
attributs ou matrices d'instance restent non pris en charge et sont refusés.

Les paquets compilés antérieurs à la première version des transformations qui
contiennent ces nœuds doivent être réexportés. Ceux de la première version
doivent également l'être si une transformation dépend d'un nœud géométrique.
Les autres anciens paquets restent chargeables.

**Soixante-treizième étape :** le nœud `flake3d` expose les mêmes quatre sorties
et utilise le même calcul CPU et WGSL que `flake2d`, avec une position 3D en
espace objet par défaut. Une position et un repère de surface peuvent aussi
être fournis explicitement. Les coordonnées objet sont conservées pour les
instances en raster et en path tracing, y compris avec un cache de géométrie
préparée. Comme pour `flake2d`, une taille nulle ou non finie est invalide et
chaque sortie connectée recalcule le motif. Une position d'interface non résolue
ou une propriété géométrique par défaut inconnue produit un avertissement et un
repli explicite.

Dans un volume, les sorties scalaires exigent une position explicite ou un
défaut de position en espace monde ; `flakenormal` exige aussi un repère
normal, tangent et bitangent fourni explicitement. Le path tracer refuse les
matériaux nécessitant la position objet si leur déplacement n'est pas encore
cuit. Les anciens paquets de scène ou de matériau contenant `flake3d` doivent
être réexportés ; les autres restent compatibles selon les règles précédentes.

**Soixante-quatorzième étape :** `triplanarprojection` prend en charge les six
types MaterialX scalaires, couleurs et vecteurs en raster et en path tracing.
Les trois images et leurs coordonnées projetées suivent `upaxis`, la normale
et le mélange `blend` du nodegraph MaterialX. Position et normale utilisent
l'espace objet par défaut, y compris pour les instances ; elles peuvent aussi
être connectées ou fournies explicitement. Les textures ordinaires et UDIM
réutilisent les registres et samplers du moteur ; une image sans nom ou une
tuile UDIM absente utilise `default`. Comme pour les autres images, un fichier
ordinaire nommé mais introuvable ne garantit pas encore ce repli.

Les noms dynamiques, les séquences ou tokens non résolus et les couches
d'image non prises en charge produisent des avertissements. Le filtrage
`cubic` est approximé par `linear` avec avertissement ; une normale nulle
produit des poids indéfinis et est signalée lorsqu'elle est connue. Les volumes
refusent les attributs d'instance et le baking des textures ; un déplacement
doit être cuit avant le path tracing lorsque la projection utilise des
attributs objet. Les anciens paquets contenant `triplanarprojection` doivent
être réexportés ; les paquets version 3 contenant seulement `flake3d` restent
compatibles.

**Soixante-quinzième étape :** `worleynoise2d` et `worleynoise3d` prennent en
charge les sorties `float`, `vector2` et `vector3`, les styles distance et
solide et le paramètre `jitter`, sur CPU et en WGSL. Comme la bibliothèque
MaterialX, le calcul examine respectivement 9 et 27 cellules, y compris pour
un `jitter` supérieur à 1. Le défaut 2D utilise `UV0` ; le défaut 3D utilise la
position objet propre à chaque instance. Les coordonnées explicites ou
connectées sont prises en compte et les nœuds de position connectés respectent
leur espace. Une propriété géométrique inconnue ou une interface non résolue
produit un avertissement et un repli explicite.

Les volumes refusent les coordonnées UV ou objet implicites, mais peuvent
utiliser des coordonnées explicites et une position monde. En path tracing,
un déplacement doit être cuit lorsque la position objet est nécessaire. Les
paquets de scène ou de matériau antérieurs à la version 5 et contenant
`worleynoise3d` doivent être réexportés ; les paquets version 4 avec
`triplanarprojection` et version 3 avec `flake3d` restent compatibles selon
les règles précédentes.

Audit des NodeDefs signalés « Rendu WGSL incomplet » : `blur` était déjà
évalué comme l'implémentation de référence MaterialX (passe-plat, avec
avertissement si `size` est non nul) mais restait marqué non pris en charge ; il
est maintenant reconnu. Les nodegraphs de la bibliothèque (`glossiness_anisotropy`,
`gltf_anisotropy_image`, ...) sont aplatis à la résolution. Restent hors
lowering : les nœuds `Usd*` (convertis à l'import USD), `geompropvalueuniform`
(chaînes uniformes) et les nœuds de lumière/EDF/volume, traités par leurs
pipelines dédiés.

**Soixante-seizième étape :** le panneau « Compatibilité du matériau » de
**Voir le graphe**, réservé jusqu'ici au moteur Disney, suit le moteur
sélectionné. En raster et en path tracing MaterialX, il liste les avertissements
émis en abaissant le graphe du matériau en WGSL (filtrage `cubic` approximé,
propriété géométrique inconnue, nœud passe-plat...), communs aux deux moteurs,
ainsi que le déplacement appliqué aux sommets sans subdivision et
l'échantillonnage des volumes hétérogènes sur une grille 32³. Le raster ajoute
ses approximations propres : mélange alpha sans tri des surfaces transparentes,
réfraction limitée à l'environnement, subsurface réduit à sa réponse diffuse,
volume en diffusion simple et émission qui n'éclaire pas les autres objets.
Comme pour Disney, le rapport est recalculé à l'ouverture et après chaque
modification appliquée, sans compiler de pipeline.

Tous les travaux de la priorité 3 sont réalisés.

**Critère d'aboutissement :** un utilisateur peut créer ou modifier un graphe
MaterialX, l'évaluer immédiatement et exporter le document obtenu.

## Priorité 3bis : scripting

Réalisé : un matériau MaterialX se crée par un script JavaScript minimal, édité
dans le viewer (bouton « Script » ou F2). Voir [SCRIPTING.md](SCRIPTING.md).

```js
img = new Image();
img.file = "textures/wood.jpg";
surface = new StandardSurface();
surface.base_color = img.out;
```

- les nœuds ne sont pas codés en dur : `new Image()` résout au moment de
  l'instanciation les NodeDefs des bibliothèques MaterialX chargées, qui donnent
  les entrées et sorties ;
- script → XML MaterialX et XML → script ;
- éditeur avec colorisation, IntelliSense et helpers de valeurs ;
- « Appliquer » remplace le matériau de l'objet sélectionné ; sur une scène
  précompilée, le document est compilé à la volée dans le navigateur
  (`compileMaterialDocument`) ;
- l'import aplatit les `nodegraph` (sorties, interfaces, `fileprefix`,
  `colorspace`), intègre les `xi:include`, développe les NodeDefs définis dans
  le document, et « Matériau → Script » convertit le matériau courant ;
- les expressions mathématiques sur des sorties de nœuds (`+ - * / % **`,
  `-x`, `Math.sin`, `Math.pow`...) deviennent des nœuds MaterialX, et
  `condition ? a : b` (avec `> >= < <= == !=`, `&&`, `||`, `!`) devient
  `ifgreater`, `ifgreatereq`, `ifequal`, `and`, `or`, `not` ;
- les scripts pilotent le viewer : `await scene(…)`, `render.backend = …` (et
  les autres paramètres de l'UI), `objects()`, `await load(…)`,
  `await assign(objet, matériau)`, `await render(échantillons)` ;
- `save("rendu.png")` enregistre le rendu en PNG et `save("materiau.mtlx", m)`
  un document MaterialX ;
- un script se lance en ligne de commande : `npm run script -- mon-script.js --out sortie`
  (`scripts/run-material-script.mjs`, Chrome/Edge WebGPU headless) ;
- l'API couvre aussi les priorités suivantes : rendu progressif (`render.adaptive`,
  `noiseTarget`, `stopOnConvergence`, `timeBudget`, `view`, `compare`, `stats()`,
  `converge()`, AOV en PFM), scènes dynamiques (`setTime`, `setTransform`,
  `setVisibility`, `setLight`, `setCamera`, `setVariant`, `setMaterialParameters`,
  `temporalHistory`, `capture` avec flou de mouvement) et exploitation
  (`render.memoryBudget`, `capabilities()`, `diagnostics()`, journal JSON) ;
- `examples/scripts/p1…p7` valident visuellement chaque priorité, depuis la ligne de
  commande ou le menu **Scripts de validation** de l'éditeur.

Tous les objectifs de la priorité 3bis sont atteints.

## Priorité 4 : accélération du path tracer

Optimiser principalement les cas où le moteur est limité par le nombre de
sources, de matériaux ou de triangles, avec des gains mesurés séparément (temps
CPU, temps GPU, mémoire, convergence, latence) et sans modifier la sortie de
référence au-delà des tolérances déclarées. Le point « wavefront plus spécialisé »
a été abandonné.

### Banc de mesure

`npm run bench:engine` mesure chaque scène par l'API publique (`createHeadless`,
`loadUsd`, `capture`) dans un Chrome headless à profil vierge (shaders compilés
à froid) : chargement, premier raster, premier rendu path tracing, capture
chaude de 16 spp (médiane de 5), rechargement, phases internes
(`performance.measure`) et chaque pipeline créé avec la taille de son WGSL.
L'erreur est mesurée contre une image de référence à 1024 spp (`RMSE` par pixel,
`RMSE 8×8` sur des moyennes de blocs) et l'efficacité vaut 1 / (RMSE² × temps).
`--bias-check` rend aussi 1024 spp avec le code courant et compare les moyennes
de blocs 8×8 à la référence : la tolérance déclarée est 0,01.

```sh
npm run bench:engine -- --label avant
npm run bench:engine -- --label apres --baseline bench-results/avant.json --bias-check
```

Options : `--scenes`, `--res` (128), `--spp` (16), `--repeats`, `--reference-spp`,
`--update-references`, `--default-gpu`, `--browser-args "..."`. Les résultats et
les références (propres au GPU) vont dans `bench-results/`, ignoré par Git. Les
références des scènes ajoutées ont été rendues par le code d'avant la priorité 4.

### Résultats

Mesures sur NVIDIA Turing, 128 × 128, références rendues avant les changements :

| Scène | Chargement | 1er rendu PT | Rechargement → PT | Efficacité | Biais 8×8 |
|---|---:|---:|---:|---:|---:|
| hyperion_rect_lights (17 lumières) | 28,9 → 12,6 s | 70,3 → 21,3 s | 8,7 → 3,8 s | ×1,98 | 0,0011 |
| diningroom | 72,9 → 13,0 s | 87,5 → 34,6 s | 33,0 → 3,3 s | ×1,50 | 0,0015 |
| renderman_teapot_tiles | 29,1 → 8,5 s | 49,3 → 21,7 s | 15,0 → 1,2 s | ×1,49 | 0,0010 |
| test_material_disney_gold | 0,8 → 0,6 s | 42,0 → 16,5 s | 0,9 → 0,7 s | ×2,71 | 0,0016 |
| bedroom | 96,4 → 25,0 s | 100,7 → 50,7 s | 83,0 → 11,0 s | ×1,40 | 0,0028 |
| test_veach | 11,4 → 0,9 s | 35,8 → 16,4 s | 2,1 → 1,1 s | ×1,87 | 0,0009 |
| tungsten-material-testball (HDR) | 13,4 → 4,7 s | 39,8 → 18,0 s | 5,0 → 1,0 s | ×2,32 | 0,0027 |
| light_guide_occlusion | 5,2 → 0,2 s | 19,6 → 12,3 s | 0,4 → 0,3 s | ×4,33 | 0,0056 |

Le temps de capture à nombre d'échantillons égal varie de −5 % à +12 % ; le gain
d'efficacité vient de la réduction de l'erreur. Sur `mustang_red` (HDR 4k), le
biais reste dans la tolérance (0,0023) mais le RMSE est dominé par le bruit de
la référence à 1024 spp et ne permet pas de conclure sur l'efficacité.

### Travaux réalisés

- **Compilation des shaders** (WGSL → DXC prenait 35 à 68 s par noyau path
  tracing). Le compilateur inline chaque site d'appel ; l'intégrateur n'a plus
  qu'un site de visibilité, d'évaluation BSDF, d'atténuation des couches et
  d'évaluation glossy du fuzz, partagés par les stratégies lumière,
  environnement et tirage BSDF (boucle à trois stratégies, même ordre des
  nombres aléatoires). La bibliothèque de closures sépare le tirage de direction
  de l'évaluation et n'a plus qu'un site `mx_closure_base_eval` et
  `mx_closure_base_direction`. Code inliné estimé : 1,12 → 0,32 Mo ; compilation
  du noyau ÷1,6 à ÷3,4. Cette étape seule donnait des images identiques (RMSE
  inchangé à 4 décimales).
- **Variantes de shaders.** Les handles de textures et samplers raster sont nommés
  par emplacement de binding : les matériaux structurellement identiques (les
  livres de `diningroom`, par exemple) produisent le même WGSL et partagent un
  pipeline. `viewer:raster-build` : 35,5 → 4,3 s sur `diningroom`, 12,6 → 0,9 s
  sur `bedroom`.
- **Lumières nombreuses.** Sélection proportionnelle à la puissance (20 % de
  sélection uniforme en garde-fou), puis échantillonnage par ré-échantillonnage
  (RIS) avec un réservoir de 8 candidats et un seul rayon d'ombre. La cible tient
  compte de la distance, de l'orientation de l'émetteur et du cosinus récepteur ;
  la MIS avec le tirage BSDF utilise la pdf source, comme les impacts directs
  sur les émetteurs, ce qui garde l'estimateur sans biais. Une ReSTIR
  spatio-temporelle n'a pas été retenue : elle réutilise des échantillons entre
  pixels et images au prix de biais ou de rayons de visibilité supplémentaires,
  incompatible avec l'accumulation progressive de référence.
- **Distributions observées.** Chaque pixel enregistre le résultat de son premier
  rayon d'ombre vers une lumière ; une passe de réduction compte succès et essais
  par lumière et par cellule d'une grille monde 8³, et la visibilité lissée
  (Laplace, plancher 0,05) pondère la cible du réservoir aux images suivantes
  (`light-guide.ts`). Sans buffer supplémentaire dans le noyau (observation dans
  la composante libre des moments, visibilités ajoutées au buffer des lumières).
  Sur la scène de contrôle `scenes/bench/light_guide_occlusion.usda` (douze lumières
  puissantes derrière un mur) : efficacité ×4,22 au lieu de ×3,27 sans guidage.
  Neutre sur les scènes peu occultées.
- **Environnement.** La distribution est construite par CDF marginale et
  conditionnelles normalisées, avec jitter dans le texel, pdf lue dans les mêmes
  tableaux que le tirage (au lieu d'une couleur filtrée au coin du texel), poids
  sin θ et compensation MIS (Karlík et al. 2019) : les zones sous la luminance
  moyenne sont laissées au tirage BSDF. Partagée avec le mode raster de référence
  (`environment-cdf.ts`).
- **Échantillonnage temporel.** Le flux PCG est remplacé par une suite de Sobol
  2D « paddée » brouillée par Owen (Burley 2020) : chaque pixel est stratifié
  dans le temps dans toutes les dimensions. La 2ᵉ dimension de Sobol est
  calculée sans boucle (matrice de Pascal mod 2, théorème de Lucas). Gain
  d'efficacité jusqu'à ×1,8 sur l'HDR. Une répartition spatiale en bruit bleu
  (ordre de Morton d'Ahmed et Wonka 2020, adapté au progressif par blocs de
  16 échantillons) a été mesurée neutre sur le RMSE et le RMSE 8×8, et n'a pas
  été retenue.
- **Caches de géométrie et de BVH, y compris entre chargements.** La clé du cache
  IndexedDB de géométrie préparée hache les nombres en binaire (9,2 → 0,56 s
  pour 8,7 M de nombres) ; les fichiers OBJ/glTF sont identifiés par le SHA-256
  de leurs octets, si bien qu'un succès de cache évite le parsing (avertissements
  de parsing rejoués). La géométrie path tracing empaquetée (BVH compris) est
  gardée dans un cache mémoire LRU de 256 Mo partagé par les viewers et moteurs
  de la page. Le constructeur de BVH travaille sur des tableaux typés (même
  hiérarchie au bit près, ×2,2 à ×2,4) et la soudure des sommets compare des
  valeurs quantifiées au lieu de chaînes (même sortie, ×2,2).

### Points non réalisés, par décision

- **Streaming progressif des textures et tuiles UDIM :** le décodage et l'envoi
  des textures représentent moins de 1,5 s, soit moins de 5 % du chargement
  des scènes du banc ; le coût est dans la géométrie et la compilation, traitées
  ci-dessus. Le streaming avec placeholders reste suivi en priorité 7.
- **Reconstruction adaptative :** l'échantillonnage adaptatif par pixel existe
  depuis la priorité 1 ; le débruitage guidé et temporel reste écarté.
- **Wavefront spécialisé :** abandonné.

## Priorité 5 : scènes dynamiques

Rendre le moteur capable d'animer une scène chargée sans la recharger, en raster
comme en path tracing. Scène de contrôle : `scenes/bench/animated.usda` (caméra
animée, hiérarchie de transformations, grille déformée, objet qui disparaît à
mi-parcours, lumière sphérique qui se déplace et varie, matériau UsdPreviewSurface
à couleur animée, matériau MaterialX à nœud `time`, maillage qui change de
topologie à mi-parcours, variant set `finish`).

### Résultats

Mesures sur NVIDIA Turing, Chrome headless, par l'API publique :

| Opération | Temps par image |
|---|---:|
| `animated.usda` 256², `setTime` + image raster | 3,2 ms |
| `animated.usda` 256², `setTime` + 1 spp path tracing | 9,3 ms |
| idem + `setMaterialParameters` (couleur, sans recompilation) | 9,6 ms |
| `bedroom` 128², déplacer un objet + 1 spp (statique : 27 ms) | 41 ms |
| `diningroom` 128², déplacer un objet de 44 864 triangles + 1 spp (statique : 26 ms) | 65 ms |
| `animated.usda` 256², `setTime` + 1 spp, matériaux animés par l'horloge et l'USD | 12 ms |
| idem, image qui franchit un changement de topologie | 80 à 95 ms |
| `test_veach` 256², Disney : déplacement, masquage ou lumière → 16 spp (GPU par défaut) | 0,8 s (reconstruction : 13,7 s) |

Sur `diningroom`, la mise à jour coûte 35 ms, dont 30 ms pour réécrire les
triangles path tracing et refitter 27 088 nœuds du BVH. Dans le viewer
interactif (canvas 256²), la lecture de l'animation tourne à 43 images/s en
path tracing ; avec 16 spp d'historique temporel, 55 images/s et un bruit
haute fréquence divisé par 4,8 (16,2 → 3,4), au prix de traînées sur les
objets en mouvement.

### Travaux réalisés

- **Pistes temporelles et variants USD.** L'importeur lit les `.timeSamples`
  des attributs et des xformOps, les métadonnées de temps du stage et les
  `variantSet`. Les opinions d'un variant sont plus faibles que les opinions
  locales ; la sélection vient, par force décroissante, de l'option de
  chargement `variantSelections`, d'une couche plus forte, puis des
  métadonnées `variants`. `src/scene/time.ts` évalue le stage composé à un
  instant : interpolation linéaire (sphérique pour les quaternions), valeurs
  tenues pour les types discrets, bornage hors de l'intervalle, `None` bloquant.
- **Transformations, visibilité, lumières et caméra sans rechargement.**
  `src/render/scene-animation.ts` donne l'état animé : transformations,
  visibilité héritée, lumières, caméra et points déformés. Le viewer n'envoie que
  ce qui change : uniformes par objet et filtrage des objets cachés en raster,
  triangles monde et buffer de lumières en path tracing. Les modifications
  explicites (`setTransform`, `setVisibility`, `setLight`) restent
  prioritaires sur l'animation. La visibilité USD statique, auparavant ignorée,
  est appliquée au chargement.
- **Refit incrémental du BVH** (`dynamic-geometry.ts`). Les triangles d'un
  objet sont réécrits avec les mêmes opérations flottantes que la construction
  (résultat identique au bit près à une reconstruction, vérifié par les tests),
  puis seules les feuilles touchées et leurs ancêtres sont refittés ; au-delà de
  25 % des triangles, tout l'arbre est refitté. Les objets cachés sont réduits à
  des triangles dégénérés. Les tableaux partagés avec le cache de géométrie sont
  copiés à la première écriture, et seules les plages modifiées sont envoyées au
  GPU.
- **Géométrie déformable.** Les `points` animés sont retriangulés avec la
  topologie d'origine (gardée dans la géométrie préparée, cache de géométrie en
  version 4) et leurs normales recalculées.
- **Matériaux animés.** `materialParameters` et `setMaterialParameters`
  exposent les paramètres de l'éditeur dans l'API ; les valeurs en uniformes ne
  recompilent pas.
- **Motion blur et accumulation temporelle.** `capture({ shutter })` répartit
  les échantillons sur des sous-images à des instants tirés dans des strates de
  l'intervalle d'obturation, en gardant l'accumulation entre sous-images.
  `render({ temporalHistory })` garde au plus N échantillons par pixel après un
  changement au lieu de repartir de zéro (passe GPU qui borne le compteur
  d'accumulation et met les moments à l'échelle).
- **API et interface.** API publique 0.1.1 (`timeline`, `setTime`,
  `setTransform`, `setVisibility`, `setLight`, `setCamera`, `setVariant`…,
  voir [ENGINE_API.md](ENGINE_API.md)). Le viewer a une section **Animation** :
  curseur de temps, lecture, historique temporel du path tracing et choix des
  variants.

### Reliquats traités

- **Reconstruction du BVH.** Le refit suit l'aire des nœuds internes rapportée
  à celle des feuilles (pondérée par leur nombre de triangles) : un mouvement
  rigide ou une mise à l'échelle de toute la scène la conserve, des
  sous-arbres qui s'écartent la gonflent. Au-delà de 1,5 fois sa valeur après
  construction, un Web Worker reconstruit le BVH par SAH à partir d'une copie
  des triangles (sur le thread principal si les workers sont indisponibles).
  Le résultat est refitté aux positions courantes et adopté sans réinitialiser
  l'accumulation (l'image est inchangée) ; s'il est déjà dégradé, une nouvelle
  reconstruction suit. Sur `diningroom`, après avoir éloigné un objet (rapport
  8,4), 4 spp coûtent 92,5 ms sans reconstruction et 82,9 ms après (85 à 87 ms
  avant le déplacement) ; la reconstruction de 451 000 nœuds prend 5,3 s dans
  le worker sans bloquer le rendu.
- **Horloge des matériaux.** Les nœuds MaterialX `time` et `frame` lisent un
  uniforme caché (`mx_frame`, le code temporel) ajouté à chaque nœud atteint
  par la surface ; `time` vaut `frame / fps`. `setTime` le met à jour comme
  un paramètre de l'éditeur, sans recompilation, en raster, path tracing et
  évaluation CPU. Les entrées UsdPreviewSurface échantillonnées dans le temps
  sont appliquées de la même façon ; une valeur qui active ou désactive un lobe
  reconstruit le matériau.
- **Backend Disney incrémental.** Sa structure à deux niveaux (BLAS locaux, TLAS
  sur les instances) est mise à jour en place : transformations, TLAS
  reconstruit sur les instances visibles dans ses emplacements réservés, refit
  et sommets des BLAS déformés, lumières et matériaux
  (`disney-dynamics.ts`). Une reconstruction complète n'a lieu que si les
  changements ne tiennent pas dans les textures (nouvelle texture de
  matériau). Les objets cachés et les lumières modifiées, auparavant ignorés
  par ce backend, sont pris en compte.
- **Passe de volumes raster.** Sa copie de la scène reçoit les mêmes
  déplacements, masquages et déformations que le path tracer, avec la même
  reconstruction en arrière-plan quand elle tient dans le buffer existant.
- **Maillages subdivisés et changements de topologie.** Un maillage dont les
  attributs de topologie (`faceVertexCounts`, `faceVertexIndices`, trous,
  normales, UV, orientation) sont échantillonnés, dont le nombre de points
  change ou dont la subdivision a été appliquée est préparé à nouveau à
  l'instant voulu. Une triangulation inchangée devient une déformation ; une
  nouvelle remplace la géométrie et reconstruit l'ensemble de rendu, rapide
  grâce aux caches. Dans le viewer, aucun subdiviseur n'est fourni : les
  maillages subdivisés sont rendus par leur cage, déformée par le chemin
  ordinaire.

### Limites et décisions

- Un changement de variant recompose et recharge la scène (rapide grâce aux
  caches de géométrie, de BVH et de shaders).
- Le nombre de lumières (hors dôme) doit rester constant. Les scènes
  précompilées n'embarquent pas la géométrie nécessaire et refusent les
  changements dynamiques.
- Les domaines des volumes (boîte et grille précalculée) restent ceux du
  chargement ; l'horloge des matériaux ne pilote pas le déplacement par
  displacement ni les matériaux de volume.
- Un changement de topologie n'est pas flouté par le motion blur : il est
  appliqué aux instants des images.
- Avec `--force_high_performance_gpu`, la création du pipeline Disney échoue
  sur la machine de mesure (`E_OUTOFMEMORY` D3D12, déjà le cas avant ces
  travaux) ; les mesures Disney utilisent le GPU par défaut.

## Priorité 6 : volumes et effets avancés

Dépasser le rendu de matériaux : volumes hétérogènes, brouillard, fumée et
flammes, caustiques, dispersion, subsurface multi-échelle, cheveux et
instanciation. Les scènes de contrôle sont produites de façon déterministe par
`node scripts/generate-effect-scenes.mjs` :

| Scène | Contenu |
|---|---|
| `scenes/bench/hair_particles.usda` | patch de 900 mèches B-spline bouclées (Chiang), boule de fourrure, nuage de `Points`, foule d'objets par `PointInstancer` |
| `scenes/bench/volumes.usda` | nuage, fumée et flamme NanoVDB (`scenes/bench/volumes/*.nvdb`), bouffées instanciées par `PointInstancer` |
| `scenes/bench/fog.usda` | brouillard homogène englobant la caméra, lampe derrière deux piliers (rais de lumière) |
| `scenes/bench/optics.usda` | prisme dispersif (Abbe 12) éclairé à travers une fente, trois plaques subsurface rétroéclairées à 1 cm, 10 cm et 1 m de libre parcours |

### Modèles et couverture par backend

| Effet | Modèle | Path tracing | Raster |
|---|---|---|---|
| Volumes NanoVDB | lecteur NanoVDB (`src/assets/nanovdb.ts`, grilles float/half/double, fichiers bruts ou ZIP), rééchantillonnage en boîte à 96 voxels max, `geompropvalue` float = champ | delta tracking dans une grille 64³ par matériau de volume, NEE lumières et environnement avec MIS contre la phase HG, transmittance des rayons d'ombre par ratio tracking | passe de volumes : diffusion simple, mêmes grilles |
| Brouillard, fumée, nuages, flammes | matériau de volume par défaut (diffusion = densité, absorption = 0,05·densité, g = 0,2) ; émission corps noir à `800 + 2500·T` K, intensité `8·T⁴` | diffusion multiple, caméra dans le milieu détectée par la normale géométrique | diffusion simple (le brouillard multiple est perdu, voir tolérances) |
| Caustiques | transport unidirectionnel avec NEE et MIS | convergent, bruitées pour des émetteurs petits vus à travers un dioptre | absentes |
| Dispersion | spectrale en path tracing : longueur d'onde héros 380–720 nm tirée selon la réponse sRGB des CMF CIE 1931, IOR de Cauchy avec `n_F − n_C = (n − 1)/Abbe` | spectrale | approximation RGB à trois IOR (`validation.md`) |
| Subsurface multi-échelle | standard_surface (`subsurface_radius × subsurface_scale`) et OpenPBR (`subsurface_radius_scale × subsurface_radius`) donnent au lobe un milieu intérieur (`mx_family_sss_medium`, même albédo et extinction que l'enregistrement paramétrique) | marche aléatoire volumique qui suit l'échelle | réponse diffuse locale, indépendante de l'échelle |
| Cheveux géométriques | `BasisCurves` tessellées en tubes (transport parallèle, `st.u` le long de la fibre → tangente pour le BSDF de Chiang) | ombrage et diffusion multiple entre fibres par le transport ordinaire | éclairage direct et ombres portées, sans diffusion entre fibres |
| Fourrure, particules, instanciation volumétrique | `Points` en icosphères, `PointInstancer` (positions, orientations, échelles, `protoIndices`, `invisibleIds`, animation) y compris de `Volume` | oui | oui |

### Tolérances et mesures

Les tests unitaires fixent les tolérances des modèles :

- NanoVDB : grilles produites par les en-têtes officiels NanoVDB (fixtures
  `tests/fixtures/nanovdb/*.nvdb.gz`), valeurs relues à `1e-6` près (float et
  double), fond et tuiles compris ; l'écriture relit ses propres grilles à
  l'identique.
- Dispersion : IOR de Cauchy à la raie d et `n_F − n_C` à `1e-6` près, poids
  spectraux de moyenne blanche à `1e-2` près sur 20 000 tirages, poids bornés
  par 4, table WGSL identique à la table CPU.
- Courbes : bases linéaire, Bézier et B-spline (extrémités), tubes orientés
  vers l'extérieur de rayon `widths / 2` à `1e-5` près, tangente le long de la
  fibre ; sphères des `Points` à la taille de `widths` ; instances de
  `PointInstancer` et leur animation.
- Subsurface : le code path tracing de standard_surface et d'OpenPBR porte le
  milieu intérieur à l'échelle du rayon ; le raster n'en a pas.

Mesures sur les scènes de contrôle (Chrome headless, GPU par défaut ;
luminance linéaire moyenne, raster/path tracing) :

| Scène | spp PT | Raster / PT | Écart attendu |
|---|---:|---:|---|
| `hair_particles` 256² | 256 | 1,04 | ±10 % (diffusion entre fibres absente en raster) |
| `volumes` 256² | 256 | 0,94 | ±10 % (diffusion simple en raster) |
| `fog` 256² | 512 | 0,50 | raster ≥ 0,4 : la diffusion multiple du brouillard double la luminance |
| `optics` 512² | 512 | 0,93 | ±15 % ; caustique, dispersion et translucidité absentes en raster |

- **Brouillard.** La NEE dans les milieux et la transmittance des rayons
  d'ombre divisent le bruit par 3,7 à 512 spp par rapport à l'intégrateur
  précédent (métrique de bruit haute fréquence 29,3 → 7,9 ; 15,1 à 64 spp).
- **Subsurface.** Sur les plaques rétroéclairées de `optics` (512 spp), la
  composante verte transmise croît avec l'échelle : 58, 130 et 165 (sRGB
  8 bits) pour 1 cm, 10 cm et 1 m ; avant ces travaux, le path tracer
  ignorait le rayon et l'échelle de standard_surface dans le chemin compilé.
- **Coûts.** `optics` 512² à 512 spp : 186 s (marches subsurface comprises) ;
  chargement de `volumes` (5 fichiers NanoVDB, cuisson des grilles) : environ
  13 s.

### Décisions

- **Caustiques.** Pas de photon mapping, de NEE de variété (manifold) ni de
  transport bidirectionnel : ils supposent un intégrateur à plusieurs passes,
  écarté avec l'abandon du wavefront, et alourdiraient le mégakernel. Les
  caustiques restent celles du transport unidirectionnel : correctes mais
  bruitées ; la scène de contrôle élargit l'émetteur (rayon 0,25) pour
  rester exploitable.
- **OpenVDB.** Seul NanoVDB est lu ; les fichiers `.vdb` se convertissent
  avec `nanovdb_convert`. Les champs sont rééchantillonnés à 96 voxels puis
  cuits en 64³ par matériau : les détails plus fins sont filtrés.
- **Dispersion raster.** Le raster conserve l'approximation RGB à trois IOR,
  le transport spectral n'ayant de sens qu'avec l'intégration Monte-Carlo.
- **Cheveux.** Les fibres sont de la vraie géométrie (tubes), sans primitive
  de courbe dans le BVH : coûteux pour les chevelures denses (le nombre de
  côtés descend à 4 puis 3 au-delà de 20 000 et 200 000 sommets de contrôle).

## Priorité 7 : robustesse, portabilité et exploitation

Préparer les usages de production : les limites et échecs prévisibles sont
diagnostiqués (codes stables, journal exportable) au lieu d'être convertis en
rendu incomplet. La référence est [INTEGRATION.md](INTEGRATION.md) ; l'API
passe en 0.1.2 ([ENGINE_API.md](ENGINE_API.md)).

### Travaux réalisés

- **Budget mémoire GPU** (`src/gpu/memory.ts`). Les octets des tampons et
  textures vivants sont comptés en interceptant `createBuffer`,
  `createTexture` et `destroy` sur le périphérique (mips, couches et
  échantillons compris). Option `memoryBudget` et `engine.gpuMemory`.
  Politique : taille maximale des textures de matériaux divisée par deux
  jusqu'à 256 px avec reconstruction du jeu de rendu, puis repli raster du path
  tracer, puis diagnostic `memory-budget-exceeded`. Sur `diningroom` avec
  40 Mio : textures 93,2 → 6,0 Mio, total 201 → 114 Mio, dépassement restant
  signalé, image complète.
- **Repli selon les limites du GPU.** `engine.capabilities` (adaptateur,
  limites, fonctionnalités, support et raison par backend). Les dépassements
  de limites deviennent des `GpuLimitError` typées ; à la construction du
  path tracer ou du backend Disney, les images sont rendues en raster
  (`EngineStatus.fallback`, `backend-fallback`), la capture rejette. Les
  textures plus grandes que `maxTextureDimension2D` sont réduites au lieu
  d'échouer. Le décompte des tampons de stockage inclut désormais le CDF de
  l'environnement (groupe 3), qui faisait échouer la validation du pipeline au
  lieu d'être diagnostiqué. Vérifié sur un périphérique aux limites par défaut
  (8 tampons de stockage) : une scène qui en demande 9 est rendue en raster
  avec la raison affichée.
- **Récupération après perte du périphérique.** Le moteur recrée son
  périphérique et restaure la scène via `InteractiveViewer.snapshotState()` /
  `restoreState()` (entrée, variants, temps, caméra, matériaux remplacés,
  paramètres modifiés, transformations, visibilités, lumières, réglages) ;
  option `onDeviceLost`. Un périphérique fourni par l'appelant est signalé
  perdu. L'application utilise la même restauration (elle rechargeait la
  scène en perdant caméra et modifications). Vérifié en tuant le processus GPU
  de Chrome : `device-lost` puis `device-restored`, rendu repris.
- **Streaming progressif** (option `streaming`, activée dans l'application).
  Aperçus de surfaces neutres pendant l'arrivée de la géométrie, boîtes
  englobantes pour les maillages pas encore préparés (lignes `v` des OBJ,
  points USD), puis scène complète avec textures substituts (512 px,
  tuiles UDIM une à une). Le chargement lui-même a été restructuré : MaterialX,
  environnement et géométrie en parallèle, matériaux compilés dès que le
  runtime est prêt, empreintes des fichiers de géométrie calculées à la
  demande, ordonnancement qui laisse le premier aperçu atteindre l'écran
  avant le travail synchrone (détails dans INTEGRATION.md).
- **Diagnostics structurés** (`src/diagnostics/journal.ts`). Champ `code`
  de `Diagnostic` ; journal horodaté des 1000 derniers diagnostics avec
  détails convertis en JSON et emplacement WGSL ; `exportDiagnostics()` et
  bouton **Exporter les diagnostics** de l'application. Les erreurs WebGPU non
  capturées sont désormais journalisées par le moteur.
- **Télémétrie locale** (`telemetry: true`, `engine.telemetry()`) : phases
  du chargement, temps GPU par catégorie via `timestamp-query` injecté dans
  les passes (`src/gpu/timing.ts`), octets envoyés au GPU, mémoire,
  convergence.
- **Tests navigateurs et GPU.** `npm run test:gpu-matrix` (Chrome et Edge sur
  GPU haute performance, basse consommation et SwiftShader : 6 configurations
  sur 6 passent les captures raster et path tracing) ;
  `npm run test:playwright:browsers` (Chrome rend l'exemple, vérifié au
  pixel ; Chromium Playwright, Firefox et WebKit affichent la raison de
  l'absence de WebGPU).
- **Rendu golden en CI** (`npm run test:golden`, `tests/golden/`). Quatre
  cas raster sur SwiftShader, exécutés par le workflow GitHub à chaque push,
  et deux cas path tracing (moyennes 8×8) sur l'exécuteur GPU auto-hébergé ;
  différences publiées en artefact. Les références path tracing NVIDIA passent
  sur Intel (écart 0,0002 pour 0,01 toléré).
- **Documentation** : [INTEGRATION.md](INTEGRATION.md) (intégration, exigences
  par backend, politiques de repli et de budget, streaming, perte du
  périphérique, codes de diagnostic, télémétrie, matrice de tests, limites
  connues).

### Mesures du streaming

`npm run bench:streaming -- --repeat 3` : médianes de 3 chargements à froid
(profil Chrome neuf : aucun cache de géométrie, de BVH ni de shaders), canvas
512², GPU NVIDIA T500. « Avant » est le chargement complet du commit
précédent ; « 1er aperçu » est la première image affichée en streaming.

| Scène | Avant (s) | Streaming : 1er aperçu (s) | Part du chargement d'avant | Streaming : chargement complet (s) |
|---|---:|---:|---:|---:|
| bedroom | 33,9 | 0,76 | 2,2 % | 39,2 |
| diningroom | 21,5 | 0,52 | 2,4 % | 24,6 |
| hyperion_rect_lights | 14,1 | 0,77 | 5,5 % | 18,5 |
| renderman_teapot_tiles | 11,7 | 0,76 | 6,5 % | 13,0 |
| test_material_disney_gold | 8,1 | 0,42 | 5,2 % | 6,6 |
| test_veach | 7,4 | 0,43 | 5,8 % | 7,2 |
| tungsten-material-testball | 6,6 | 1,18 | 17,9 % | 7,2 |
| light_guide_occlusion | 3,9 | 0,41 | 10,5 % | 4,1 |
| **Total** | **107,1** | **5,25** | **4,9 %** | |

Ces mesures sont bruitées (jusqu'à ±15 % entre passages non entrelacés). Une
comparaison entrelacée avant / après sur trois scènes (médianes de 3) donne
pour le chargement complet à froid : hyperion 14,1 → 13,7 s, teapot
11,5 → 11,5 s, diningroom 22,4 → 22,8 s ; à chaud (caches remplis), le
streaming ajoute 0,1 à 0,4 s.

### Décisions

- **Critère des 5 %.** Interprété comme le délai de la première image
  affichée rapporté au chargement complet actuel : 4,9 % sur l'ensemble des
  scènes de référence. Deux petites scènes restent au-dessus : un seul gros
  OBJ à télécharger avant toute boîte (tungsten), et une scène de 3,9 s dont
  le premier aperçu est retardé à 200 ms par conception.
- **Aperçus neutres pendant la géométrie.** Les pipelines des matériaux sont
  créés par appel de dessin (matériau × format de sommets) : un aperçu avec les
  vrais matériaux à mi-chargement n'en compilait qu'une partie et retardait le
  rendu final de plusieurs secondes.
- **Textures après la géométrie.** Décodées plus tôt, elles concurrençaient les
  téléchargements de géométrie (jusqu'à ×4 sur `renderman_teapot_tiles`).
- **Streaming optionnel.** Désactivé par défaut dans l'API (le chargement
  complet garde son coût à chaud), activé dans l'application ; jamais en rendu
  hors écran ni avec Disney.
- **Mémoire estimée par interception.** WebGPU n'expose pas la mémoire ; les
  surcoûts du pilote ne sont pas comptés, et seules les textures de matériaux
  sont réduites.
- **Firefox, WebKit, SwiftShader.** Pas de contournement : le moteur signale
  l'absence de WebGPU ; SwiftShader sert au raster en CI, pas au path tracing.

## Priorité 8 : primitives et scènes par script

Construire une scène de lookdev sans fichier USD. Le script de démonstration est
[p8-primitives.js](../examples/scripts/p8-primitives.js) (menu **Scripts de
validation** de l'éditeur) ; [p8-parchemin.js](../examples/scripts/p8-parchemin.js)
illustre la déformation.

```js
surface = new StandardSurface();
surface.base_color = [0.8, 0.2, 0.1];
ball = new Sphere();
ball.radius = 0.5;
ball.translate = [0, 0.5, 0];
ball.material = surface;
```

| Raster | Path tracing (256 spp) |
|---|---|
| ![Primitives en raster](images/p8/01-raster.png) | ![Primitives en path tracing](images/p8/02-pathtracing.png) |

| Déplacement et masquage (sans rechargement) | Rayon, résolution et matériau modifiés |
|---|---|
| ![Sphère déplacée, cylindre masqué](images/p8/03-deplacement.png) | ![Sphère de verre, cube et cône retessellés](images/p8/04-modifications.png) |

![Parchemin : feuille enroulée par deform, matériau procédural aux bords abîmés](images/p8/parchemin.png)

### Travaux réalisés

- **Primitives** (`src/scene/primitives.ts`) : `Sphere`, `Cube`, `Cylinder`,
  `Cone`, `Capsule`, `Torus`, `Plane`, `Disk`, triangulées avec normales lisses
  et coordonnées `st` (les tangentes en découlent dans `prepareMesh`), orientées
  selon `axis`. Les formes de révolution partagent un tour (profil tourné autour
  de l'axe) ; les triangles dégénérés des pôles et du sommet du cône sont omis et
  chaque triangle est orienté selon ses normales. `resolution` règle les
  segments (3 à 1024) ou les subdivisions par côté : un `Plane` subdivisé sert de
  grille pour le displacement.
- **Scripts** (`src/materialx/script-api.ts`, `script-scene.ts`) :
  `x = new Sphere()`, propriétés lues et écrites comme des entrées de nœud
  (dimensions, `resolution`, `axis`, `translate`, `rotate`, `scale`, `visible`,
  `material`), initialisation `new Cube({ … })`, `x.path`, `x.remove()`. Les
  primitives forment une couche USD en mémoire chargée par le chemin d'import
  en mémoire du viewer (`ScriptHost.loadStage`, `importUsdaLayer`). Les
  changements sont envoyés avant la commande suivante et en fin de script : un
  déplacement ou un masquage passe par `setTransform` / `setVisibility` sans
  rechargement ; toute autre modification reconstruit la scène en gardant la
  caméra.
- **Déformation** : `x.deform = (position, uv, normale) => [x, y, z]` déplace
  chaque sommet ; les normales sont recalculées (soudées par position).
  L'objet est alors écrit en `Mesh`. Ce déplacement en JavaScript précède le
  displacement procédural sur GPU de la priorité 9.
- **Export USD** : `save("scene.usda")` écrit la couche (gprims implicites ;
  tore, disque et objets déformés en `Mesh` avec `engine:primitive`) et un
  `<matériau>.mtlx` par matériau à côté. Le fichier se recharge avec `scene()`
  et donne les mêmes objets et matériaux.
- **Import des gprims implicites USD** (`Sphere`, `Cube`, `Cylinder`, `Cone`,
  `Capsule`, `Plane`) avec les valeurs par défaut UsdGeom et
  `engine:resolution` ([usd-import.md](usd-import.md)). Sans matériau, ils
  reçoivent un `standard_surface` coloré par `primvars:displayColor` : un
  maillage non lié n'était dessiné par aucun backend.
- **Éditeur** : complétion des classes après `new`, propriétés après `x.`,
  aide au survol, aides de valeur (curseurs, axe) sur les lignes
  `x.radius = …` ; `objects()` liste les primitives.

### Décisions

- **Une scène scriptée remplace la scène chargée.** Ajouter des primitives à
  une scène USD chargée par URL demanderait de composer une couche en mémoire
  avec des couches distantes soumises à la politique de racine d'assets ; ce
  n'est pas fait.
- **Pas de classe `Grid`** : la bibliothèque standard a un nœud `grid` (motif)
  qu'elle masquerait. Une grille est un `Plane` avec `resolution`.
- **Rotations écrites en `rotateZ`, `rotateY`, `rotateX` séparés** plutôt
  qu'en `rotateXYZ` : l'ordre est explicite dans tous les outils USD et la
  matrice est celle de `transform()`.
- **Matériau par défaut limité aux gprims et aux primitives écrites en
  `Mesh`** : les autres maillages non liés gardent leur comportement, pour ne
  pas modifier les scènes existantes.
- **Intersection analytique des sphères** dans le path tracer : non faite. La
  tessellation (48 segments) suffit en lookdev et garde un seul chemin de
  géométrie pour les deux backends.

## Priorité 9 : displacement procédural

Le déplacement prend en charge les cartes de hauteur et les graphes IR scalaires
ou vectoriels. Le bake CPU évalue les graphes, y compris textures et nœuds
procéduraux ; les horloges reliées au déplacement reconstruisent la géométrie sur
`setTime`. Une passe compute WebGPU traite les graphes compatibles avec textures 2D
8 bits au-delà de 4 096 sommets ; les petits maillages, UDIM, images haute précision
et entrées géométriques avancées restent sur CPU.

Pour `Plane`, `maxEdgeLength` adapte la grille à une longueur d'arête en espace
objet, et `maxScreenEdgeLength` l'adapte à une longueur projetée en pixels. Les
modes sont exclusifs et partagent `vertexBudget`. Le viewer recalcule la grille
après chargement, changement de caméra/projection ou de résolution, animation de
caméra et transformation d'objet. Le maillage est découpé contre le volume de
vue avant de mesurer les arêtes projetées, afin qu'une surface traversant le plan
de caméra n'épuise pas le budget. Les deux modes rejettent explicitement toute
demande qui dépasse leur budget.

Le critère est validé par un terrain animé uniquement par un graphe MaterialX
`displacementshader`, rendu en raster et en path tracing. Le script utilise le
mode caméra adaptatif :
[p9-terrain.js](../examples/scripts/p9-terrain.js).

| Terrain au temps initial | Terrain animé |
|---|---|
| ![Terrain initial en raster](images/p9/p9-terrain-t0-raster.png) | ![Terrain animé en raster](images/p9/p9-terrain-t1-raster.png) |

![Terrain animé en path tracing](images/p9/p9-terrain-pathtracing.png)

## Priorité 10 : documentation intégrée des nœuds MaterialX

Le workbench propose un panneau dockable et recherchable, alimenté par les
NodeDefs réellement chargées : signatures, entrées et valeurs par défaut,
sorties, variantes et descriptions (y compris les descriptions héritées).
L'attribution renvoie à la bibliothèque standard MaterialX sous licence
Apache-2.0. Chaque page indique les statuts raster/path tracing de
`conformance.md` et l'appartenance au corpus de
`materialx-node-coverage.md`, sans déclarer non pris en charge un nœud absent
de ces matrices.

Un exemple JavaScript est généré pour chaque NodeDef, avec des valeurs
représentatives pour les catégories courantes. Les exemples connectables
alimentent une sphère de prévisualisation ; les sorties sans connexion de
surface directe restent exécutables et affichent leur limite. Les vignettes
sont rendues à la demande dans un viewer temporaire indépendant de la scène
éditée. « Ouvrir dans l'éditeur » charge l'exemple sans l'exécuter.

F1 sur un nœud sélectionné dans les graphes de script et de matériau ouvre sa
page. Les complétions CodeMirror exposent les descriptions des NodeDefs et de
leurs entrées. Le test de référence exécute un exemple généré pour chaque
NodeDef de la bibliothèque standard installée.

Le script d'illustration est [p10-node-reference.js](../examples/scripts/p10-node-reference.js) ;
il apparaît automatiquement dans le menu Scripts.

| Matériau en raster | Matériau en path tracing |
|---|---|
| ![Matériau procédural de démonstration en raster](images/p10/p10-node-reference-raster.png) | ![Matériau procédural de démonstration en path tracing](images/p10/p10-node-reference-pathtracing.png) |

## Priorité 11 : aperçus par nœud et bibliothèque de matériaux

Chaque graphe de matériau lance en arrière-plan des captures raster basse
résolution, sérialisées dans un viewer isolé : chaque sortie est reconstruite
avec ses dépendances et connectée à une surface de présentation. Les vignettes
apparaissent dans les nœuds et le détail du nœud sélectionné offre un choix de
sortie pour les NodeDefs multi-sorties. Une édition invalide les captures et
relance la génération ; les types qu'il est impossible de raccorder à une
surface affichent une erreur explicite. La scène éditée n'est jamais modifiée
pour calculer un aperçu.

La bibliothèque conserve le catalogue MaterialX compilé local et fournit une
recherche, des favoris, des vignettes path tracing calculées à la demande dans le
viewer isolé et un glisser-déposer sur la zone de l'objet sélectionné. Les
sources distantes disponibles sont :

- **AmbientCG** : catalogue de l'API v3, téléchargement des archives 1K JPG et
  conversion en MaterialX avec les cartes couleur, rugosité et normale
  disponibles. L'API peut bloquer les requêtes cross-origin par CORS ; dans ce
  cas, la bibliothèque propose le site du fournisseur et l'import manuel de
  l'archive ZIP. La carte de déplacement et l'opacité ne sont pas importées.
- **Physically Based** : données JSON CC0 converties en `standard_surface`
  (couleur, métallicité, rugosité, couleur spéculaire et IOR).
- **GPUOpen MaterialX Library** : importer l'archive ZIP téléchargée sur le
  site, ou un `.mtlx` accompagné de ses textures sélectionnées. Les fichiers
  et textures sont résolus depuis le paquet et conservés dans le navigateur.

Les téléchargements distants requièrent un accès réseau et les règles CORS de
leur source ; les erreurs de catalogue, de téléchargement, de paquet et de
rendu sont affichées dans la bibliothèque. Les archives ZIP sont limitées à
64 Mio compressés et 128 Mio décompressés ; les formats ZIP64 et multi-disques
ne sont pas pris en charge. Les imports restent disponibles durant la session
du navigateur ; après rechargement, il faut les importer à nouveau. Les
favoris, eux, sont conservés localement.

Le script d'illustration est
[p11-material-previews.js](../examples/scripts/p11-material-previews.js) ;
il apparaît automatiquement dans le menu Scripts.

| Matériau en raster | Matériau en path tracing |
|---|---|
| ![Matériau procédural de démonstration en raster](images/p11/p11-material-previews-raster.png) | ![Matériau procédural de démonstration en path tracing](images/p11/p11-material-previews-pathtracing.png) |

## Décision sur l'archive des bibliothèques MaterialX sans WASM

L'étude et le prototype d'archive sont documentés dans
[dependencies.md](dependencies.md#library-archive-and-wasm-decision) ; le
benchmark reproductible est
[bench-materialx-library-archive.mjs](../scripts/bench-materialx-library-archive.mjs).

**Décision :** conserver MaterialX Core WASM en production. L'archive ZIP
préserve exactement les 28 documents standard et réduit leur taille locale de
881,881 à 86,518 octets, mais ne remplace ni leur parsing XML ni leur import.
Le Core reste également nécessaire pour résoudre et valider les documents de
scène MaterialX. Les mesures de parsing en mémoire n'indiquent pas de gain
significatif ; le bénéfice réseau d'une requête unique reste à mesurer dans le
navigateur avant d'adopter l'archive.

## Priorité 22 : build minimal de MaterialX Core WASM

Le runtime conserve uniquement les bindings Core et Format utilisés par le
moteur, tout en préservant la lecture XML avec XIncludes, l'import de
bibliothèques, la validation, la résolution des NodeDefs et implémentations,
les graphes, les valeurs typées et la libération déterministe des objets
Embind. La génération d'IR et de WGSL reste en TypeScript ; GenShader WASM
n'est pas ajouté.

Le build reproductible
([`build-materialx-core-minimal.mjs`](../scripts/build-materialx-core-minimal.mjs))
est épinglé à MaterialX 1.39.6 et utilise les bindings minimaux versionnés.
`npm run build` lance ce build isolé, suivi du packaging et de l'optimisation
`wasm-opt --all-features -Oz`. Le benchmark comparable
([`bench-materialx-core-build.mjs`](../scripts/bench-materialx-core-build.mjs))
mesure les deux builds après la même optimisation.

Sur l'environnement local, la paire JS/WASM réduite passe de 1,007,253 à
669,044 octets bruts et de 313,628 à 208,359 octets gzip (−33,6 % dans les
deux cas). Le WASM seul passe de 872,202 à 543,131 octets. La médiane de
démarrage Node passe de 56,5 à 16,7 ms (−70,4 %). Les sept suites ciblées
MaterialX et compilation graphe passent : 77 tests, notamment le chargement
WASM, les XIncludes, la résolution de graphes, les matériaux USD et la
compilation.

Les détails de l'inventaire, des tailles et de la méthode de benchmark sont
dans [dependencies.md](dependencies.md#core-wasm-minimum-build).

## Priorité 12 : environnement et post-traitement

La bibliothèque d'extension déclare deux types MaterialX sémantiques `shader` :
`engine_environment_shader` et `engine_image_shader`. `EnvironmentShader`
génère un ciel directionnel, un dégradé ou un éclairage studio, avec soleil,
exposition, orientation et vitesse d'animation. Il est cuit en image HDR
lat-long linéaire ; le raster et le path tracer utilisent la même image, et la
CDF d'importance sampling est reconstruite avec elle à chaque changement de
temps. La scène peut donc être éclairée sans fichier HDRI.

`ImageShader` applique exposition, contraste, saturation et vignettage en
coordonnées écran après la résolution raster ou l'affichage path tracing. La
passe intervient aussi pour les AOV et ne modifie pas l'accumulation. Le tone
mapping existant (`render.tonemap`) reste en amont. Les entrées des deux nœuds
acceptent des valeurs littérales ; les connexions vers d'autres nœuds et les
effets LUT/bloom ne sont pas encore pris en charge.

Le script d'illustration est
[p12-environment-postprocess.js](../examples/scripts/p12-environment-postprocess.js) ;
il apparaît automatiquement dans le menu Scripts.

| Éclairage procédural en raster | Éclairage et étalonnage en path tracing |
|---|---|
| ![Ciel procédural et étalonnage en raster](images/p12/p12-environment-postprocess-raster.png) | ![Ciel animé et étalonnage en path tracing](images/p12/p12-environment-postprocess-pathtracing.png) |

## Priorité 13 : baking et export de scènes

Le baker CPU produit les cartes de base, rugosité, métal, normale et hauteur,
réutilisant l'interpréteur IR et le résolveur de textures. Pour les exports de
scène, les triangles sont rasterisés dans l'espace UV ; position, normale et
tangente sont interpolées depuis le maillage, et les textures sont cuites par
instance pour tenir compte des différences de géométrie et d'espace objet.
Les images non résolues et les valeurs non finies sont signalées explicitement.

Le graphe du matériau exporte un paquet MaterialX autonome. Le GLB embarque les
cartes PBR et la géométrie visible. L'export USD est un ZIP avec scène USDA
hiérarchique, attributs de scène, caméras, lumières, géométrie triangulée à la
pose courante et documents MaterialX référencés par les matériaux USD. Les
sorties numériques courantes des nœuds (`float`, `integer`, `boolean`, `color3`
et `vector3`) sont prévisualisées comme des images UV planes non déformées ; les
autres types gardent le rendu raster existant.

Les limites restantes et l'usage des exports sont détaillés dans
[BAKING_EXPORT.md](BAKING_EXPORT.md).

Le script d'illustration est
[p13-baked-material.js](../examples/scripts/p13-baked-material.js) ; il apparaît
automatiquement dans le menu Scripts.

| Matériau en raster | Matériau en path tracing |
|---|---|
| ![Matériau procédural de démonstration en raster](images/p13/p13-baked-material-raster.png) | ![Matériau procédural de démonstration en path tracing](images/p13/p13-baked-material-pathtracing.png) |

## Priorité 14 : lookdev et projets

La comparaison A/B rend les deux variantes du même objet à pleine résolution,
avec la même caméra et le même éclairage, puis permet de déplacer le séparateur
sur une vue commune. Les préréglages studio, extérieur et dégradé produisent des
environnements HDR procéduraux (pas des HDRI photographiques). Le turntable
capture un PNG ou une séquence ZIP en path tracing, pour un objet tournant sur
place ou une lumière orbitant autour de l'origine.

L'historique global conserve jusqu'à 100 commandes et couvre les modifications
éditables de matériaux, transformations, visibilités, lumières et réglages de
rendu décrits dans [SCRIPTING.md](SCRIPTING.md). Il reste distinct de l'historique
texte de CodeMirror ; les opérations continues ou non restaurables sont exclues
et documentées.

Le projet versionné `.mxproject` restaure en un seul fichier une scène de
primitives produite par script, ses matériaux MaterialX intégrés et modifiés,
le script éditable, la caméra, le temps et les réglages de rendu. L'import
valide le contenu avant restauration. Pour éviter une sauvegarde incomplète,
les scènes USD/glTF externes, textures et dépendances externes de script sont
explicitement refusées ou signalées ; le détail du périmètre est dans
[SCRIPTING.md](SCRIPTING.md).

Le script d'illustration est
[p14-lookdev-project.js](../examples/scripts/p14-lookdev-project.js) ; il apparaît
automatiquement dans le menu Scripts.

| Comparaison de matériaux en raster | Comparaison de matériaux en path tracing |
|---|---|
| ![Matériaux de lookdev en raster](images/p14/p14-lookdev-project-raster.png) | ![Matériaux de lookdev en path tracing](images/p14/p14-lookdev-project-pathtracing.png) |

## Priorité 15 : opérations booléennes

`Union`, `Difference` et `Intersection` construisent des maillages à partir
d'opérandes fermés, avec `manifold-3d` chargé en WASM. Les arbres booléens sont
créés et imbriqués dans les scripts avec les propriétés `base` et `tool` ; les
opérandes sont masqués dans la scène et leurs transformations sont prises en
compte. Les maillages produits conservent leurs UV et leurs normales, y compris
sur les surfaces issues d'une soustraction. Les entrées ouvertes, les
références invalides et les cycles déclenchent des diagnostics explicites.

Le script d'illustration
[p15-boolean-operations.js](../examples/scripts/p15-boolean-operations.js)
présente les trois opérations et apparaît automatiquement dans le menu Scripts.

| Union, différence et intersection en raster | Opérations booléennes en path tracing |
|---|---|
| ![Union, différence et intersection en raster](images/p15/p15-boolean-operations-raster.png) | ![Union, différence et intersection en path tracing](images/p15/p15-boolean-operations-pathtracing.png) |

## Priorité 16 : shaders d'extension

Quatre shaders d'extension sont accessibles depuis les scripts et le graphe du
Script Editor, avec validation explicite des entrées et sérialisation en
MaterialX :

- **Light filter / gobo** : motifs procéduraux cercle, rayures et grille attachés
  par chemin USD à une lumière spot.
- **Camera / lens** : distorsion radiale et aberration chromatique, profondeur
  de champ avec bokeh circulaire ou polygonal, projections fisheye équidistante
  et équirectangulaire.
- **AOV** : vues intégrées et sorties personnalisées nommées pour les positions
  monde, scalaires, identifiants de matériau et masques d'identifiant.
- **Scatter** : instanciation déterministe avec prototype partagé, densité
  uniforme ou graphe spatial MaterialX validé.

| Fonction | Raster | Path tracing MaterialX | Disney |
|---|---|---|---|
| Étalonnage écran, distorsion et aberration chromatique | Oui | Oui | Oui |
| Ouverture, bokeh et projections angulaires | Non | Oui | Non |
| Gobo procédural | Non | Oui, lumière spot | Non |
| AOV intégré et personnalisé | Non | Oui | Non |
| Scatter d'instances | Oui | Oui | Oui |

Les limites sont explicites : pas de textures de gobo ni de profils IES ; les
réglages de rayon caméra et les AOV exigent le path tracer MaterialX ; les AOV
personnalisés n'acceptent qu'un ensemble borné de sources et le scatter qu'un
sous-ensemble de graphes de densité CPU. Les détails et les erreurs de backend
sont documentés dans [SCRIPT_REFERENCE.md](SCRIPT_REFERENCE.md).

Exemples exécutables :

- `npm run script -- examples/scripts/p16-light-filter.js --out docs/images/p16`
- `npm run script -- examples/scripts/p16-extension-shaders.js --out docs/images/p16/p16-extension-shaders`

Le premier montre le gobo sur une scène USD ; le second couvre lentille, scatter,
AOV intégré et AOV personnalisé.

![Gobo procédural sur une lumière spot](images/p16/p16-light-filter.png)

![Scatter scriptable](images/p16/p16-extension-shaders/p16-extension-shaders-beauty.png)

![Scatter raster](images/p16/p16-extension-shaders/p16-extension-shaders-raster.png)

![Projection équirectangulaire](images/p16/p16-extension-shaders/p16-extension-shaders-panorama.png)

![AOV albedo intégré](images/p16/p16-extension-shaders/p16-extension-shaders-albedo.png)

![AOV personnalisé de hauteur en espace monde](images/p16/p16-extension-shaders/p16-extension-shaders-height.png)

## Priorité 17 : surfaces complexes (eau, lave, feu, fumée, nuages, …)

Huit préréglages procéduraux animés, sans texture externe, exposés en
`nodegraph` MaterialX réutilisables et en classes de script (`Water`, `Lava`,
`Fire`, `Smoke`, `Clouds`, `Ice`, `Mud`, `WetSand`) à quelques paramètres de
haut niveau : `water = new Water(); water.speed = 0.5; pool.material = water;`.

**Critère d'aboutissement atteint :** plan d'eau, coulée de lave, feu de camp,
panache de fumée et ciel de cumulus s'obtiennent en quelques lignes de script,
animés ; le feu éclaire la scène et sa fumée par sa seule émission volumique, la
fumée et les nuages projettent des ombres en path tracing. Chaque préréglage a
un rendu golden raster et path tracing (`npm run test:golden`, `-- --gpu`).

- **Eau** : cinq vagues de Gerstner dispersives déplacées, normales de détail,
  transmission et IOR, absorption par profondeur, écume de crête rompue par un
  bruit. Les **caustiques sont physiques** en path tracing : sous un soleil de
  taille angulaire non nulle, la lumière focalisée par la houle atteint le fond
  par l'estimation directe à travers la transmission rugueuse de l'interface.
  La convergence a été mesurée : l'écart à 4 096 échantillons décroît dans le
  rapport 2,24 entre 256 et 1 024 échantillons, exactement celui d'un
  estimateur Monte-Carlo sans biais (images emboîtées). `WaterCaustics` reste un
  motif décoratif pour le raster ; une source ponctuelle ou sans taille ne peut
  pas produire de caustiques réfractées dans un path tracer unidirectionnel.
- **Lave** : croûte Worley fissurée, corps noir décroissant du cœur des fissures
  vers leurs bords, écoulement animé ; en path tracing elle éclaire la scène par
  sa seule émission (lumière ponctuelle réservée au raster).
- **Feu** : volume émissif à corps noir advecté, éclairage des surfaces et de la
  fumée par échantillonnage de l'émission volumique (grilles importance-sampled),
  sans double comptage ; braises en sphères émissives sur trajectoires
  déterministes. Les braises en `Points` simulés relèvent des particules de la
  priorité 20. La flamme est une flamme de suie, sans cœur bleu chimique.
- **Fumée et nuages** : diffusion HG multiple en path tracing ; profils cumulus,
  stratus et cirrus (filaments cisaillés par le vent et recourbés par une
  déformation basse fréquence).
- **Volumes superposés et imbriqués**, y compris plusieurs instances d'un même
  matériau ou des frontières coïncidentes, dans les deux moteurs : chaque
  instance est suivie par comptage d'enroulement restreint à sa plage de
  triangles ; extinction et émission s'additionnent (delta tracking pondéré
  sur la somme des majorants) et la collision conserve l'anisotropie du volume
  qui l'a produite. Le transport GPU est vérifié contre une intégration
  numérique indépendante de la diffusion simple (0,02427 contre 0,02429), contre
  la référence CPU en diffusion multiple et contre l'ancien transport par
  frontières (0,06326 contre 0,06325).
- **Raster** : diffusion multiple approchée par octaves (anisotropie et épaisseur
  optique d'ombre divisées par deux à chaque ordre, poids proportionnel à
  l'albédo), qui ne restitue que la lumière atténuée sur le chemin d'ombre :
  nulle en milieu mince ou absorbant, elle atteint la limite de diffusion au
  cœur d'un nuage. Les nuages raster sont à 2–6 % du path tracer au lieu
  d'apparaître gris foncé ; l'écart raster–PT des références golden passe de
  12,8 à 6,2 (nuages) et de 10,2 à 9,9 (fumée).
- **Glace, boue, sable mouillé** : diélectrique clair à inclusions, masques
  d'humidité et couche réfléchissante.

Corrections de robustesse apportées en chemin : test d'appartenance exact pour
un point à moins d'un epsilon d'une face (le volume était rogné aux incidences
rasantes), segment de mélange borné par les domaines actifs (boucle non bornée
sur une frontière manquée), copie élément par élément de l'état des volumes
vers une variable `private` (copie de tableau entier mal compilée sous D3D),
captures raster par script rendues hors écran, baking GPU 64³ des volumes
procéduraux.

Limites : le raster n'a ni caustiques ni ombres de volumes sur les surfaces ; sa
passe volumique est un seul draw plein écran, qu'une géométrie très dense autour
des volumes (≈ 100 000 triangles traversés par les rayons d'ombre) peut faire
dépasser le délai du pilote. Les volumes déplacés gardent en raster les
domaines de grille chargés.

Exemples (`npm run script -- examples/scripts/<nom> --out docs/images/<dossier>`) :
`p17-water.js`, `p17-caustics.js`, `p17-lava.js`, `p17-fire.js`,
`p17-fire-smoke-light.js`, `p17-smoke.js`, `p17-clouds.js`,
`p17-cloud-profiles.js`, `p17-surface-presets.js`.

| Caustiques physiques (4 096 éch.) | Fumée enveloppant la flamme, éclairée par elle seule |
|---|---|
| ![Caustiques](images/p17-caustics/caustics-4096.png) | ![Feu et fumée superposés](images/p17-fire-smoke-light/fire-smoke.png) |

| Raster : diffusion multiple approchée | Path tracing |
|---|---|
| ![Profils raster](images/p17-cloud-profiles/01-raster/frame-000.png) | ![Profils PT](images/p17-cloud-profiles/02-pathtracing/frame-000.png) |
| ![Feu raster](images/p17-fire/01-raster/frame-012.png) | ![Feu PT](images/p17-fire/02-pathtracing/frame-012.png) |

| Eau | Lave | Glace, boue, sable mouillé |
|---|---|---|
| ![Eau PT](images/p17-water/02-pathtracing/frame-012.png) | ![Lave PT](images/p17-lava/02-pathtracing/frame-012.png) | ![Surfaces PT](images/p17-surface-presets/02-pathtracing/frame-012.png) |

## Priorité 24 : étude du format vidéo pour le transport des rendus

L'étude compare des images WebP indépendantes, du WebM/VP9 et du MP4/H.264
réellement muxés et lus dans Chrome 158 sous Windows. Les images proviennent
de `scenes/bench/animated.usda` : séquences raster de 13 images à 24 i/s en
512² et 256², plus trois images de path tracing à 32 spp aux timecodes 0, 6 et
12. Le muxage utilise Mediabunny (dépendance de développement uniquement),
WebCodecs, des timestamps à cadence fixe et des keyframes vidéo toutes les
0,25 s.

| Séquence | PNG source | WebP q. 0,92 | WebM/VP9, 1 Mbit/s | MP4/H.264 fMP4, 1 Mbit/s |
|---|---:|---:|---:|---:|
| Raster 512², 13 images | 1 739 935 o | 117 764 o, 42,29 dB | 60 018 o, 41,31 dB | 84 989 o, 41,01 dB |
| Raster 256², 13 images | 591 532 o | 54 574 o, 41,30 dB | 50 160 o, 41,29 dB | 63 348 o, 40,90 dB |
| Path tracing 512², 3 images | 1 182 760 o | 215 912 o, 40,22 dB | 142 626 o, 35,92 dB | 134 209 o, 35,87 dB |

Tailles vidéo finales, conteneur inclus ; WebP désigne ici les octets image
binaires, avant l'encodage Base64 du serveur SSE. Les data URLs WebP mesurées
font respectivement 157 335, 73 087 et 287 957 octets. Le PSNR est calculé sur
les images décodées ; il ne décrit ni les artefacts temporels ni la qualité
perçue. L'encodage muxé prend environ 0,4–0,8 s pour ces clips de 0,54 s ; la
lecture séquentielle complète prend environ 0,56–0,61 s. Les débits sont des
cibles, pas des limites de taille.

Le MP4 fMP4 a aussi été fourni progressivement à `MediaSource` : Chrome a pu
afficher la première image après le segment d'initialisation et le premier
fragment (44 427 octets sur 84 989 en 512² ; latence locale mesurée 552 ms).
Après omission du fragment intermédiaire, la lecture a pu reprendre au
keyframe suivant à 0,5 s. C'est une simulation locale sans latence réseau ; les
frames perdues ne sont pas récupérées et il faut demander un segment de
keyframe. Le WebM final a été lu et ses images décodées, mais son apport
progressif via MediaSource n'a pas été testé.

**Recommandation :** conserver les instantanés WebP indépendants pour l'aperçu
interactif/path tracing et le protocole distant SSE actuel : chaque frame est
autonome, immédiatement affichable et récupérable sans état temporel. Pour un
export animé ou un flux continu, préférer MP4/H.264 fragmenté avec MediaSource,
segments adressables, timestamps et keyframe toutes les 0,25–0,5 s ; il est
progressif et reprend après perte au prochain keyframe dans le test. WebM/VP9
est un bon choix d'export hors ligne lorsque la taille prime (−49 % face au
WebP brut pour la séquence raster 512²), mais à 256² le gain tombe à 8 % et le
MP4 devient plus volumineux que le WebP. Le path tracing perd environ 4,3 dB à
1 Mbit/s. Une séquence WebP avec manifeste reste préférable à la vidéo pour
accès aléatoire, qualité path tracing et reprise exacte.

La commande `npm run video:frames -- --input <dossier>` convertit chaque
séquence `frame-NNN.png` trouvée récursivement en une vidéo distincte. Elle
préserve l'ordre numérique et les écarts de numéro comme timestamps, produit
du MP4/H.264 par défaut (ou du WebM/VP9 avec `--format webm`) et refuse
d'écraser les vidéos existantes sauf avec `--overwrite`. Le serveur distant
conserve ses WebP en data URL SSE, échantillonnées par défaut à 1 s
(`--frame-interval 1000`) ; son protocole réseau n'a pas été changé. Les
mesures se limitent à Chrome sur Windows et ne remplacent pas un essai réseau
de bout en bout ni une matrice de compatibilité inter-navigateurs.

Exemple pour convertir les séquences de rendu de cette priorité, une par
dossier, dans `transport/exports/` :

```powershell
npm run video:frames -- --input docs/images/p24 --output docs/images/p24/transport/exports --fps 24 --format mp4
```

Reproduction :

```powershell
npm run script -- examples/scripts/p24-render-transport-frames.js --out docs/images/p24 --timeout 3600000
node scripts/study-animation-transport.mjs
$env:MX_P24_PROFILE='03-raster-256'; node scripts/study-animation-transport.mjs
$env:MX_P24_PROFILE='02-pathtracing'; node scripts/study-animation-transport.mjs
```

Le rapport complet, les mesures des payloads WebCodecs et les clips vidéo
reproductibles sont disponibles pour [512²](images/p24/transport/codec-report.json)
([WebM](images/p24/transport/sequence-01-raster.webm),
[MP4](images/p24/transport/sequence-01-raster.mp4)),
[256²](images/p24/transport/codec-report-03-raster-256.json)
([WebM](images/p24/transport/sequence-03-raster-256.webm),
[MP4](images/p24/transport/sequence-03-raster-256.mp4)) et le
[path tracing](images/p24/transport/codec-report-02-pathtracing.json)
([WebM](images/p24/transport/sequence-02-pathtracing.webm),
[MP4](images/p24/transport/sequence-02-pathtracing.mp4)). Les images PNG source
et le manifeste de l'expérience sont générés par
[p24-render-transport-frames.js](../examples/scripts/p24-render-transport-frames.js) ;
la sonde est [study-animation-transport.mjs](../scripts/study-animation-transport.mjs).

**Critère d'aboutissement atteint pour l'étude locale :** WebM et MP4 muxés
lisibles, taille/qualité/encodage mesurés sur trois profils, capacités réelles
de Chrome vérifiées, et flux fMP4 progressif avec perte/reprise testé. Le
protocole distant et sa compatibilité multi-navigateurs restent des travaux
distincts.

## Priorité 25 : étude d'un graphe de scène équivalent au script

**Recommandation :** un DAG typé de scène, séparé du graphe MaterialX, avec
références d'objets partagées et workflow explicite pour les effets de bord.
Le graphe de matériau conserve ses terminaux et le script reste disponible
pour les expressions et constructions dynamiques. La conversion du graphe vers
script est déterministe pour un sous-ensemble déclaré ; la conversion inverse
doit refuser les constructions JavaScript non représentables au lieu de perdre
de l'information.

Le prototype conserve deux graphes distincts : **Graphe** reste dédié aux
nœuds MaterialX ; l'onglet **Scène** montre une référence au matériau partagé
par deux sphères, la scène, la caméra, le rendu et la capture. Les liens et
valeurs de scène sont éditables ; les ports sont typés et les entrées requises
vérifiées. **Script → scène** importe le sous-ensemble déclaratif du script ;
**Générer le script** conserve le matériau MaterialX et génère le workflow
de scène dans l'éditeur, sans lancer le rendu. Le script autonome de l'exemple,
listé dans les scripts de l'UI, est généré par le même modèle et sert de témoin
reproductible :

| Graphe et script équivalents | Rendu path tracing |
|---|---|
| [p25-scene-graph.js](../examples/scripts/p25-scene-graph.js) · un matériau et un déplacement partagés par deux objets | ![Prototype du graphe de scène P25](images/p25/p25-scene-graph.png) |

```powershell
npm run script -- examples\scripts\p25-scene-graph.js --out docs\images\p25
```

Le modèle, son compilateur, les cas de validation, le contrat de conversion,
les options étudiées et les limites du prototype sont décrits dans
[SCENE_GRAPH_STUDY.md](SCENE_GRAPH_STUDY.md). Le prototype ne prétend pas
convertir le JavaScript général, ni fournir un éditeur de scène complet.

**Critère d'aboutissement atteint pour l'étude :** recommandation argumentée,
prototype interactif minimal et exemple de script produisent le même rendu avec
une surface et un déplacement partagés entre deux objets. La conversion
bidirectionnelle du JavaScript général, l'animation et la généralisation des
nœuds restent des travaux ultérieurs.
