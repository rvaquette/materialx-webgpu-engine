# Pistes d'évolution du moteur

Le moteur sait déjà charger des scènes USD variées, compiler des graphes
MaterialX multi-matériaux, rendre avec des backends raster et path tracing, et
valider la fidélité des BSDF sur GPU. Les prochaines évolutions doivent donc
prioriser la transformation de ce socle technique en outil de rendu complet,
mesurable, réutilisable et extensible.

Les priorités 1 (rendu progressif), 2 (API de bibliothèque), 3 (éditeur de
matériaux MaterialX), 3bis (scripting), 4 (accélération du path tracer), 5
(scènes dynamiques), 6 (volumes et effets avancés), 7 (robustesse,
portabilité et exploitation), 8 (primitives et scènes par script), 9
(displacement procédural), 10 (documentation intégrée des nœuds), 11
(aperçus par nœud et bibliothèque de matériaux), 12 (environnement et
post-traitement), 13 (baking et export de scènes), 14 (lookdev et projets),
15 (opérations booléennes), 16 (shaders d'extension), 17 (surfaces complexes),
18 (déformation volumique), 20 (particules animées), 21 (poils et cheveux),
22 (build minimal du Core WASM), 23 (paramètres de shaders déclarés par
script), 25 (graphe de scène équivalent au script), 26 (caméras), 28
(compatibilité MaterialX), 29 (atelier adaptatif), 30 (scripting tactile),
30bis (graphe de scène complet), 31 (rendu et export unifiés), 32 (suivi des
tâches locales et distantes), 33 (projets portables), 35 (étude de
reconstruction de scène) et 39 (grille de rendu, validée sur deux GPU locaux)
sont traitées.
Le chantier des surfaces
implicites SDF et l'étude du chargement des bibliothèques MaterialX sans WASM
sont également terminés ; leur historique est dans [ROADMAP_DONE.md](ROADMAP_DONE.md).
Les limites connues sont recensées dans
[INTEGRATION.md](INTEGRATION.md#limites-connues).

Les priorités suivantes visent à passer d'un moteur de rendu MaterialX à un
outil de création : construire des scènes, explorer et documenter les nœuds,
étendre MaterialX à de nouveaux types de shaders, exporter le résultat et
continuer à optimiser le runtime livré au navigateur.

## Plan pas à pas — alignement sur MaterialX amont 1.39.6

Référence amont consultée : `670d0928` (2 décembre 2026). Le fork local
`MaterialX-rva` est intégré sur `mx-upstream-1.39.6` au commit
`a3aabb27`; son parent amont est `670d0928`. Le build et les workflows vérifient
la baseline officielle, tandis que les inventaires locaux identifient le SHA
du fork effectivement utilisé.

1. **Établir la baseline et protéger le fork** — fait : relever les commits,
   les fichiers amont modifiés et les API Core/Format utilisées par le moteur.
2. **Ajouter les conversions couleur de la nouvelle CMLib** — fait :
   prendre en charge les opérateurs ACES2065-1, Rec.2020, CIE XYZ-D65 et sRGB
   AP1, avec tests CPU/WGSL. La prise en charge des noms `colorspace` et des
   textures est suivie à l'étape 5.
3. **Intégrer l'amont au fork MaterialX-rva** — fait localement : merge sur
   `mx-upstream-1.39.6` (`a3aabb27`), en conservant `viewer.js` du fork lors du
   conflit. Les builds natif (`MaterialXGenGlsl`) et JavaScript/WASM ont réussi.
4. **Déplacer et vérifier les épingles** — fait : le build Core et les workflows
   ciblent l'amont officiel `670d0928`; un build exact depuis ce commit et un
   build du fork intégré ont réussi. L'inventaire des NodeDefs et la matrice
   backend ont été régénérés depuis `a3aabb27`; les probes raster et path tracing
   sont complets (555/555 correspondances chacun).
5. **Compléter la gestion des espaces couleur** — fait : les espaces scène et
   `data` sont exposés dans les scripts ; les valeurs colorées et les textures
   reconnues, y compris les espaces hérités par portée, sont convertis vers
   `lin_rec709`, l'alpha est conservé et les textures sont converties avant
   filtrage. Tests CPU, upload GPU, UDIM, documents `.mtlx` et scripts ajoutés.
   Les limites de précision et les espaces
   non pris en charge sont documentés dans
   [MATERIALX_COMPATIBILITY.md](MATERIALX_COMPATIBILITY.md).
6. **Aligner les surfaces à paroi mince** — fait : `standard_surface.thin_walled`
   utilise la transmission directe et remplace le lobe subsurface par la
   transmission translucide du nodegraph officiel ; OpenPBR conserve son
   partage réflexion/transmission distinct. Les tests de lowering couvrent
   aussi couleur/rayon subsurface et anisotropie, et les tests WGSL vérifient
   les deux émetteurs raster/PT.
7. **Vérifier UV et canaux d'image** — fait : les tests d'échantillonnage
   asymétrique et de coordonnées UV/UDIM existants ont été revus ; aucun écart
   n'a justifié de changer le chargement ou l'échantillonnage.
8. **Valider et clôturer** — fait : les deux probes (555/555), le typecheck,
   886 tests ciblés, le build statique, les rendus de référence raster et les
   dix cas GPU path tracing passent. Les huit références P17 ont été
   régénérées sur NVIDIA Turing après les évolutions du transport volumique et
   des closures, sans élargir les tolérances ; voir
   [MATERIALX_COMPATIBILITY.md](MATERIALX_COMPATIBILITY.md).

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
