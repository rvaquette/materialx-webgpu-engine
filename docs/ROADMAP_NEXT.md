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
tâches locales et distantes), 33 (projets portables) et 35 (étude de
reconstruction de scène) sont traitées.
Le chantier des surfaces
implicites SDF et l'étude du chargement des bibliothèques MaterialX sans WASM
sont également terminés ; leur historique est dans [ROADMAP_DONE.md](ROADMAP_DONE.md).
Les limites connues sont recensées dans
[INTEGRATION.md](INTEGRATION.md#limites-connues).

Les priorités suivantes visent à passer d'un moteur de rendu MaterialX à un
outil de création : construire des scènes, explorer et documenter les nœuds,
étendre MaterialX à de nouveaux types de shaders, exporter le résultat et
continuer à optimiser le runtime livré au navigateur. Le rendu distribué
ci-dessous est l'objectif prioritaire.

## Priorité 39 : rendu distribué sur plusieurs machines (grille de rendu)

Implémentation et installation : [RENDER_GRID.md](RENDER_GRID.md).
La validation sur deux machines physiques reste à effectuer.
Exemple disponible dans le menu Scripts :
[p39-grille-rendu.js](../examples/scripts/p39-grille-rendu.js).

- Permettre de lancer depuis le viewer un même rendu sur plusieurs machines
  équipées de GPU, puis de réunir leurs contributions en une seule image.
  S'appuyer sur le rendu distant existant sans modifier son fonctionnement
  pour les utilisateurs d'une seule machine.
- Définir la répartition du travail et l'assemblage des résultats pour le
  path tracing : échantillons indépendants ou zones d'image, accumulation
  dans un espace adapté avant post-traitement et prise en compte du nombre
  d'échantillons de chaque contribution. Éviter les doublons lors des
  réessais et les séquences aléatoires identiques entre machines.
- Prévoir la configuration des machines participantes, la transmission
  explicite de la scène et de ses ressources nécessaires, ainsi que la
  vérification des versions et des capacités compatibles. Protéger les
  échanges et conserver les garanties d'authentification et de confinement
  du rendu distant.
- Fournir un script d'installation le plus simple possible pour configurer
  un nouveau serveur et le joindre à la grille de rendu : vérifier les
  prérequis, installer les dépendances nécessaires, demander uniquement les
  paramètres indispensables et configurer le lancement du serveur.
  Vérifier l'accès au GPU et la connexion à la grille, afficher clairement
  les erreurs et documenter une procédure courte pour les systèmes pris
  en charge, sans inclure de secrets dans le script.
- Afficher la progression globale et l'état de chaque machine ; permettre
  l'annulation et traiter les déconnexions ou échecs par une reprise ou une
  réattribution du travail, sans présenter un rendu incomplet comme terminé.
  Étudier la pause et la reprise en cohérence avec les tâches existantes.
- Vérifier sur au moins deux machines la cohérence du résultat avec un rendu
  sur une seule machine à budget d'échantillons comparable, y compris après
  une panne et un réessai. Mesurer le temps total et le gain obtenu, en
  tenant compte des transferts et de l'assemblage.

Pour chaque priorité terminée, fournir un script d'exemple dans
`examples/scripts/`, accessible depuis le menu Scripts, et intégrer son rendu
dans la section correspondante de [ROADMAP_DONE.md](ROADMAP_DONE.md).
