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
décommentés produisent le rendu final.

![Formes lumineuses violette (main droite) et verte (main gauche) sur la partition en relief](images/p42/p42-korobeiniki-10s-1024x768.png)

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

Évolutions du moteur nécessaires : `scaleKeyframes` (échelle animée des
sphères, cylindres, extrusions et tubes) pour l'onde et l'écrasement, et
`velocity` des notes MusicXML tirée des nuances de chaque portée (`<sound
dynamics>`, nuances écrites, soufflets). Le post-traitement n'offre ni grain
ni température de couleur : la teinte chaude/froide vient des lumières.

Choix retenus, validés au fil de la priorité :

- **Partition :** l'arrangement pour piano « Korobeiniki Tetris Theme Russian
  Folk Song » fourni (MuseScore, déclaré dans le domaine public), mesures 1 à
  30 : 16 mesures à 120 BPM puis 14 à 140 BPM, soit 56 secondes. Le changement
  de tempo est appliqué aux instants des notes. Les deux voix (main droite et
  main gauche) donnent deux formes lumineuses ; un accord en ajouterait une par note
  simultanée.
- **Gravure vectorielle :** `scoreImage(…, { vector: true, excerptMeasures: 30 })`
  grave la partition en SVG, sans la limite de 8 192 pixels, et retourne les
  contours de chaque élément (têtes, hampes, ligatures, drapeaux, clés,
  portées, barres, accolade…) dans les coordonnées des notes. La nouvelle
  primitive `Extrusion` les met en relief en encre noire satinée ; les pédales,
  nuances et textes sont exclus de la scène.
- **Papier :** Paper001 avec couleur, normale et rugosité (cartes 1K, CC0),
  répété sous la partition et éclairé en lumière rasante.
- **Formes lumineuses :** plutôt qu'une balle qui rebondit, chaque voix est un
  trait lumineux arrondi à l'avant : une tête sphérique émissive prolongée sans
  raccord par la nouvelle primitive `Tube` de même rayon (0,015 unité, soit
  0,15 interligne). Le tube suit toute la trajectoire parabolique ; son matériau
  compare `time` à l'instant de chaque point pour n'afficher que les
  0,45 dernière seconde, de plus en plus transparente. Une `SphereLight`
  confondue avec la tête suit la même trajectoire (`translateKeyframes` sur les
  lumières) : elle éclaire et projette des ombres en path tracing ; le raster
  d'aperçu l'approche par une `PointLight`.
- **Caméra :** rasante, à distance constante du point suivi (voix principale
  pondérée par la basse, mouvement lissé), ce qui garde la mise au point de la
  profondeur de champ (`LensShader`, désormais avec bloom) sur les formes lumineuses.
- **Son :** timbre `piano` (corde frappée) avec réverbération de salle
  déterministe, en lecture comme dans la vidéo exportée.
- **Rendu :** path tracing 1280 × 720 (nouvelles résolutions `"1280x720"` et
  `"1920x1080"`), 60 images/s, 2 échantillons par image, profondeur 2 et
  débruitage neuronal de chaque image (`video(…, { denoise: true })`), tone
  mapping ACES et bloom. Les longs rendus se lancent sur l'application compilée
  (`npm run build:static`, puis `npm run script -- … --static dist`), sans
  réoptimisation de dépendances par Vite en cours de route ; environ 3,3 s par
  image 1080p sur NVIDIA T500 ; le 720p en demande environ 2,2 fois moins.

Écarts restants avec la référence :

- rendu SDR en 720p au lieu de 4K HDR : l'export vidéo encode en 8 bits ;
- 2 échantillons débruités par image au lieu d'un rendu Cycles convergé :
  quelques artefacts du débruiteur restent visibles sur les zones sombres ;
- flou de mouvement limité à 4 sous-images par image (étape 3), pour garder
  un temps de rendu raisonnable ;
- extrait de 56 s : la partition complète (environ 149 s) comporte des
  arpèges, un point d'orgue et des liaisons, qu'il faut interpréter
  par l'animation ;
- pas de rendu sur la grille : la machine de rendu n'a qu'un GPU.

## Priorité 43 : démonstrations vitrines

Dans la lignée de la priorité 42, produire des animations originales et
spectaculaires qui montrent la puissance du moteur local en combinant
plusieurs fonctionnalités dans une même scène. Chaque démonstration fait
l'objet d'un script `examples/scripts/p43-*.js`, d'une image et d'une vidéo
référencées ici. Les manques découverts en chemin (primitives, nœuds, API de
script) sont traités comme des évolutions réutilisables du moteur, pas comme
des contournements propres à la démonstration.

Démonstrations proposées, par ordre de priorité :

1. **Orgue de lumière** : la partition de la priorité 42 pilote des tuyaux
   d'orgue en verre ou en métal ; chaque note déclenche une colonne de feu ou
   d'étincelles ([feu](../examples/scripts/p17-fire.js),
   [étincelles](../examples/scripts/p20-sparks.js)) qui éclaire la scène et
   projette des caustiques sur le sol. *Montre* le son synchronisé, la lumière
   volumétrique émissive, les caustiques et les particules.
2. **Sablier de verre** : un sablier construit par opérations booléennes
   laisse couler du sable en particules ; une lumière rasante traverse le verre
   et dessine des caustiques mouvantes, puis la caméra plonge à l'intérieur.
   *Montre* le verre en path tracing, les booléens, les particules et les
   mouvements de caméra.
