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
script), 25 (graphe de scène équivalent au script), 26 (caméras) et 28
(compatibilité MaterialX) sont traitées. Le chantier des surfaces implicites
SDF et l'étude du chargement des bibliothèques MaterialX sans WASM sont
également terminés ; leur historique est dans [ROADMAP_DONE.md](ROADMAP_DONE.md).
Les limites connues sont recensées dans
[INTEGRATION.md](INTEGRATION.md#limites-connues).

Les priorités suivantes visent à passer d'un moteur de rendu MaterialX à un
outil de création : construire des scènes, explorer et documenter les nœuds,
étendre MaterialX à de nouveaux types de shaders, exporter le résultat et
continuer à optimiser le runtime livré au navigateur.

Pour les animations restituer un fichier vidéo et non pas une série d'images.
