# Poils et cheveux scriptés

`new HairSystem({ emitter, ... })` crée un objet de scène unique à partir de la
surface d'une primitive ou d'un maillage scripté. Les racines sont distribuées
par aire avec une graine reproductible ; chaque mèche est balayée en tube
triangulé. Le maillage porte des normales et des coordonnées `st` dont la
première composante suit la fibre. Il reçoit un matériau MaterialX comme les
autres objets de scène.

```js
coat = new HairSystem({
  emitter: animal,
  density: 900, length: 0.08, thickness: 0.005, seed: 21,
  orientation: [0, 0, 0], comb: [0.2, 0, 0],
  curvature: 0.4, waviness: 0.1, clumping: 0.3,
  segments: 5, material: furMaterial,
});
```

`density` est exprimée en mèches par unité d'aire locale. `length` et
`thickness` sont respectivement la longueur et le diamètre à la racine.
`orientation` ajoute un biais à la normale de la surface ; `comb` oriente la
courbure. `curvature` est bornée à `[0, 2]`, `waviness` et `clumping` à
`[0, 1]`. La graine doit être entière. `segments` va de 2 à 8 ; la tessellation
utilise trois côtés. Les limites sont de 5 000 mèches et 240 000 triangles par
système. Une densité qui dépasserait ce budget est rejetée au lieu d'allouer
une géométrie non bornée.

Le système produit un seul `Mesh` USD, sans prim indépendant par fibre. Les
backends raster, path tracing MaterialX et Disney consomment ce maillage par
les chemins géométriques ordinaires ; les mèches opaques contribuent aux
ombres et à la visibilité entre fibres. Il ne s'agit pas de courbes GPU
paramétriques : les `BasisCurves` USD importées sont également tessellées en
maillages par le chargeur de scène. Le path tracing MaterialX et Disney
calculent l'occlusion et les ombres avec ces triangles. Le forward raster de
scène utilise une carte de profondeur directionnelle pour les triangles opaques,
dont les mèches, sans lancer de rayons d'ombre. La transparence alpha et la diffusion multiple
dédiée aux cheveux ne sont pas ajoutées par `HairSystem`. Le shader est celui
du matériau MaterialX affecté ; un graphe de surface standard est utilisable,
et un graphe de type cheveux peut exploiter `st.x` comme direction de fibre.

Le système est statique : changer les paramètres ou l'émetteur dans le script
reconstruit son maillage ; aucune simulation, instanciation indépendante,
masque de densité, coiffage par brosse ou déformation animée des mèches n'est
fourni.

## Utilisation par script et par graphe

Les scripts complets [pelage court](../examples/scripts/p21-short-fur.js) et
[coiffure](../examples/scripts/p21-coiffure.js) rendent la même scène en raster
et en path tracing. Les variantes
[pelage pour le graphe](../examples/scripts/p21-fur-graph.js) et
[coiffure pour le graphe](../examples/scripts/p21-coiffure-graph.js) utilisent
le sous-ensemble déclaratif de l'éditeur **Scène** : importez leur script avec
**Script → scène** pour obtenir le nœud `HairSystem` relié à son émetteur et à
son matériau, puis ajustez ses paramètres et régénérez le script.

La conversion de scène est volontairement limitée au prototype de graphe
existant : deux sphères, un système de cheveux au plus, un matériau MaterialX,
caméra et capture PNG. Elle n'importe pas les lumières, environnements ou
expressions de script arbitraires. Le graphe modifie les paramètres du
système ; il ne représente pas encore une brosse ou un réseau libre de
plusieurs émetteurs.

## Limites des ombres raster

Une carte `depth32float` de 2048 × 2048 couvre les bornes des objets opaques
visibles ; elle est recalculée à chaque rendu, après changement de lumière,
transformation, visibilité ou géométrie. Elle ombre la première `DistantLight`
si des lumières surfaciques sont présentes, sinon la lumière directionnelle
utilisée par le fallback raster. Sans `DistantLight`, les lumières surfaciques
ne projettent pas d'ombre. Le fallback existant approxime les lumières ponctuelles
et spots sans lumière surfacique par une direction. Les autres lumières,
l'environnement et les volumes ne sont pas occultés.

La carte est filtrée sur 3 × 3 texels avec un biais fixe : résolution, aliasing,
fuites de lumière et auto-ombrage dépendent de la taille de la scène. Les
matériaux masqués et transmissifs ne projettent pas d'ombre ; les récepteurs
hors du volume des opaques ne sont pas ombrés. La passe de profondeur utilise
le maillage non déplacé : les cartes de displacement ne modifient pas l'ombre.
Pas de transparence, de pénombre physique, de cascades ni d'ombres de volumes.
Les exemples combinent une lumière surfacique avec une `DistantLight` afin que
la carte directionnelle projette l'ombre des mèches sur le sol. Le test navigateur
`tests/playwright/raster-fur-shadow.spec.ts` vérifie l'ombre sur le sol et ses
changements après déplacement des mèches et rotation de la lumière.

## Rendus vérifiés

Les scripts complets produisent leurs rendus raster et path tracing avec la
même géométrie triangulée :

| Exemple | Raster | Path tracing |
|---|---|---|
| [Pelage court](../examples/scripts/p21-short-fur.js) | ![Pelage court en raster](images/p21/p21-short-fur/p21-short-fur-raster.png) | ![Pelage court en path tracing](images/p21/p21-short-fur/p21-short-fur-pathtracing.png) |
| [Coiffure](../examples/scripts/p21-coiffure.js) | ![Coiffure en raster](images/p21/p21-coiffure/p21-coiffure-raster.png) | ![Coiffure en path tracing](images/p21/p21-coiffure/p21-coiffure-pathtracing.png) |

Reproduire les captures depuis la racine du dépôt avec
`npm run script -- examples/scripts/p21-short-fur.js examples/scripts/p21-coiffure.js --out docs/images/p21`.
