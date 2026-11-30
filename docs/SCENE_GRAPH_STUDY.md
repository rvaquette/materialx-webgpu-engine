# Étude : graphe de scène équivalent au script

## Recommandation

Adopter un **graphe de données typé de scène**, distinct du graphe MaterialX,
avec un ordre explicite pour les opérations à effets de bord. Le modèle relie
des références d’objets et de matériaux sans les copier ; ses nœuds de rendu
forment un petit workflow dont les sorties (image, capture ou fichier) sont
des valeurs typées. Le graphe représente une scène et son exécution, pas
l’arbre syntaxique JavaScript qui l’a éventuellement produite.

Ce modèle hybride répond mieux au besoin que les deux options extrêmes :

| Modèle | Atouts | Limites |
|---|---|---|
| Étendre seulement le graphe MaterialX | Réutilise les ports, types et éditeurs de shaders ; partage naturel des terminaux. | Ne peut pas représenter proprement les objets, les transformations, la scène, le backend ni les commandes de rendu et de sauvegarde. |
| Visualiser tout le JavaScript comme un AST | Fidélité apparente au texte ; peut montrer les expressions et le contrôle de flux. | Un AST n’est pas un modèle de scène ; les boucles, fonctions, mutations, appels dynamiques et effets de bord rendent l’édition visuelle opaque et la conversion fragile. |
| Graphe de scène typé (recommandé) | Références partagées, dépendances vérifiables, exécution explicite, conversions définies par un sous-ensemble. | Nécessite des nœuds d’adaptation pour les expressions et opérations non graphiques ; ne promet pas d’encoder tous les scripts. |

Ne pas remplacer l’éditeur de script ni le graphe de matériau : chacun reste
meilleur pour son domaine. Le graphe de scène doit composer leurs modèles et
les exposer comme des sous-graphes réutilisables.

## Modèle de données

- **Identité stable** : chaque nœud possède un identifiant indépendant de son
  titre et de sa position à l’écran. Un objet est une référence typée ; déplacer,
  masquer ou modifier le nœud source met à jour tous ses consommateurs.
- **Ports typés** : valeurs MaterialX (`float`, `integer`, `boolean`, vecteurs,
  couleurs, chaînes), terminaux shader (`surfaceshader`, `displacementshader`,
  `volumeshader`), références (`material`, `object`, `scene`, `camera`) et
  résultats d’opération (`render-result`, chemin de fichier). Une connexion
  n’est permise que si les types correspondent ou si un adaptateur explicite
  existe ; une entrée scalaire ne devient jamais implicitement un shader.
- **Shader et matériau** : un graphe MaterialX conserve ses nœuds et ses
  connexions. Un nœud de matériau regroupe les terminaux `surface`,
  `displacement` et, plus tard, volume ou autres terminaux. Plusieurs objets
  consomment la même sortie de matériau ; ils ne reçoivent pas des copies
  indépendantes.
- **Objets et scène** : les nœuds géométriques produisent des références
  d’objet. Les transformations, la visibilité et les affectations sont des
  entrées de ces objets. Une scène regroupe des références, et non des copies
  de géométries.
- **Workflow de rendu** : un nœud `Render` prend une scène, une caméra et les
  réglages explicites (backend, résolution, qualité) ; sa sortie est un
  résultat. Des nœuds `Capture`/`Save` consomment ce résultat. Les dépendances
  de données imposent les prérequis, tandis que les opérations à effets de bord
  gardent un ordre déterministe.
- **Cycles** : refuser les cycles dans les dépendances exécutables avant tout
  rendu et rapporter le nœud et le port impliqués. Les éventuels cycles
  temporels de simulation devront être des opérations d’état explicites, pas
  des boucles implicites du graphe.
- **Sous-graphes** : exposer des ports nommés, typés et documentés, avec des
  valeurs par défaut et une identité d’instance. Les sous-graphes MaterialX
  restent réutilisables comme unités de matériau ; les sous-graphes de scène
  pourront encapsuler des assemblages d’objets.

