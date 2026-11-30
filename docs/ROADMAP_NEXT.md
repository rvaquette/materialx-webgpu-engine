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
continuer à optimiser le runtime livré au navigateur.

## Priorité 36 : reconstruction éditable d'une scène depuis une image

Un [prototype local](RECONSTRUCTION.md) permet la sélection rectangulaire
des seuls objets à conserver, un masquage manuel complémentaire, l'analyse
Copilot avec accord explicite, la correction structurée et un rendu
comparatif. Les essais réels sur le corpus franchissent certains seuils
d'image après plusieurs tentatives, mais pas tous les seuils de matériaux.
Une proposition par cas du corpus a été rouverte et rendue. L'outil permet
aussi le rejet d'une partie, l'arrêt/relance de la comparaison et un affinage
local réversible par rendus successifs, sans nouvel envoi d'image.
Les IoU indicatives des propositions affinées dépassent 0,50 et les seuils
d'image sont franchis, mais les rugosités P30bis et P31 échouent encore
(écarts 0,38 et 0,75, maximum 0,20). La revue humaine des rectangles, les
budgets complets et les autres propositions restent à valider. Le masquage n'est pas une
segmentation automatique.

Le parcours local TripoSR dispose désormais d'un
[backend et d'une interface](RECONSTRUCTION.md#backend-local-triposr) :
masques indépendants par sélection, recadrages isolés, tâches annulables et
export GLB texturé importable dans le moteur. Il présente des objets isolés
côte à côte, sans reconstruire leur placement dans la photographie.
L'intégration ne clôt pas les critères de qualité et de ressources du pilote.
Un premier objet synthétique a réellement produit un GLB sur CPU en 140 s
avec une grille 64³ ; son import et sa réouverture portable sont vérifiés.
L'apparence reste imparfaite et ce temps n'inclut pas le parcours navigateur
complet : ne pas considérer ces mesures comme une clôture de P36.

Un [mode de préparation Hunyuan3D-2.1](RECONSTRUCTION.md#préparation-locale-hunyuan3d-21)
repère les sources locales fournies et les prérequis, sans import de leur code,
installation, téléchargement de poids ni inférence. La génération est refusée
explicitement, y compris si les modules et un gros GPU sont présents ;
aucun repli vers TripoSR. Ce diagnostic ne constitue ni un backend Shape/Paint
fonctionnel ni une validation des ressources ou des droits.

Les [résultats détaillés](RECONSTRUCTION.md#affinage-local-et-qualification-séparée)
et [scènes exactes](reconstruction-p36-local.json) distinguent réussite
fonctionnelle, échec de qualité et mesure manquante. Une amélioration
d'image ne garantit pas les bons paramètres physiques. L'étude TRELLIS
ne remplace pas une exécution sur un matériel adapté.
L'[exemple éditable](../examples/scripts/p36-reconstruction-editable.js)
est accessible dans le menu Scripts :

![Démonstration P36, reconstruction P32 affinée localement](images/p36/p36-reconstruction-editable.png)

- Depuis l'outil local, charger une image, identifier les objets visibles et
  proposer pour chacun une forme globale, une position et une échelle, ainsi
  qu'une caméra et un éclairage approximatifs. Commencer par un ensemble
  limité de formes et matériaux ; indiquer les objets que le système ne sait
  pas reconstruire. Approximer les objets complexes, notamment les humains,
  par des parties plus simples conservant leur appartenance à l'objet choisi.
- Évaluer, en complément des primitives, un modèle local de reconstruction
  par objet tel que [TripoSR](https://github.com/VAST-AI-Research/TripoSR) :
  suivre le [protocole d'étude](RECONSTRUCTION.md#étude--triposr-et-hunyuan3d-21-puis-reconnaissance-materialx),
  isoler et reconstruire chaque sélection, mesurer ses ressources et sa
  qualité, puis vérifier l'import et la persistance du maillage et de ses
  textures. Ne pas assimiler un maillage texturé à un graphe MaterialX
  éditable ou à un objet articulé.
- Comparer les possibilités de Hunyuan3D-2.1, notamment ses cartes PBR, mais
  ne pas l'utiliser ou l'intégrer avant vérification des droits : sa licence
  communautaire exclut notamment l'Union européenne et comporte d'autres
  restrictions. Tenir compte de ses besoins GPU annoncés.
- Évaluer aussi le chemin image-vers-GLB de TRELLIS utilisé par le
  [blueprint NVIDIA](RECONSTRUCTION.md#étude--blueprint-nvidia-et-trellis),
  sans régénérer la référence via le parcours texte-vers-image. Vérifier
  les ressources sur une machine adaptée, les versions et l'export texturé ;
  ne pas confondre atlas couleur et estimation des paramètres PBR.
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
  Pour les objets décomposés en primitives, conserver des matériaux éditables
  par partie et la cohérence de l'apparence entre les parties.
- Étudier séparément la photographie masquée et l'atlas éventuellement
  reconstruit par TripoSR ; signaler les faces et détails inventés, les ombres
  et reflets cuits, et préserver le matériau initial comme hypothèse
  réversible. L'analyse distante reste soumise à un accord explicite.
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
  Étudier des articulations et mouvements éditables pour les objets complexes
  approximés par plusieurs parties, sans inventer de mouvement absent des vues.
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
