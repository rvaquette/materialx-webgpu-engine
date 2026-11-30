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
(compatibilité MaterialX) et 29 (atelier adaptatif) sont traitées. Le chantier
des surfaces implicites SDF et l'étude du chargement des bibliothèques MaterialX
sans WASM sont également terminés ; leur historique est dans
[ROADMAP_DONE.md](ROADMAP_DONE.md).
Les limites connues sont recensées dans
[INTEGRATION.md](INTEGRATION.md#limites-connues).

Les priorités suivantes visent à passer d'un moteur de rendu MaterialX à un
outil de création : construire des scènes, explorer et documenter les nœuds,
étendre MaterialX à de nouveaux types de shaders, exporter le résultat et
continuer à optimiser le runtime livré au navigateur.

## Priorité 30 : scripting tactile et édition guidée

- Adapter l'éditeur existant au plein écran mobile, avec Exécuter, Pause /
  Reprendre, Arrêter, Enregistrer et un accès direct à la console et aux
  erreurs. Ajouter une barre de saisie tactile pour les caractères et
  commandes fréquents.
- Proposer des vues Code, Paramètres, Graphe et Résultat. Les paramètres
  exposés par les scripts deviennent modifiables par des contrôles adaptés,
  sans imposer l'édition du code.
- Permettre la sélection et la modification par formulaires dans les graphes
  sur petit écran, sans exiger des déplacements précis. Préserver l'accès au
  code et expliquer les limites de l'édition graphique.
- Vérifier la saisie avec clavier virtuel, l'exécution et son arrêt, la
  navigation vers une erreur et la conservation du brouillon.

## Priorité 30bis : graphe de scène complet pour les scripts

- Remplacer le prototype à deux sphères par un graphe de scène éditable de
  taille variable : ajouter, supprimer et relier des nœuds, partager les
  matériaux, définir les propriétés et organiser les dépendances. Conserver
  l'accès au code et les formulaires utilisables sur téléphone.
- Inventorier et prendre en charge les objets et opérations déjà disponibles
  en script : primitives, lumières, volumes, booléens, SDF, déformeurs,
  particules et cheveux, matériaux et graphes MaterialX, transformations,
  caméra, animation, réglages et opérations de rendu et d'export. Réutiliser
  les définitions et validations existantes pour éviter les écarts de types,
  de valeurs par défaut et de comportement.
- Générer un script exécutable et importer les constructions représentables,
  sans exécution automatique ni perte silencieuse d'instructions. Les
  expressions, fonctions, boucles et effets de bord JavaScript sans équivalent
  graphique doivent être conservés ou refusés explicitement avec diagnostic,
  sans écraser le script ou le graphe existant.
- Préserver l'identité des nœuds, les références partagées, les ressources,
  l'ordre des opérations et les modifications lors des conversions et de la
  sauvegarde ; signaler les dépendances et types non pris en charge.
- Tester chaque famille de nœuds et de commandes contre les scripts existants,
  les graphes invalides, les conversions aller-retour, les scènes non triviales
  et l'édition desktop et mobile ; comparer les rendus lorsque pertinent.

## Priorité 31 : parcours de rendu et d'export unifiés

- Organiser les actions autour de Projet, Créer, Rendre et Exporter. Garder
  les fonctions existantes et placer les réglages spécialisés dans des
  sections avancées accessibles.
- Réunir les réglages raster, path tracing et Disney dans un panneau Rendu
  contextuel. Proposer des préréglages Brouillon, Équilibré et Final
  modifiables, en indiquant les options incompatibles avec le backend choisi.
- Réunir les exports d'image, de vidéo et de scène dans un assistant : format,
  résolution, qualité, destination, progression, résultat et erreurs.
  L'export d'animation doit produire une vidéo plutôt qu'une série d'images :
  réutiliser `video()` lorsqu'il convient et annoncer avant lancement les
  limites de backend, de navigateur et de codec.
- Vérifier les parcours d'export disponibles, les cas non pris en charge et
  la conservation des réglages avancés lors des changements de mode.

## Priorité 32 : suivi des tâches locales et distantes

- Présenter les rendus et exports dans une vue commune : en attente, en
  cours, en pause, terminé, arrêté ou en erreur, avec progression, résultat
  et commandes applicables à chaque opération.
- Définir les possibilités réelles d'arrêt et de reprise pour chaque type de
  tâche ; distinguer la reprise d'une accumulation conservée d'une relance.
  Ne pas promettre la reprise d'un rendu distant après déconnexion : le
  protocole actuel annule le script lorsque la connexion est fermée.
- Vérifier les transitions, les erreurs, les annulations et la déconnexion,
  sans annoncer qu'une tâche est terminée avant disponibilité de son résultat.

## Priorité 33 : projets portables et sauvegarde des ressources

- Étendre la sauvegarde de projet pour inclure ou référencer explicitement les
  ressources nécessaires, notamment les textures et scènes externes, avec un
  rapport clair des dépendances manquantes ou non prises en charge.
- Préserver la compatibilité des projets existants et ne jamais omettre
  silencieusement une dépendance ; préciser ce qui est nécessaire pour
  réexécuter un script sur un autre appareil ou en rendu distant.
- Vérifier l'enregistrement et la réouverture sur un autre appareil, ainsi
  que les erreurs de dépendances manquantes.

## Priorité 34 : comparaison et présentation

- Conserver deux images de référence et les comparer par curseur pour évaluer
  matériaux, éclairage et réglages de rendu.
- Proposer un mode présentation centré sur l'image et les paramètres choisis,
  avec partage d'un résultat ou d'un projet sans exposer tout l'atelier.
- Vérifier la comparaison et le mode présentation sur ordinateur et mobile,
  ainsi que les limites de partage des ressources.

## Priorité 35 : étude d'un agent local de reconstruction de scène

- Étudier un mode de création dont l'entrée est une image de référence et
  dont la sortie est une scène 3D éditable : objets, géométrie,
  transformations, matériaux MaterialX, caméra et éclairage estimés.
  Réutiliser les primitives, les graphes de scène et de matériaux, ainsi que
  le rendu du moteur plutôt que produire uniquement une image.
- Étudier un outil exécuté sur le poste de développement et s'appuyant sur
  Copilot, plutôt qu'une inférence dans le navigateur de l'application.
  Comparer un agent dédié et des skills spécialisées avec les mécanismes
  disponibles dans l'environnement Copilot, sans présumer de la
  disponibilité des modèles multimodaux ni de leur prise en charge vidéo.
  Préciser les prérequis, les coûts, les limites et les performances.
- Étudier des skills séparées pour analyser la composition et la caméra,
  proposer les formes et objets, construire les graphes MaterialX, générer
  la scène, puis comparer le rendu à la référence et l'améliorer. Définir
  leurs entrées, sorties, responsabilités et outils partagés ; les skills
  guident l'agent et n'impliquent pas l'entraînement de modèles.
- Définir l'échange avec le moteur : outils locaux de validation de scènes et
  graphes, génération de scripts et rendus, diagnostic et comparaison.
  Valider les sorties structurées et contrôler les fichiers et commandes
  accessibles ; ne pas exécuter automatiquement du code arbitraire produit
  par l'agent.
- L'outil et les traitements de fichiers sont locaux, mais Copilot ou le
  modèle choisi peuvent utiliser un service distant. Identifier les données
  transmises, obtenir l'accord explicite nécessaire avant tout envoi et
  respecter les politiques de confidentialité ; ne pas présenter cette
  architecture comme une inférence entièrement locale.
- Une image ne détermine pas de manière unique la profondeur, les faces
  cachées, les matériaux et l'éclairage. Représenter les hypothèses et leur
  incertitude, permettre de les corriger et ne pas présenter une estimation
  comme une mesure de la scène réelle.
- Définir un corpus de références autorisées et des critères de comparaison :
  fidélité de la vue reconstruite, identification et position des objets,
  matériaux, temps et mémoire. Mesurer un état initial et fixer des seuils
  réalistes avant de choisir le modèle, les skills et le périmètre du
  prototype.

## Priorité 36 : reconstruction éditable d'une scène depuis une image

- Depuis l'outil local, charger une image, identifier les objets visibles et
  proposer pour chacun une forme globale, une position et une échelle, ainsi
  qu'une caméra et un éclairage approximatifs. Commencer par un ensemble
  limité de formes et matériaux ; indiquer les objets que le système ne sait
  pas reconstruire.
- Produire une représentation structurée et validée de la scène, puis des
  objets et matériaux modifiables dans les outils existants. Ne pas exécuter
  automatiquement du code arbitraire généré par un modèle.
- Afficher la référence et le rendu côte à côte ou en superposition. Permettre
  d'accepter, supprimer ou corriger les objets et les hypothèses, puis de
  relancer la comparaison ; conserver les modifications de l'utilisateur.
- Fournir progression, annulation et diagnostics, y compris lorsque Copilot,
  le modèle multimodal ou les outils de rendu ne sont pas disponibles.
  Préciser l'état de chaque étape et les données éventuellement envoyées.
- Valider les scènes générées sur le corpus de référence et vérifier
  l'édition, la relance, les erreurs et le contrôle des envois d'images.

## Priorité 37 : estimation de matériaux MaterialX

- À partir de l'apparence et de la texture visibles de chaque objet, proposer
  un graphe MaterialX éditable et ses paramètres, notamment couleur,
  rugosité et caractère métallique lorsque l'observation le permet.
  Distinguer autant que possible texture de surface, ombres et éclairage ;
  signaler les paramètres indéterminés et les approximations.
- Comparer les matériaux proposés au rendu de référence, permettre leur
  remplacement ou leur ajustement dans les éditeurs existants et conserver
  leurs affectations aux objets. Réutiliser la bibliothèque et les nœuds
  pris en charge par le moteur.
- Évaluer séparément la qualité des formes et celle des matériaux sur le
  corpus, notamment pour des apparences similaires obtenues sous des
  éclairages différents. Vérifier la validité des graphes et leur rendu.

## Priorité 38 : reconstruction à partir d'une vidéo

- Étendre le parcours à une vidéo locale : sélectionner des images et
  exploiter les vues disponibles pour améliorer les estimations de géométrie,
  caméra et matériaux. Distinguer déplacement de caméra et mouvement d'objet
  lorsque les observations le permettent.
- Étudier la reconstruction des transformations et animations observables
  dans le temps, sans supposer qu'une vidéo monoculaire permet de retrouver
  exactement les surfaces cachées ou la dynamique. Signaler les limites et
  laisser l'utilisateur corriger la scène et l'animation.
- Traiter la vidéo dans l'outil local avec progression, annulation et limites
  explicites de durée, mémoire et compatibilité. Étudier l'extraction locale
  d'images représentatives lorsque le modèle ne prend pas directement la
  vidéo en charge ; identifier les images transmises au service d'IA et
  demander l'accord nécessaire. Comparer plusieurs instants du rendu à leurs
  images de référence.
- Vérifier sur des séquences autorisées statiques et animées la cohérence
  temporelle, les erreurs et la possibilité de modifier la scène obtenue.

Pour chaque priorité terminée, fournir un script d'exemple dans
`examples/scripts/`, accessible depuis le menu Scripts, et intégrer son rendu
dans la section correspondante de [ROADMAP_DONE.md](ROADMAP_DONE.md).