3. **Même scène, trois rendus** : une scène animée découpée en trois bandes
   (NPR/toon, raster, path tracing) dont les séparations glissent pendant
   l'animation. *Montre* un seul moteur pour tous les modes de rendu.
4. **Coucher de soleil sur océan procédural** : vagues et terrain déplacés,
   [nuages volumétriques](../examples/scripts/p17-clouds.js) éclairés par un
   soleil qui descend, [cascade](../examples/scripts/p20-waterfall.js) au
   premier plan ; timelapse rendu sur la [grille de rendu](RENDER_GRID.md).
   *Montre* les volumes, le displacement, l'environnement et le rendu
   distribué.
5. **Morphing SDF liquide** : une surface implicite passe d'une sphère à un
   tore, puis à un logo et à un visage stylisé, en mercure ou en verre teinté,
   au rythme d'une musique (moteur audio de la priorité 42). *Montre* les SDF
   par script et les matériaux MaterialX complexes.
6. **Animal à fourrure sous le vent** : une fourrure qui ondule sous un vent
   animé ([vent](../examples/scripts/p18-animated-wind.js),
   [poils](../examples/scripts/p21-short-fur.js)), en contre-jour pour faire
   ressortir la diffusion dans les poils. *Montre* les poils, la déformation
   animée et l'éclairage physique.
7. **Spectrogramme en paysage** : une musique devient un terrain 3D
   (fréquence → hauteur, temps → profondeur) survolé par la caméra ; les pics
   se transforment en [lave](../examples/scripts/p17-lava.js). *Montre* le plan
   adaptatif (`maxEdgeLength`), le displacement et l'analyse audio.
8. **Bougie et parchemin** : une bougie (feu et fumée) éclaire un
   [parchemin](../examples/scripts/p8-parchemin.js) ; le texte s'y écrit à
   l'encre, puis le parchemin brûle selon un masque procédural qui progresse.
   *Montre* la lumière issue d'un volume et les matériaux animés.
9. **Réaction en chaîne** : une bille tombe, renverse des dominos en verre,
   allume une mèche et déclenche un feu d'artifice d'étincelles, avec un son
   synchronisé sur chaque impact. *Montre* les scènes dynamiques, le graphe de
   scène, les particules et le son.
10. **Traversée de nébuleuse** : la caméra traverse une nébuleuse émissive
    ([champ NanoVDB](../examples/scripts/p18-nanovdb-field.js)) parsemée
    d'étoiles en particules, rendue en haute résolution sur la grille.
    *Montre* les volumes lourds et le rendu distribué.
11. **Kaléidoscope physique** : un vrai tube à miroirs dans lequel tombent des
    éclats de verre colorés ; les motifs symétriques naissent de réflexions
    réelles en path tracing, sans effet 2D.
12. **Prisme et arc-en-ciel** : un faisceau blanc traverse un prisme et se
    décompose sur un mur. Nécessite d'ajouter la dispersion spectrale au path
    tracer, évolution majeure du moteur.
13. **Vitrail au lever du jour** : le soleil tourne et la lumière colorée d'un
    vitrail se déplace dans une nef chargée de poussière volumétrique.
14. **Statue de glace qui fond** : déformeurs et transition de matériau de la
    glace à l'eau, gouttes en particules, flaque qui s'étend et caustiques
    sous la glace.
15. **Forge** : une lame chauffée au rouge, matériau émissif piloté par la
    température, étincelles à chaque coup de marteau et son synchronisé.
16. **Corrosion accélérée** : un objet métallique neuf rouille, se patine puis
    se couvre de mousse en timelapse, par mélange progressif de matériaux
    MaterialX.
17. **Piano mécanique en verre** : des marteaux frappent des cordes
    lumineuses qui vibrent (déformation en sinus amorti), avec des caustiques
    sous l'instrument.
18. **Gouttes de pluie musicales** : chaque note fait tomber une goutte qui
    crée des ondes concentriques sur une surface d'eau, avec réfraction et
    reflets superposés.
19. **Figures de Chladni** : du sable en particules sur une plaque vibrante
    dessine des figures de Chladni qui changent selon la note jouée.
20. **Maquette miniature** : une petite ville en profondeur de champ très
    courte (effet maquette) ; le jour devient nuit et les fenêtres s'allument
    une à une.
21. **Musée vivant** : la caméra passe devant des socles présentant chacun un
    matériau (velours, céramique, nacre, peau, poils) avec son cartel ;
    vitrine de la bibliothèque de matériaux.
22. **Écriture lumineuse** : un trait lumineux (le `Tube` de la priorité 42)
    écrit un texte en 3D dans l'espace et laisse retomber des braises.
23. **Plan-séquence** : 30 secondes sans coupe, une seule trajectoire de
    caméra qui traverse feu, eau, nuages, fourrure et verre, puis se termine
    sur un rendu toon.
24. **Mur de la grille de rendu** : une mosaïque de tuiles colorées selon la
    machine de la grille qui les calcule, montrant le calcul parallèle puis
    l'assemblage de l'image finale.

Recommandations : l'orgue de lumière offre le meilleur impact pour l'effort,
car il réutilise directement la priorité 42 ; le sablier est la démonstration
technique la plus marquante ; la comparaison des trois rendus est la plus
convaincante en présentation. Parmi les pistes suivantes, les gouttes de pluie
musicales prolongent la priorité 42 à moindre coût, la statue de glace est très
démonstrative en path tracing, et le prisme est la plus ambitieuse.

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