## Contrat de conversion

**Script vers graphe** analyse un sous-ensemble déclaratif par AST sans
exécution. Les créations, affectations et commandes sont représentées dans
leur ordre source, avec leurs références partagées. Les instructions non
représentables restent dans le texte ; leur présence verrouille le graphe et
produit un diagnostic. Ce n'est pas une conversion du JavaScript général.

Les modifications graphiques sont atomiques et réécrivent le script sans
l'exécuter. Elles conservent les instructions et commentaires non modifiés.
Le déplacement d'une instruction est refusé s'il casse les dépendances ou
franchit des effets dont l'ordre doit être conservé.

Une représentation intermédiaire commune pourra relier les deux interfaces,
mais elle doit distinguer les valeurs évaluables, les références de scène et
les actions. Le graphe ne doit pas être abaissé au seul document MaterialX,
qui ne contient ni le workflow de rendu ni le script JavaScript.

## UX et intégration

1. Garder les éditeurs script, graphe de matériau et graphe de scène dans le
   même espace de travail, avec sélection synchronisée et navigation vers la
   ligne source lorsqu’elle existe.
2. Afficher les ports compatibles, les valeurs par défaut et les références
   partagées ; distinguer visuellement les nœuds MaterialX, scène et actions.
3. Éditer un graphe sans exécution automatique. Prévisualiser les erreurs de
   type, entrées requises, cycles, ressources manquantes et capacités de
   backend ; le rendu n’est lancé qu’à la demande.
4. Les diagnostics portent un identifiant de nœud/port et, lors d’une
   conversion, la ligne du script ou le nœud MaterialX source. Les erreurs de
   compilation ne remplacent pas le dernier rendu valide.
5. L’animation doit être représentée par des nœuds de temps/courbe ou des
   valeurs échantillonnées reliées à la timeline. Une fonction JavaScript de
   rappel reste un élément script non convertible tant qu’elle n’a pas un
   équivalent typé.
6. Le partage de graphe et les sous-graphes doivent préserver les identifiants,
   les liens, l’ordre des actions et les références d’assets dans les projets.
   L’annuler/rétablir doit porter sur une transaction de graphe cohérente.

## État de l'éditeur de scène

L'onglet **Scène** représente les instructions de création, de propriété et
de commande. Les affectations d'initialisation sans ambiguïté sont affichées
sur leur objet ; les affectations répétées ou observées séparément restent
distinctes. Le modèle conserve l'ordre de toutes les instructions. Le catalogue
et les ports proviennent des définitions script et MaterialX. Les objets,
déformeurs et matériaux peuvent partager des références.
L'édition est disponible sur le canevas et dans le formulaire mobile. Les
changements acceptés sont immédiatement reportés dans le texte ; si celui-ci
change séparément, une nouvelle conversion est nécessaire.

Les fonctions SDF, boucles et autres constructions JavaScript arbitraires
restent en lecture seule. La validation graphique n'est pas une garantie
d'exécution : des nœuds incomplets peuvent être construits progressivement et
certaines contraintes de simulation, ressources et géométrie restent vérifiées
au lancement. Le brouillon, les scripts enregistrés et les projets conservent
un manifeste d'identité et la disposition ; le manifeste est refusé si son
script ou sa structure ne correspond plus. Un fichier `.js` ou un lien de
partage ne transporte que le code : un nouvel import peut attribuer d'autres
identifiants aux instructions anonymes. Les ressources et leurs données ne
sont pas embarquées par le graphe lui-même.

Reproduction :

```powershell
npm run script -- examples\scripts\p30bis-graphe-scene.js --out docs\images\p30bis
npx vitest run tests\materialx\scene-graph-general.test.ts
```

Le test vérifie notamment la conservation du code et des références, les
modifications, les dépendances et les diagnostics.
