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
