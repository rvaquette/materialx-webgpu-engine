# Référence des commandes de script

Liste complète de ce qu'un script de matériau peut utiliser. Le guide d'ensemble
(syntaxe, éditeur, exemples) est dans [SCRIPTING.md](SCRIPTING.md) ; le code est
dans [src/materialx/script-api.ts](../src/materialx/script-api.ts).
Pour distinguer les nœuds standard, les extensions et leur portabilité, voir
[MATERIALX_COMPATIBILITY.md](MATERIALX_COMPATIBILITY.md).
Pour qu'un agent IA sans accès au code écrive des scripts de scène, lui fournir la skill
[skills/materialx-scene-script/SKILL.md](../skills/materialx-scene-script/SKILL.md), puis
éventuellement ce document ; la skill est à mettre à jour avec cette référence.

Un script est du JavaScript (boucles, fonctions, `await`, objets). Les noms
ci-dessous sont fournis par le moteur ; tout autre nom non déclaré produit
l'erreur `xxx is not defined.`

**Sommaire** — [Nœuds](#nœuds-materialx) · [Valeurs et types](#valeurs-et-types) ·
[Opérateurs et Math](#opérateurs-et-fonctions-math) · [Conditions](#conditions-par-pixel) ·
[Matériaux](#matériaux-et-documents) · [Bibliothèques de scripts](#bibliothèques-de-scripts) · [Scène](#scène-et-objets) · [Primitives](#primitives-scène-par-script) · [Booléens](#opérations-booléennes) ·
[Shaders d'environnement et d'image](#shaders-denvironnement-et-dimage) · [Rendu](#rendu) ·
[Paramètres `render.*`](#paramètres-de-rendu-render) · [Enregistrement](#enregistrement-de-fichiers) ·
[Particules](#systèmes-de-particules) · [Animation et transformations](#animation-et-transformations) · [Lumières et caméra](#lumières-et-caméra) ·
[Variantes et paramètres](#variantes-usd-et-paramètres-de-matériau) · [Diagnostic](#messages-vérifications-et-diagnostic) ·
[Exécution](#règles-dexécution)

---

## Bibliothèques de scripts

`await loadScriptModule(url)` charge un fichier texte contenant un script qui se termine par
`return { ... }`. Il retourne cet objet, dont les fonctions peuvent créer des nœuds, utiliser les
opérateurs MaterialX et appeler l'API du script. Exemple de bibliothèque :

```js
makeScaledNoise = scale => {
  let noise;
  noise = new Noise3d("float");
  return noise.out * scale;
};
return { makeScaledNoise };
```

Le script appelant utilise `lib = await loadScriptModule("./mes-fonctions.js")`, puis
`lib.makeScaledNoise(0.5)`. Le chemin du premier chargement est relatif à l'URL de base du viewer ;
dans une bibliothèque, les chargements imbriqués sont relatifs à l'URL de cette bibliothèque.
Chaque appel crée une instance isolée : les variables de la bibliothèque ne masquent pas celles
du script appelant. Les imports circulaires pendant l'initialisation sont refusés. Les erreurs de
chargement et d'initialisation indiquent l'URL. Le débogueur ne fait pas de pas à pas dans les
bibliothèques ; les vérifications d'arrêt et de durée de validation restent actives.
Ce n'est pas un import ES : ne pas utiliser `import` ou `export`. Comme un script, une
bibliothèque s'exécute avec les permissions de l'application : ne charger que du code fiable.

La bibliothèque fournie `./script-modules/onelvxe-textures.js` charge un jeu ONELVXE local :

```js
textures = await loadScriptModule("./script-modules/onelvxe-textures.js");
maps = await textures.loadOnelvxeTextures(
  "./.cache/local-textures/ONELVXE/Metal/GreenPaintedMetal", "GreenPaintedMetal", "4k");
surface = new StandardSurface();
surface.base_color = maps.albedo.out * maps.ao.out;
surface.metalness = maps.metallic.out;
surface.specular_roughness = maps.roughness.out;
normal = new Normalmap();
normal.in = maps.normal.out;
surface.normal = normal.out;
```

Les trois arguments sont le répertoire du jeu, le préfixe des fichiers et la résolution.
Les six fichiers `DIF`, `AO`, `MTL`, `RGH`, `NRM`, `DSP` sont obligatoires et vérifiés par
requêtes HTTP `HEAD` : une carte absente arrête le script. Les nœuds retournés sont `albedo`
(sRGB), `ao`, `metallic`, `roughness`, `normal` et `height` (données linéaires). `normal` est
l'image brute : la raccorder à un nœud `Normalmap`. `height` peut alimenter `Bump` et
`Displacement`. La multiplication de l'albedo par l'AO est une approximation. Les textures ne
sont pas redistribuées ; créer la jonction décrite dans
[le README du studio](../scenes/disney-studio/README.md) et utiliser un serveur autorisant
ces requêtes. Modifier le chemin et le préfixe pour un autre jeu.

La même bibliothèque charge aussi un jeu sans jonction. Chaque fonction retourne les nœuds
ci-dessus, avec `setName` et `quality` :

| Appel | Source des textures |
|---|---|
| `await textures.importOnelvxeTextures("2k", slot)` | Ouvre le sélecteur de dossier et copie le jeu choisi, à la résolution demandée (ou à la seule présente), dans le stockage privé du navigateur (OPFS). Retourne `undefined` si la sélection est annulée. |
| `await textures.storedOnelvxeTextures(slot)` | Relit cette copie ; `undefined` s'il n'y en a pas. |
| `await textures.loadOnelvxeFolder(args.textures, "2k")` | Dossier passé en argument à `npm run script` (voir [Arguments](#arguments-de-ligne-de-commande)). |

`slot` est un nom facultatif qui sépare les copies de plusieurs scripts. Le sélecteur exige un
geste de l'utilisateur : appeler `importOnelvxeTextures` depuis un `addButton`. Les nœuds issus
d'une copie locale utilisent des URL `blob:`, valables pour la page courante seulement : ne pas
compter sur leur export en `.mtlx`. Voir `examples/scripts/green-painted-metal.js` et
`studio-textures.js`.

### Fumée et flammes simulées (`smoke-sim.js`)

`smokeSim` simule sur GPU la fumée (et les flammes) d'une source, qui contourne des obstacles
posés au-dessus d'un sol à `y = 0` :

```js
library = await loadScriptModule("./script-modules/smoke-sim.js");
smoke = library.smokeSim({
  source: { position: [0, 0.35, 0], radius: 0.4 },
  obstacles: [{ center: [0, 2, 0], radius: 0.65 }, { center: [-0.4, 3.7, 0], size: [1.4, 0.2, 1.4] }],
});
await setTime(4 * 24);
smoke.set({ wind: [1, 0, 0], fire: 4 });   // en cours de simulation, sans reconstruire la scène
```

| Réglage | Défaut | Rôle |
|---|---|---|
| `source` | `{ position: [0, 0.3, 0], radius: 0.35 }` | Émetteur sphérique. |
| `obstacles` | `[]` | 4 au plus : `{ center, radius }` (sphère) ou `{ center, size }` (boîte). |
| `wind` | `[0, 0, 0]` | Vent. |
| `speed`, `buoyancy` | 1,5 ; 5 | Vitesse à la source, poussée de l'air chaud. |
| `smoke`, `dissipation`, `heat` | 4 ; 0,25 ; 1,2 | Quantité émise, disparition, température. |
| `vorticity` | 10 | Force des petits tourbillons. |
| `absorption`, `color` | 4 ; gris clair | Opacité et couleur de la fumée. |
| `fire` | 0 | Intensité des flammes (4 : feu net). |
| `box`, `resolution`, `rate` | `{ min: [-2, 0, -2], max: [2, 6, 2] }` ; 96 ; 30 | Grille, cellules sur son plus grand côté, pas par seconde. Fixés à la création. |

La bibliothèque dessine elle-même le sol et les obstacles : les autres objets de la scène ne sont
ni vus par la fumée ni mélangés avec elle. La fumée s'estompe près des côtés et du haut de la
grille : agrandir `box` si un vent fort l'y pousse. Le rendu est prévu en raster. Exemple :
[`examples/scripts/smoke-obstacle.js`](../examples/scripts/smoke-obstacle.js) (flèches : vent,
F : flammes).

## Arguments de ligne de commande

`npm run script` accepte `--arg nom=valeur`, répétable. Le script les lit dans l'objet gelé
`args` (vide dans le viewer) ; les valeurs sont des chaînes.

```powershell
npm run script -- examples/scripts/studio-textures.js --out renders `
  --arg textures=D:\chemin\BlueJeans --arg resolution=2k --arg output=jean.png --arg samples=80
```

```js
samples = Number(args.samples || 128);
if (args.output) { await render(samples); await save(args.output); }
```

Une valeur qui désigne un fichier ou un dossier existant (chemin absolu ou contenant un
séparateur) est remplacée par une URL que le viewer peut lire ; un dossier répond la liste
JSON de ses fichiers (`{ "files": [...] }`, deux niveaux au plus). Les chemins ne sont pas
disponibles avec `--static`.

---

## Nœuds MaterialX

| Écriture | Effet |
|---|---|
| `x = new Classe()` | Crée un nœud de la catégorie MaterialX correspondante ; la variable donne son nom au nœud (`x`). |
| `new Classe("type")` | Variante par type de sortie, ex. `new Fractal3d("float")`. |
| `new Classe("ND_…")` | Variante par nom de NodeDef, ex. `new Mix("ND_mix_color3_color3")`. |
| `x.entree = valeur` | Valeur littérale d'une entrée (type vérifié, voir [Valeurs](#valeurs-et-types)). |
| `x.entree = y.sortie` | Connexion ; les types doivent être identiques. |
| `x.entree = y` | Connexion à la sortie unique de `y` (erreur si `y` a plusieurs sorties). |
| `x.sortie` | Référence à une sortie (`out`, `outr`…), à utiliser à droite d'un `=` ou dans une expression. |
| `x.entree` (lecture) | Valeur littérale assignée, la sortie connectée, ou `undefined`. |
| `x.colorspace = "srgb_texture"` | Attribut `colorspace` ; les espaces reconnus sont `srgb_texture`, `lin_rec709`, `g22_rec709`, `g18_rec709`, `rec709_display`, `acescg`, `lin_ap1`, `g22_ap1`, `g18_ap1`, `lin_srgb`, `adobergb`, `lin_adobergb`, `srgb_displayp3`, `lin_displayp3`, `lin_ap0_scene`, `lin_rec2020_scene`, `lin_ciexyzd65_scene`, `srgb_ap1_scene` et `data`. Les alias Color Interop sont détaillés dans [SCRIPTING.md](./SCRIPTING.md). |
| `String(x)`, `` `${x}` `` | Nom du nœud. |

- **Classes** : chaque catégorie des bibliothèques chargées (stdlib, pbrlib, cmlib, bxdf), en
  PascalCase : `standard_surface` → `StandardSurface`, `open_pbr_surface` → `OpenPbrSurface`,
  `image` → `Image`, `surfacematerial` → `Surfacematerial`. L'autocomplétion après `new` les liste.
- **Variante par défaut** d'un nœud polymorphe : la première sortie disponible dans l'ordre
  `color3`, `float`, `vector3`, `color4`, `vector2`, `vector4`, `integer`, `boolean`, puis le nom
  de NodeDef le plus court. Un type ou un NodeDef inconnu affiche la liste des types possibles.
- Appeler une classe sans `new` est une erreur.
- **Nommage** : un nœud créé dans une expression prend le nom de la variable qui la reçoit ;
  un nœud jamais affecté à une variable prend le nom de sa catégorie. Les doublons reçoivent un
  suffixe `_2`, `_3`…
- Sans `Surfacematerial`, l'export ajoute un `surfacematerial` nommé `material` relié au dernier
  shader de surface.

### Préréglages de surfaces complexes

Les NodeDefs fournis par le moteur sont aussi instanciables par leur classe PascalCase :
`Water`, `WaterCaustics`, `Lava`, `Fire`, `Smoke`, `Clouds`, `Ice`, `Mud` et `WetSand`.
Leurs entrées sont validées et complétées automatiquement, comme celles des autres nœuds.

| Classe | Entrées principales |
|---|---|
| `Water` | `speed`, `scale`, `waveHeight`, `color`, `foamColor`, `absorptionColor`, `depth`, `roughness`, `ior` |
| `WaterCaustics` | `color`, `scale`, `speed`, `intensity` |
| `Lava` | `speed`, `scale`, `crustColor`, `temperature`, `emission`, `relief` |
| `Fire` | `density`, `scale`, `speed`, `temperature`, `emission`, `radius`, `centerHeight`, `center` |
| `Smoke` | `density`, `scale`, `speed`, `wind`, `spread`, `albedo`, `color`, `anisotropy`, `center` |
| `Clouds` | `coverage`, `density`, `scale`, `speed`, `profile`, `baseHeight`, `center`, `radius`, `wind`, `color`, `anisotropy` |
| `Ice` | `color`, `roughness`, `depth`, `inclusionScale` |
| `Mud`, `WetSand` | `color`, `wetColor`, `wetness`, `scale`, `roughness` |

`Water` et `Lava` sont des matériaux de surface ; `Fire`, `Smoke` et `Clouds` sont des
matériaux de volume à affecter à une primitive `Volume`. Pour ces derniers, `center` donne
le centre mondial XZ de la forme ; `Clouds.radius` (5 par défaut) est le rayon mondial du disque de la couche, estompé sur sa moitié extérieure (coverage est un seuil : plus il est élevé, moins il y a de nuages) ; `Clouds.baseHeight` est l'altitude mondiale du bas de
la couche et `Fire.centerHeight` celle du centre de la flamme. Aligner ces valeurs sur la
primitive lorsque la scène est déplacée. `Clouds.profile` vaut `0` (cumulus), `1` (stratus)
ou `2` (cirrus). `WaterCaustics` projette un motif émissif animé, décoratif et destiné
au raster ; le path tracer calcule les caustiques physiques (voir plus bas).

Les horloges `time`/`frame` des volumes sont mises à jour par `setTime()` :
le champ de coefficients est réévalué et la grille volumique reconstruite,
même lorsque la primitive reste immobile. Les flammes et les panaches utilisent
une déformation bruitée de leur enveloppe ; les nuages adaptent aussi l'échelle
directionnelle du bruit au profil. La lave et le motif de caustiques utilisent
la différence des deux distances Worley les plus proches, et non une couleur
aléatoire par cellule. Boue et sable mouillé combinent masque d'humidité,
normales de détail et couche réfléchissante.

Le raster marche les volumes avec une diffusion multiple approchée : à la
diffusion simple s'ajoutent trois octaves (anisotropie et épaisseur optique
d'ombre divisées par deux à chaque ordre, poids proportionnel à l'albédo). Elles
ne restituent que la lumière atténuée sur le chemin d'ombre : nulles dans un
milieu mince ou absorbant, elles atteignent la limite de diffusion (trois fois la
diffusion simple) au cœur d'un nuage. Les nuages raster sont ainsi à quelques
pourcents du path tracer, au lieu d'apparaître gris foncé. L'éclairage ambiant
est atténué selon deux directions ciel/sol, sans intégration complète du ciel.
Le path tracer utilise la diffusion multiple Henyey-Greenstein, sans multiplier
artificiellement la densité des nuages pour simuler un effet « powder ».
Les surfaces reçoivent aussi l'émission réelle des volumes : sélection par
puissance et échantillonnage des cellules proportionnel à la luminance émise,
avec une composante uniforme conservant le support des cellules peu lumineuses.
Les chemins caméra, spéculaires et diffusés dans le volume intègrent directement
l'émission ; les chemins de surface déjà couverts par cet échantillonnage ne la
comptent pas une seconde fois. La lumière ponctuelle de l'exemple de feu est
réservée au raster et désactivée en path tracing. `p17-emissive-volume.js`
illustre cet éclairage sans lumière de substitution ni environnement lumineux.

Les exemples de nuages utilisent un `DistantLight` solaire, et non une lumière
ponctuelle proche du panache : cette dernière surexposait la diffusion multiple
et augmentait fortement sa variance. Le soleil directionnel n'a pas de
décroissance en distance ; le ciel fournit l'éclairage diffus, sans second
soleil émissif. Le PT des exemples utilise 1 024 échantillons et une profondeur
de 24 sur ordinateur (128 échantillons sur mobile), sans changer l'exposition.
Lors d'un retour du PT au raster, `save()` attend aussi la préparation des
pipelines raster, puis rend dans une texture hors écran avant de capturer
l'image : la capture ne dépend pas de la conservation du tampon du canvas.

Les volumes peuvent se superposer ou s'imbriquer, y compris plusieurs instances
du même matériau, sur les deux moteurs : chaque instance est suivie séparément,
extinction et émission s'additionnent, et une collision de diffusion conserve
l'anisotropie du volume qui l'a produite. Le raster additionne de même les
coefficients le long de sa marche et de ses rayons d'ombre.
`p17-fire-smoke-light.js` fait ainsi envelopper la pointe de la flamme par la
fumée.

Les caustiques de l'eau sont calculées physiquement par le path tracer : sous
un soleil de taille angulaire non nulle (`sunAngularDiameter`), la lumière
focalisée par la houle atteint le fond par l'estimation directe à travers la
transmission rugueuse de l'interface. `p17-caustics.js` les montre à 256,
1 024 et 4 096 échantillons ; l'écart à l'image de référence décroît en
1/√N. Les houles longues ou très rugueuses focalisent loin sous la surface et
produisent peu de contraste sur un fond proche. Une source ponctuelle ou un
`DistantLight` sans taille ne donne pas de caustiques réfractées : aucun chemin
échantillonné ne peut l'atteindre à travers une interface lisse. `WaterCaustics`
reste un motif décoratif pour le raster. Le feu représente une flamme lumineuse
de suie (corps noir orange/jaune), pas une simulation chimique de flamme bleue.

## Valeurs et types

| Type d'entrée | Valeurs acceptées |
|---|---|
| `float` | nombre fini |
| `integer` | entier |
| `boolean` | `true` / `false` |
| `string`, `filename` | chaîne (chemins relatifs résolus par rapport à la page) |
| `color3`, `vector3` | tableau de 3 nombres, ou un nombre répété |
| `color4`, `vector4` | 4 nombres, ou un nombre |
| `vector2` | 2 nombres, ou un nombre |
| `matrix33`, `matrix44` | 9 / 16 nombres, ou un nombre |
| `surfaceshader`, `BSDF`, `EDF`, `material`… | connexion uniquement (`x.entree = y.out`) |

Une entrée inconnue, un mauvais type ou une connexion entre types différents arrêtent le script
avec la ligne fautive.

## Opérateurs et fonctions Math

Sur des **sorties de nœud**, ces écritures créent des nœuds ; sur des nombres ou tableaux,
elles calculent normalement (composante par composante pour les tableaux).

| Script | Nœud créé |
|---|---|
| `a + b`, `a - b`, `a * b`, `a / b`, `a % b`, `a ** b` | `add`, `subtract`, `multiply`, `divide`, `modulo`, `power` |
| `a += b` (et `-=`, `*=`, `/=`, `%=`, `**=`) | même nœud, réaffecté à `a` |
| `-a` | `multiply` par -1 |
| `Math.sin` `cos` `tan` `asin` `acos` | `sin`, `cos`, `tan`, `asin`, `acos` |
| `Math.atan2(y, x)` | `atan2` |
| `Math.abs` `floor` `ceil` `round` `sqrt` `exp` `log` `sign` | `absval`, `floor`, `ceil`, `round`, `sqrt`, `exp`, `ln`, `sign` |
| `Math.pow(a, b)` | `power` |
| `Math.min(a, b, …)`, `Math.max(a, b, …)` | `min`, `max` (chaînés au-delà de 2 arguments) |

Les autres membres de `Math` (`Math.PI`, `Math.random()`…) restent ceux de JavaScript. La
variante est choisie d'après les types : couleur × `float` → variante `…FA` ; à défaut, les
opérandes d'une opération commutative sont échangés ou un nœud `convert` est inséré.

## Conditions par pixel

| Script | Nœuds |
|---|---|
| `a > b ? x : y` | `ifgreater(value1=a, value2=b, in1=x, in2=y)` |
| `a < b ? x : y` | `ifgreater` avec `value1`/`value2` échangés |
| `a >= b`, `a <= b` | `ifgreatereq` |
| `a == b`, `a === b` | `ifequal` |
| `a != b`, `a !== b` | `ifequal` avec les branches échangées |
| comparaison utilisée comme valeur | nœud de sortie `boolean` (`ifgreater`, `ifgreatereq`, `ifequal` ; `not(ifequal)` pour `!=`) |
| `c1 && c2`, `c1 \|\| c2`, `!c` | `and`, `or`, `not` |
| `cond ? x : y` sur une sortie `boolean` | `ifequal(cond, true)` |

Les comparaisons portent sur des valeurs `float`, `integer` ou `boolean`. `if`, `while`, `for`
s'exécutent à la construction du graphe : une condition sur une sortie de nœud y est refusée
(« evaluated per pixel »). Sans sortie de nœud, `?:`, `&&`, `||` gardent leur sens JavaScript.

## Matériaux et documents

| Fonction | Retour | Effet |
|---|---|---|
| `await load("chemin.mtlx")` | nœud matériau | Ajoute au script les nœuds du document (nodegraphs aplatis, `xi:include` intégrés, textures en URL absolues) et retourne son `surfacematerial` (ou son dernier shader). |
| `material("/objet")` | nœud matériau | Importe le matériau courant de l'objet tel que le moteur l'a résolu ; modifiable puis réaffectable. |
| `node("nom")` | nœud | Nœud du script par son nom (ex. un nœud issu de `load`). |
| `await assign("/objet", m)` | — | Affecte `m` à l'objet : shader de surface ou `surfacematerial` du script (avec ses nœuds en amont), ou chemin `.mtlx` (`"doc.mtlx#matériau"` pour en choisir un). |

Avec `VITE_SCENE_ASSET_BASE_URL`, les ressources sous `scenes/` et
`examples/scenes/` sont résolues dans le pack configuré pour ces commandes,
les textures, `importMesh` et `loadVelocityField`. Les URL externes restent
inchangées, sauf les anciennes URL localhost de ces répertoires qui sont
redirigées ; sans configuration, les chemins restent locaux.

## Tissus et corps mous (`physics`)

`await physics({ bodies, colliders, duration, floor, gravity, wind })` simule avec
[Rapier](https://rapier.rs) (CPU, WebAssembly) et retourne un tableau d'objets scriptables, un par
corps, dans l'ordre de `bodies`. Chaque objet est un maillage animé (un échantillon par code
temporel, 24 par seconde) lu par la barre de temps, `video()` et l'export USD. La simulation est
déterminée à l'appel : modifier ensuite un obstacle ne la recalcule pas.

| Réglage | Défaut | Rôle |
|---|---|---|
| `duration` | 3 | Secondes simulées (≤ 20). |
| `floor` | 0 | Hauteur du sol ; `null` : pas de sol. |
| `gravity` | `[0, -9.81, 0]` | |
| `wind` | `[0, 0, 0]` | Vitesse de l'air ; agit sur les tissus. |
| `colliders` | `[]` | Objets de la scène servant d'obstacles. Les `translateKeyframes` d'une sphère sont suivies. |

| Corps | Réglages |
|---|---|
| `{ type: "cloth" }` | `size` (côté ou `[largeur, profondeur]`, 2), `segments` (24 ; 2 à 64), `position` (centre, `[0, 2, 0]`), `rotation` (degrés autour de Y), `vertical`, `pin` (`"none"`, `"corners"`, `"topCorners"`, `"edge"` : premier bord (haut), `"side"` : côté gauche), `mass` (0,5), `stiffness` (0 à 1 ; inextensible sans valeur), `selfContact` (`true`), `textureSize` (1). |
| `{ type: "soft", object }` | Volume plein : `stiffness` (0,5 ; 0 gelée, 1 ferme), `mass` (1), `resolution` (6 ; 2 à 16 cellules). |
| `{ type: "balloon", object }` | Peau creuse à volume conservé : `stiffness`, `mass` (0,5), `pressure` (1). |

`object` est une primitive ou un maillage importé fermé, sans déformeur ni animation ; il est
remplacé par l'objet retourné, qui garde son matériau. Exemple :
[`examples/scripts/physics-soft-bodies.js`](../examples/scripts/physics-soft-bodies.js).

## Scène et objets

| Fonction | Retour | Effet |
|---|---|---|
| `await scene("./scenes/….usda")` | — | Charge une scène (USD, glTF/GLB, `scene.json` précompilé). Les objets du script créés ensuite s'y ajoutent (voir [Primitives](#primitives-scène-par-script)). |
| `objects()` | `string[]` | Chemins des objets de la scène (après `scene()`, ceux de la scène chargée puis ceux du script). |
| `setTransform("/objet", matrice)` | — | Matrice 4×4 en colonnes (16 nombres) ; sans matrice : transformation de la scène. |
| `setVisibility("/objet", visible)` | — | Masque (`false`) ou affiche ; sans valeur : visibilité de la scène. |
| `await scoreImage("partition.musicxml", { animation: true, paperTexture: "papier.jpg", midi: "performance.mid" })` | `{ image, width, height, animation }` | Grave une partition MusicXML ou MXL en thème sombre et extrait les notes ainsi que les lignes de portée. `paperTexture` applique une texture d'image sous la gravure. `excerptSeconds` limite une animation à une durée finissant sur une barre de mesure ; `excerptMeasures` garde les N premières mesures (exclusif avec `excerptSeconds`). `vector: true` grave en SVG et retourne les contours de chaque élément dans `animation.glyphs`. `midi` aligne les temps, durées et vélocités MIDI sur les notes MusicXML. Sans `animation`, retourne une partition classique et ses dimensions. Ne joue pas de son. |
| `sound = new SoundShader({ code, notes: score.animation.notes }); await soundtrack(sound)` | — | Joue un shader de son WGSL sur la barre de temps et dans les vidéos exportées (voir [Son](#son-soundshader)). Le bouton « Play with sound » démarre la lecture après le clic utilisateur, et le bouton « Sound on / Sound off » voisin coupe ou rétablit le son sans arrêter la lecture. `soundtrack(null)` retire le son. |
| `analysis = await soundAnalysis(sound)` | `{ rate, bands, frames, duration, level(t), spectrum(t, x), frequency(x) }` | Niveau et spectre d'un `SoundShader` à chaque instant, dans [0, 1] (voir [Analyse du son](#analyse-du-son-visuels-audio-réactifs)). |
| `room = await roomAcoustics({ source, listener, rays })` | `{ bands, rt60, lineOfSight, escaped, rays }` | Temps de réverbération de la scène par lancer de rayons sonores, en trois bandes (voir [Acoustique de salle](#acoustique-de-salle-lancer-de-rayons-sonores)). |

Avec `animation: true`, `animation` contient `tempo` (noires par minute),
`tempoDefault` (vrai si le tempo de 120 a été utilisé par défaut), `staffLines`
(ordonnées normalisées des lignes de portée) et `notes`.
Chaque note contient `x` et `y` normalisés sur l'image, `time` et `duration`
en secondes, `midi`, `part` et `voice`. Les nuances MusicXML de la portée de la
voix donnent une `velocity` normalisée entre 0 et 1 : `<sound dynamics>` (pourcentage
de la vélocité forte 90), sinon la nuance écrite (p 0,42 ; mf 0,66 ; f 0,78…) ;
les soufflets crescendo/diminuendo interpolent jusqu'à la nuance suivante, ou de
±0,15 sans elle. Avec MIDI, les notes appariées prennent la vélocité MIDI ; les
notes simultanées restent distinctes.
Les pistes MIDI sont associées aux parties par nom/id, puis par ordre lorsque
leurs nombres correspondent. Les notes sont appariées par hauteur et ordre
d'occurrence. En cas d'ambiguïté de partie, l'appariement global par hauteur et
ordre est signalé dans `animation.diagnostics`. Les notes MusicXML sans MIDI
conservent leur temps MusicXML ; les notes MIDI sans position MusicXML sont
ignorées et signalées. Le tempo MIDI remplace celui de MusicXML ; sans tempo
MIDI explicite, le défaut est 120 noires/minute.
Un `SoundShader` lit `time`, `duration`, `midi` et la vélocité (1 par défaut)
de ces notes (`notes`) pour les jouer.
Les fichiers MIDI Standard format 0 et 1 avec division en ticks par noire sont
pris en charge ; les divisions SMPTE ne le sont pas. La partition est gravée sur une portée horizontale par instrument, dans une
image de 8 192 pixels maximum par dimension (sans limite avec `vector: true`).

Les notes sont celles de l'interprétation, dans l'ordre de lecture de
OpenSheetMusicDisplay :

- **reprises**, fins alternatives, D.C., D.S., coda et Fine rejouent les notes
  gravées : une note reprise garde sa position et revient plus tard dans `notes` ;
- **changements de tempo**, n'importe où dans la partition (décalage compris) ;
  à travers un saut, le tempo du point de départ s'applique ;
- **liaisons** : une note liée est un seul événement ; **tuplets** à leur durée réelle ;
- **point d'orgue** : la note ou le silence est doublé (au plus 3 secondes) et
  tout ce qui suit est décalé d'autant ;
- **arpège** : les notes de l'accord entrent l'une après l'autre (vers le haut,
  ou vers le bas pour un arpège descendant), en au plus la moitié de l'accord ;
- **notes d'agrément** : jouées brièvement juste avant leur note principale, à
  leur propre position ;
- **ornements** : trille (alternance avec la note supérieure), mordants et
  grupettos (y compris retardés), en notes rapides sur la position de la note ;
  la voisine est diatonique naturelle, ou suit l'altération de l'ornement ;
- **transposition** (`<transpose>`) : la hauteur MIDI est celle qui sonne ;
- **notes sans hauteur** (percussions) : hauteur de leur position d'affichage ;
- **mesures répétées** (`measure-repeat`) : les notes de la mesure d'origine,
  déplacées sur la mesure répétée ; **silences multi-mesures** à leur durée ;
- **notes masquées** (`print-object="no"`) : jouées à la position de la note
  précédente de la même voix.

Avec `vector: true`, la partition est gravée en SVG, sans limite de largeur, et
sans numéros de mesure, indications métronomiques, noms de parties ni textes ;
`image` en reste un aperçu réduit à 8 192 pixels au plus. `staffLines` provient
directement des lignes vectorielles. `animation.glyphs` liste un élément gravé
par entrée `{ kind, contours }` : `kind` vaut `notehead`, `stem`, `flag`, `beam`,
`ledger`, `staff`, `barline`, `clef`, `keysignature`, `timesignature`, `tie`,
`pedal`, `brace`, `connector`, `wedge`, `modifier` (points, altérations) ou
`other`. Les contours `[x0, y0, x1, y1, …]` sont fermés, dans les mêmes
coordonnées normalisées que les notes, et remplis par la règle pair-impair ; un
trait est converti en un rectangle par segment. Ils s'utilisent directement
comme `shapes` d'une `Extrusion`.
L'exemple utilise la texture Paper001 d'ambientCG, distribuée sous CC0 :
[fiche de l'asset](https://ambientcg.com/view?id=Paper001) et
[licence](https://docs.ambientcg.com/license/).

## Primitives (scène par script)

| Écriture | Effet |
|---|---|
| `x = new Sphere()` | Crée une primitive ; la variable donne son nom à l'objet (`/World/x`). |
| `new Cube({ size: 2, material: m })` | Propriétés données à la création (mêmes noms que ci-dessous). |
| `x.radius = 0.5` | Modifie une propriété ; la lecture retourne la valeur courante (ou la valeur par défaut). |
| `x.material = m` | Matériau : shader de surface ou `surfacematerial` du script (avec ses nœuds en amont), ou chemin `.mtlx` ; `undefined` le retire. Un chemin prend le premier matériau du document, ou celui nommé après `#` : `"materials.mtlx#conductor_tint"`. Le document est utilisé tel quel par le moteur : les matériaux que le script ne sait pas construire (Lama…) restent utilisables ainsi. |
| `x.deform = (p, uv, n) => [x, y, z]` | Déplace chaque sommet (position, coordonnées de texture, normale) ; les normales sont recalculées. |
| `x.deformers = [twist, wave]` | Applique une pile ordonnée de déformeurs spatiaux aux primitives ou maillages importés, après `deform`. |
| `x.path` | Chemin de l'objet dans la scène. |
| `x.remove()` | Supprime l'objet ; le modifier ensuite est une erreur. |

| Classe | Propriétés (valeurs par défaut) |
|---|---|
| `Sphere` | `radius` (0,5), `resolution` (48), `translateKeyframes`, `visibilityKeyframes`, `scaleKeyframes` |
| `PointLight` | `color` (ambre), `intensity` (20), `exposure` (0), `radius` (0,1), `translate` |
| `DistantLight` | `color` (blanc), `intensity` (1), `exposure` (0), `rotate` ; rayons parallèles suivant l'axe local −Z, position sans effet |
| `SpotLight` | `intensity`, `exposure`, `color`, `decayRate`, `innerAngle`, `outerAngle` (demi-angles en degrés), `translate`, `rotate` |
| `SphereLight`, `RectLight`, `DiskLight`, `CylinderLight` | Sources physiques UsdLux ; `intensity`, `exposure`, `color`, `translate`, `rotate`, dimensions `radius`, `width`, `height` ou `length` suivant la forme |
| `DomeLight` | Environnement uniforme ou carte latlong `texture` (`.hdr` ou `.exr` ; un chemin relatif suit l'URL de la page, comme `load()`), avec `color`, `intensity`, `exposure`, `rotate` |
| `Cube` | `size` (1), `resolution` (1) |
| `Cylinder`, `Cone` | `radius` (0,5), `height` (1), `axis` (`"Y"`), `resolution` (48) ; `visibilityKeyframes` et `scaleKeyframes` sur les cylindres ; sommet du cône vers +`axis` |
| `Capsule` | `radius` (0,25), `height` (0,5 : partie cylindrique), `axis`, `resolution` (48) |
| `Torus` | `radius` (0,5), `minorRadius` (0,15), `axis`, `resolution` (48) |
| `Plane` | `width` (1), `length` (1), `axis` (normale), `resolution` (1), `maxEdgeLength` (0 : désactivé), `maxScreenEdgeLength` (0 : désactivé), `vertexBudget` (65 536) |
| `Disk` | `radius` (0,5), `axis` (normale), `resolution` (48) |
| `Sdf` | `field` (requis), `resolution` (32 ; 12 à 96), transformation, visibilité et matériau |
| `ImplicitSurface` | `sdf` (WGSL, requis), `bounds` (requis), `maxSteps` (256), `precision` (0,0005), `stepScale` (1), `normalEpsilon` (0,0005), `follow` (false), `simulation`, `sound`, `base` (maillage ancré, voir [Champ ancré](#champ-ancré-à-un-maillage-base--creux-et-reliefs-exacts)), transformation, visibilité et matériau ; champ animé évalué sur GPU (voir [Surfaces implicites GPU](#surfaces-implicites-gpu-animées-implicitsurface)) |
| `Extrusion` | `shapes` (requis), `width` (1), `length` (1), `depth` (0,01), `visibilityKeyframes`, `scaleKeyframes` ; contours plans extrudés selon +Y |
| `Tube` | `points` (requis), `radius` (0,01), `resolution` (8 ; 3 à 64), `visibilityKeyframes`, `scaleKeyframes` ; tube ouvert le long d'une polyligne |

Pour une `Sphere`, une `PointLight` ou une `SphereLight`,
`translateKeyframes = [{ time: 0, translate: [0, 0, 0] }, { time: 24, translate: [1, 0, 0] }]`
anime la translation, et
`visibilityKeyframes = [{ time: 0, visible: true }, { time: 24, visible: false }]`
anime la visibilité d'une sphère, d'un cylindre, d'une extrusion, d'un tube ou d'un
`Volume` (feu, fumée…), et
`scaleKeyframes = [{ time: 0, scale: 0.1 }, { time: 24, scale: [3, 1, 3] }]`
l'échelle des sphères, cylindres, extrusions et tubes (un facteur ou trois),
appliquée après la translation ; le champ d'un volume reste à sa place et à sa
taille d'origine. Les temps sont des codes USD
(24 par seconde par défaut), strictement croissants ; chaque tableau comporte
de 2 à 10 000 clés, ou est vide pour supprimer l'animation. La translation
et l'échelle sont interpolées linéairement, la visibilité change par paliers. Une sphère animée ne
peut pas servir d'opérande booléen, de prototype scatter/particules ou
d'émetteur de cheveux.

Propriétés communes des primitives géométriques : `translate` (`[0, 0, 0]`), `rotate` (degrés
autour de X, puis Y, puis Z), `scale` (nombre ou `[x, y, z]`), `visible` (`true`), `material`,
`deform` et `deformers`. `Sdf` accepte les quatre premières propriétés et `material`, mais pas
`deform` ni `deformers`. `PointLight` expose `translate`, `rotate`, `visible`, `color` (trois composantes
non négatives), `intensity` (finie et positive ou nulle), `exposure` (stops) et `radius` (strictement
positif) ; elle est exportée comme un prim USD `PointLight` et éclaire en raster comme en path tracing.

- `resolution` : segments autour de l'axe (minimum 3) pour les formes rondes, subdivisions par
  côté (minimum 1) pour `Cube` et `Plane` ; au plus 1024. Les longueurs sont strictement positives
  et `axis` vaut `"X"`, `"Y"` ou `"Z"`.
- Pour `Plane`, `maxEdgeLength` adapte la grille afin qu'aucune arête de triangle ne dépasse cette
  longueur en espace objet ; `0` conserve la grille déterminée par `resolution`. Quand cette
  adaptation est active, `vertexBudget` borne le nombre de sommets (4 à 1 000 000) ; une demande
  qui dépasserait ce budget est rejetée.
- `maxScreenEdgeLength` choisit le mode caméra : il borne la longueur projetée des arêtes en pixels,
  puis le viewer recalcule la grille après un changement de caméra, de projection, de transformation
  d'objet ou de résolution. Les deux modes adaptatifs sont exclusifs et partagent `vertexBudget`.
- **Scène** : sans `scene()`, les primitives forment une scène USD en mémoire (`/World/<nom>`,
  matériaux sous `/World/Looks`) qui remplace la scène affichée ; un `scene(...)` ultérieur la
  remplace à son tour (ses primitives ne sont alors plus modifiables).
- **Ajout à une scène chargée** : les objets créés après `scene(...)` (primitives, lumières,
  `ImplicitSurface`, `importMesh`, booléens, dispersions…) s'ajoutent à la scène chargée (USD,
  glTF/GLB) au lieu de la remplacer. La scène est rechargée depuis sa source avec ces objets sous
  son `/World`, en gardant la caméra, le temps, les `assign`, `setTransform`, `setVisibility`,
  lumières modifiées et paramètres de matériau de ses propres objets. Les noms des enfants de
  `/World` de la scène sont réservés (`ball` devient `ball_2` si la scène a déjà `/World/ball`) ;
  un matériau du script dont le nom existe déjà sous `/World/Looks` est renommé. Les positions
  sont en coordonnées monde de la scène (sans conversion `upAxis`/`metersPerUnit`), même si elle
  transforme `/World`. Une scène compilée est rechargée depuis sa source USD (`materialx:source`) ;
  un `scene.json` seul est refusé, comme un second `DomeLight` dans une scène qui en a déjà un.
  Supprimer tous les objets du script rend la scène d'origine. `save("x.usda")` n'écrit que les
  objets du script.
- **Mise à jour** : les modifications sont envoyées au viewer avant la commande suivante
  (`render`, `save`, `setCamera`, réglage `render.*`…) et à la fin du script. Si seuls
  `translate`, `rotate`, `scale` ou `visible` ont changé, les objets sont déplacés sans
  rechargement ; sinon (forme, résolution, matériau, valeurs de ses nœuds, `deform`, ajout ou
  suppression) la scène est reconstruite en gardant la caméra.
- **Matériau par défaut** : sans `material`, l'objet reçoit un `standard_surface` par défaut.
- **Noms** : `Plane` couvre les grilles. Deux classes de scène portent le nom d'un nœud de la
  bibliothèque standard, `Volume` (nœud `volume`) et `Difference` (composition `difference`) :
  elles créent le nœud MaterialX quand elles reçoivent son type, par exemple
  `new Volume("material")` ou `new Difference("color3")`. Si une bibliothèque chargée définit un
  autre nœud de même nom de classe qu'une primitive, la primitive l'emporte et `log` le signale.
- `objects()` retourne les chemins des primitives tant que la scène scriptée est affichée (après
  `scene()`, ceux de la scène chargée suivis de ceux du script) ;
  `setTransform`, `assign`… acceptent ces chemins (un `assign` est perdu à la reconstruction
  suivante : préférer `x.material`).

```js
surface = new StandardSurface();
surface.base_color = [0.8, 0.2, 0.1];
floor = new Plane({ width: 6, length: 6 });
ball = new Sphere({ radius: 0.5, translate: [0, 0.5, 0], material: surface });
setCamera({ eye: [3, 2, 4], target: [0, 0.3, 0], fov: 40 });
await render(64);
await save("primitives.usda");   // scène USD + ses documents MaterialX
```

`examples/scripts/theiere-anneau-sdf.js` charge la théière dorée RenderMan (USD, avec ses
matériaux, lumières et caméra) puis lui ajoute une auréole `ImplicitSurface` (SDF évalué sur GPU)
autour du bouton du couvercle et une sphère de verre :

```js
await scene("./scenes/pathtracer/renderman_teapot_gold.usda");
halo = new ImplicitSurface({ bounds, sdf });   // champ WGSL, coordonnées monde de la scène
halo.material = blue;
marble = new Sphere({ radius: 0.025, translate: [0.02, 0.025, 0.1], material: glass });
log(objects());   // /World/Geometry/Teapot, …, /World/halo, /World/marble
```

![Théière USD chargée avec une auréole SDF et une sphère ajoutées par le script](images/overlay/theiere-anneau-sdf.png)

### Extrusions et tubes

`new Extrusion({ shapes, width, length, depth, material })` extrude des contours plans de
y = 0 à y = `depth`. Chaque forme de `shapes` est une liste de contours `[u0, v0, u1, v1, …]` :
un contour inclus dans un nombre impair d'autres contours de la même forme est un trou. Les
formes distinctes peuvent se superposer. Les coordonnées sont placées comme une image sur un
`Plane` : `x = (u − ½) × width` et `z = (v − ½) × length`, et `st` suit la même projection. Les
faces latérales gardent une normale lisse entre segments séparés de moins de 50°.

`new Tube({ points, radius, resolution, material })` construit un tube ouvert autour de la
polyligne `[[x, y, z], …]`, avec un repère transporté sans torsion. `st.s` va de 0 à 1 selon
l'indice du point et `st.t` fait le tour du tube : si les points sont échantillonnés à
intervalle régulier, un matériau peut retrouver l'instant de chaque point et masquer une
traînée selon son âge avec le nœud `time`. Les deux maillages sont limités à 4 000 000 de
sommets et se comportent comme des maillages importés (déformeurs, booléens, export USD
`Mesh` avec `engine:primitive` = `extrusion` ou `tube`).

```js
score = await scoreImage("partition.musicxml", { animation: true, vector: true });
engraving = new Extrusion({ shapes: score.animation.glyphs.map(glyph => glyph.contours),
  width: 40, length: 40 * score.height / score.width, depth: 0.01 });
trail = new Tube({ points: [[0, 0, 0], [0.5, 0.3, 0], [1, 0, 0]], radius: 0.01 });
```

### Surfaces implicites SDF

`new Sdf({ field, bounds, resolution, material })` reçoit une fonction JavaScript de distance
signée : `field(point)` doit retourner un nombre fini, négatif à l'intérieur et positif à
l'extérieur. `bounds` est obligatoire et définit le domaine local de prélèvement sous la forme
`{ min: [x, y, z], max: [x, y, z] }`. Il n'existe pas de bibliothèque de formes/opérateurs
SDF prédéfinis dans le moteur : définissez vos propres fonctions et composez-les librement dans
le script (union, soustraction, intersection, lissages, fractales, etc.).

Le moteur extrait ensuite un maillage indexé par marching tetrahedra. Raster et path tracer
l'utilisent comme les autres géométries avec les matériaux MaterialX. USD enregistre le maillage
et les bornes, pas le code exécutable ; le script `.mxproject` reste la source permettant de
reconstruire le champ. `resolution` (défaut 32, plage 12–96) donne le nombre d'intervalles sur
le plus grand axe ; l'extraction refuse plus de 1 000 000 d'échantillons ou 250 000 triangles.
Les fonctions doivent être synchrones, déterministes et sans effets de bord.

```js
const sphere = (center, radius) => point =>
  Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]) - radius;

const smoothUnion = (a, b, k) => point => {
  const da = a(point), db = b(point);
  const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (db - da) / k));
  return db * (1 - h) + da * h - k * h * (1 - h);
};

surface = new StandardSurface();
surface.base_color = [0.12, 0.48, 0.8];
blobs = new Sdf({
  resolution: 40,
  material: surface,
  field: smoothUnion(
    sphere([-0.38, 0, 0], 0.5),
    sphere([0.38, 0, 0], 0.5),
    0.28
  ),
  bounds: { min: [-1, -0.8, -0.8], max: [1, 0.8, 0.8] }
});
```

### Surfaces implicites GPU animées (`ImplicitSurface`)

`new ImplicitSurface({ sdf, bounds, material })` reçoit un champ de distance signée écrit en
**WGSL**, évalué par sphere tracing sur GPU à chaque image, par le raster comme par le path
tracer MaterialX : aucune extraction de maillage, la forme est exacte à tout instant et peut
changer de topologie (fusions lissées, creusements, apparitions). Le code doit déclarer :

- `fn sdf(p: vec3f, time: f32) -> f32` : distance en espace objet ; `time` est le temps de la
  scène en **secondes** (code temporel / `timeCodesPerSecond`, 24 par défaut) ;
- en option `fn attributes(p: vec3f, time: f32) -> vec4f` : valeurs lues par le matériau au
  point touché avec `geompropvalue` de nom `sdf` (`vector4`, ou `float`/`vector2`/`vector3`/
  `color3`/`color4` pour les premières composantes ; zéro sur les autres objets) ;
- en option, **raster seulement**, `fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32,
  uv: vec2f) -> vec3f` : radiance linéaire du point touché, qui remplace l'éclairage MaterialX
  (ombrage personnalisé, à la manière d'un shader Shadertoy). `p`, `n` et `rd` sont en espace
  objet (normale et direction normalisées), `t` est la distance depuis l'œil et `uv` la position
  dans le viewport (0 à 1, origine en bas à gauche comme `fragCoord / iResolution`). Le code peut
  rappeler ses propres fonctions de champ pour des ombres douces ou de l'occlusion ;
- en option avec `shade`, `fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f` : couleur des rayons
  de l'œil qui sortent des bornes sans contact. Avec la caméra à l'intérieur des bornes, tout
  l'écran passe alors par `shade`/`sky`.

Le path tracer ignore `shade` et `sky` et éclaire la surface physiquement avec son matériau.
La valeur rendue passe encore par l'exposition, le tone mapping et l'encodage sRGB : avec
`render.tonemap = "none"`, retourner `srgb⁻¹(couleur affichée)` reproduit exactement un
affichage calculé dans le code.

Les autres fonctions, structures et constantes du code sont libres : leurs noms sont isolés du
reste du shader. Les attributs WGSL (`@group`, `@binding`, points d'entrée), directives et
variables de ressources sont refusés. `bounds` (obligatoire) borne la marche en espace objet ;
la boîte sert de géométrie proxy. `maxSteps` limite les pas par rayon ; `precision` est la
tolérance de contact relative à la distance parcourue (`|d| < precision × t` ; après un
dépassement dans un champ non exact, un `d` négatif fait reculer la marche) ; `stepScale` < 1
raccourcit les pas d'un champ non lipschitzien ; `normalEpsilon` règle les sondes du gradient
(normale tétraédrique). La transformation de l'objet s'applique au champ. Avec `follow: true`,
la boîte de marche suit la caméra (centre X/Z objet sous l'œil) tandis que le champ reste fixe
dans le monde : un relief défini partout paraît infini, sans agrandir la boîte (ni le coût de la
marche). La précision `f32` des coordonnées monde reste la seule limite pratique.

Limites : 64 instances au plus par scène en path tracing ; chaque rayon ne marche que les
instances dont le BVH atteint une face de la boîte proxy, celles dont la boîte contient son
origine et celles en `follow: true`. Pas d'ombre portée dans les shadow
maps du raster (le path tracer calcule les ombres) ; non pris en charge par les
booléens et les déformeurs. USD enregistre la boîte proxy et le code dans
`engine:implicit` ; le script reste la source du champ. Les caméras perspectives doivent être
demandées par `setCamera({ ..., projection: "perspective" })`, la caméra du viewer étant
orthographique par défaut.

```js
blob = new ImplicitSurface({
  bounds: { min: [-1, -0.6, -0.6], max: [1, 0.6, 0.6] },
  sdf: `
    fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
    fn sdf(p: vec3f, time: f32) -> f32 {
      let x = 0.35 * sin(3.0 * time);
      return smin(length(p - vec3f(x, 0.0, 0.0)) - 0.3, length(p + vec3f(x, 0.0, 0.0)) - 0.3, 0.25);
    }
    fn attributes(p: vec3f, time: f32) -> vec4f { return vec4f(0.5 + 0.5 * p.x, 0.3, 0.8, 1.0); }`,
});
attr = new Geompropvalue("vector4"); attr.geomprop = "sdf";
tint = new Convert("ND_convert_vector4_color3"); tint.in = attr.out;
surface = new StandardSurface(); surface.base_color = tint.out;
blob.material = surface;
```

#### Champ ancré à un maillage (`base`) : creux et reliefs exacts

`base` ancre le champ à un maillage : un objet du script (`importMesh`, primitive) ou le chemin
d'un objet de la scène chargée par `scene()`. Au chargement, les triangles de ce maillage
entièrement contenus dans `bounds` le quittent ; le champ les remplace et lit leur distance signée
avec `surfaceDistance(p) -> vec4f` (`x` : distance, positive du côté des normales ; `yz` : uv du
maillage au point le plus proche ; `w` = 1 loin des triangles, où `x` n'est qu'un minorant). Le
relief s'ajoute à cette distance :

```js
teapot = await importMesh("./scenes/pathtracer/renderman/teapot.obj", "/World/Mesh");
frieze = new ImplicitSurface({
  base: teapot,
  bounds: { min: [-0.091, 0.052, -0.056], max: [0.017, 0.077, 0.052] },   // zone remplacée
  precision: 0.00005, normalEpsilon: 0.00005, stepScale: 0.5,
  sdf: `fn sdf(p: vec3f, time: f32) -> f32 {
    return surfaceDistance(p).x + 0.0007 * pattern(p);   // + : creux, - : relief
  }`,
});
frieze.material = teapot.material;
```

La surface de base coïncide avec les triangles d'origine (sans couture : l'anneau de triangles
voisins de la zone reste dans le maillage et appartient aussi au champ, qui s'arrête sous lui) ; la
normale des parties planes est la normale interpolée du maillage, le relief garde ses pentes. Les
distances sont précalculées au chargement dans une grille creuse fine autour des triangles
(~1/320 de leur étendue ; la marche ne lit que quelques valeurs par pas, sans BVH) : le relief doit
rester dans sa bande, environ 1/60 de l'étendue des triangles remplacés (1,8 mm pour la panse de la
théière). Le maillage de base est statique (pas de déformation animée) et non instancié ; un
maillage dont les pièces se traversent (bec, anse) rend le signe ambigu près des jonctions :
limiter `bounds` à la zone utile. Un même matériau pour le maillage et le champ évite toute
différence à la jonction : `attributes()` peut y moduler le matériau (zéro sur le maillage).
Les scènes compilées (`scene.json`) n'ont pas de base : `surfaceDistance` y renvoie l'infini.

| Script | Rendu |
|---|---|
| [theiere-frise-sdf.js](../examples/scripts/theiere-frise-sdf.js) : frise grecque gravée (`MODE = "creux"`) ou en relief (`"bosses"`) sur le maillage d'origine, sans raffinement | ![Frise grecque gravée par un champ ancré](images/sdf-relief/theiere-frise-sdf-creux.png) |
| [theiere-lierre-sdf.js](../examples/scripts/theiere-lierre-sdf.js) : lierre en relief tout autour de la panse (tiges, pétioles, feuilles à cinq lobes et nervure) ; `attributes()` passe du cuivre au vert | ![Lierre en relief sur la théière](images/sdf-relief/theiere-lierre-sdf.png) |

`examples/scripts/happy-jumping.js` porte intégralement « Happy Jumping » d'Inigo Quilez
([Shadertoy 3lsSzf](https://www.shadertoy.com/view/3lsSzf), CC BY-NC-SA 3.0) : sa fonction
`map()` (créature, sol, ondes d'atterrissage, bulles, bonbons) est reprise telle quelle en un seul
`ImplicitSurface`, et sa caméra est posée par clés sur chaque image. En raster, `shade()`/`sky()`
reprennent mot pour mot son `render()` (matériaux, ombres douces, occlusion, éclairage, brouillard,
étalonnage et vignettage) : l'image est pratiquement identique à l'original (écart moyen
2,2/255) et s'anime en temps réel. En path tracing, `attributes()` fournit ses couleurs et son
poids spéculaire, son ciel est calculé direction par direction dans un `DomeLight` HDR et
l'éclairage est physique (soleil et ciel), avec un étalonnage approché.

| Shadertoy (original) | Raster (`shade` d'iq) | Path tracing (512 échantillons) |
|---|---|---|
| ![Original](images/happy-jumping/happy-jumping-shadertoy.png) | ![Raster](images/happy-jumping/happy-jumping-raster.png) | ![Path tracing](images/happy-jumping/happy-jumping-pathtracing.png) |

Animation complète de 10 s en raster : [happy-jumping-raster.mp4](images/happy-jumping/happy-jumping-raster.mp4).

`examples/scripts/foret-tropicale.js` est une scène originale construite de la même façon : une
vallée fluviale au soleil couchant (relief en bruit fractal, rivière, canopée d'ellipsoïdes bruités
posés sur une grille perturbée), survolée au ras de l'eau. En raster, `shade()` ajoute ombres
douces, occlusion, brume de vallée intégrée le long du rayon et reflets de la forêt dans la
rivière (marche du rayon réfléchi dans le code du champ) ; le path tracer reprend les albédos
d'`attributes()` sous le même ciel (`DomeLight` HDR calculé par le script) et le même soleil, sans
brume. Une structure du code peut avoir un membre homonyme d'une fonction du champ (`shade`) :
seuls les noms déclarés au niveau supérieur sont isolés.

| Raster (`shade`) | Path tracing (512 échantillons) |
|---|---|
| ![Raster](images/foret-tropicale/foret-tropicale-raster.png) | ![Path tracing](images/foret-tropicale/foret-tropicale-pathtracing.png) |

Survol de 10 s en raster : [foret-tropicale-raster.mp4](images/foret-tropicale/foret-tropicale-raster.mp4).

`examples/scripts/iq-clouds.js` porte « Clouds » d'Inigo Quilez
([Shadertoy XslGRr](https://www.shadertoy.com/view/XslGRr), CC BY-NC-SA 3.0). Le champ
`sdf()` ne touche jamais : la caméra est dans les bornes et tout l'écran passe par `sky()`, qui
reprend son `render()` (ciel, marche volumétrique avec les LOD à 5/4/3/2 octaves, éclairage par
dérivée directionnelle vers le soleil, brouillard, halo) et le roulis de sa caméra. Les
constantes `LOOK` (0 coucher de soleil, 1 lumineux) et `TURBULENCE` reprennent ses `#define`,
`MOUSE` sa position `iMouse` ; ses lectures de texture de bruit deviennent un bruit de valeur 3D
haché et le bruit bleu de dithering un hachage par pixel. Le path tracer ignore `sky()` : il
rend une couche `Clouds` physique (cumulus dont les dômes tiennent sous l'œil) sous son ciel
linéarisé et son soleil rasant.

| Raster (`render()` d'iq) | Path tracing (128 échantillons débruités) |
|---|---|
| ![Raster](images/iq-clouds/iq-clouds-raster.png) | ![Path tracing](images/iq-clouds/iq-clouds-pathtracing.png) |

`examples/scripts/iq-snail.js` porte « Snail » d'Inigo Quilez
([Shadertoy ld3Gz2](https://www.shadertoy.com/view/ld3Gz2), CC BY-NC-SA 3.0), en raster
seulement. Le champ `sdf()` est son `mapOpaque()` (feuille, tige, corps aux antennes animées,
coquille en spirale logarithmique) et `shade()`/`sky()` reprennent son `render()` : matériaux,
occlusion, terme de diffusion sous-surfacique, ombres douces, étalonnage et vignettage. Les gouttes
d'eau transparentes ne font pas partie du champ : comme dans son `intersectTransparent()`, elles
sont marchées le long du rayon de l'œil jusqu'au contact opaque (ou jusqu'à sa distance maximale
de 4), y compris pour les rayons qui sortent des bornes. Ses lectures de texture (`iChannel2`,
`iChannel3`) deviennent un bruit de valeur périodique, et `text1()` son propre repli voronoï
(`USE_TEXTURES 0`). Le fond « bokeh » garde son flou en spirale de 200 `smax`.

| Raster (`render()` d'iq) |
|---|
| ![Raster](images/iq-snail/iq-snail-raster.png) |

`examples/scripts/mer-de-nuages.js` (scène originale) fait émerger des sommets « ridged »
(`ImplicitSurface` + `attributes`) d'une seule couche `Clouds` (stratus, `radius` 26). Le
champ retourne une borne bon marché au-dessus du relief (avec une marge, sinon la marche s'arrête
sur la borne), ce qui rend presque gratuits les rayons d'ombre qui traversent les nuages ; avec une
profondeur 5 et `capture(..., { samples: 32, denoise: true })`, le path tracing passe de 0,25 à
0,61 échantillon/s.

| Raster | Path tracing (32 échantillons débruités) |
|---|---|
| ![Raster](images/mer-de-nuages/mer-de-nuages-raster.png) | ![Path tracing](images/mer-de-nuages/mer-de-nuages-pathtracing.png) |

`examples/scripts/vol-infini.js` (scène originale, raster) survole au clavier un relief fractal
sans bord (`follow: true`, `shade`/`sky` avec brume) ; `onFrame` garde la caméra au-dessus du sol
en évaluant le même relief en JavaScript, `onKey` ajoute un pilote automatique (P) et un retour au
départ (R).

| Départ | 500 unités plus loin, hors de la boîte d'origine |
|---|---|
| ![Départ](images/vol-infini/vol-infini.png) | ![Loin](images/vol-infini/vol-infini-loin.png) |

`examples/scripts/colonnes-sonores.js` (scène originale, raster) fait danser un cadran
chromatique de colonnes hexagonales arrondies sur les 24 premières secondes de Korobeiniki :
chacun des 12 secteurs est une hauteur de note, dont les colonnes montent et s'allument quand
elle joue, l'impulsion gagnant les anneaux extérieurs avec un retard. Un `ImplicitSurface` ne
reçoit pas de paramètres animés autres que `time` : le script calcule l'enveloppe de chaque
hauteur et la grave dans le code WGSL en tables `const` de 8 bits (24 échantillons par seconde),
lues par le champ et par `attributes()` (couleur et émission). Comme chaque colonne a sa propre
hauteur, le champ mesure la colonne de la cellule du point et celles de ses six voisines, et
borne le reste par la distance au bord de la cellule augmentée d'une cellule : une borne qui
s'annulerait au bord des cellules serait prise pour un contact (`|d| < precision × t`).
Un `SoundShader` joue la musique au piano de la bibliothèque du moteur, et `video()` l'ajoute à l'export.

| Raster (accord de quatre hauteurs, 10,25 s) |
|---|
| ![Raster](images/colonnes-sonores/colonnes-sonores.png) |

`examples/scripts/saxophone-notes.js` (scène originale d'après « BODVEIZR.mod(tracker) »
d'objreader, [Shadertoy fclfW8](https://www.shadertoy.com/view/fclfW8), CC BY-NC-SA 4.0, raster et
path tracing) : un saxophone doré joue la mélodie de `korobeiniki.musicxml` au saxophone alto
du `SoundShader` (instrument `SAX` du moteur, élargi par une première réflexion), et une portée lumineuse sort de son pavillon en ondulant. Elle défile à vitesse
constante : chaque note y naît à l'instant où elle est jouée, posée à sa hauteur en clé de sol
(lignes supplémentaires, dièses) et dessinée selon sa figure, déduite de sa durée en temps
(croche, noire, blanche, ronde, pointée ou non ; deux croches d'un même temps sont liées par une
barre). Un seul `ImplicitSurface` porte le saxophone (corps conique, culasse et pavillon recourbés,
coupelles et touches nacrées, bec), la portée et les notes : les notes sont mesurées dans le repère
curviligne de la portée (pas de Newton vers sa courbe centrale), si bien qu'elles en suivent les
vagues et le roulis. En raster, `sky()` ajoute au fond bokeh le halo doré de la portée, calculé
analytiquement là où le rayon de l'œil la croise, ce qui garde des lignes nettes sans crénelage ;
le path tracer éclaire le saxophone par la portée émissive, sous un ciel HDR calculé par le script.

| Raster (9,6 s) |
|---|
| ![Raster](images/saxophone-notes/saxophone-notes.png) |

`examples/scripts/silver-tilings.js` porte « silver tilings » de florian berger (flockaroo, 2017,
CC BY-NC-SA 3.0) et montre un matériau `.mtlx` affecté à un `ImplicitSurface`. Le champ
`sdf()` reprend son `dist()` : un motif de Truchet en segments de tores posé sur un icosaèdre
subdivisé trois fois sur la sphère unité. Ses lectures de texture deviennent un bruit de valeur
périodique 64×64 (`iChannel2`) et un hachage par triangle (`iChannel0`) ; `inverse(mat3)` devient
les cofacteurs (produits vectoriels), et l'orbite de sa caméra fait tourner le champ. Le motif
reçoit `await load("./examples/materials/filaments-emissifs.mtlx")` (argent poli émissif orange,
dans `public/examples/materials/`) ; son noyau, le `distSphere(pos, .88)` du champ d'origine, est
une `Sphere` séparée en argent sombre, que le path tracer éclaire par la lumière des filaments.

| Raster | Path tracing (64 échantillons débruités) |
|---|---|
| ![Raster](images/silver-tilings/silver-tilings-raster.png) | ![Path tracing](images/silver-tilings/silver-tilings-pathtracing.png) |

`examples/scripts/iq-primitives.js` porte « Raymarching - Primitives » d'Inigo Quilez
([Shadertoy Xds3zN](https://www.shadertoy.com/view/Xds3zN), MIT) avec un `ImplicitSurface`
par primitive : 22 champs placés par leur translation, chacun avec son propre document MaterialX
chargé par `load()`. Ces documents sont des exemples officiels de MaterialX (StandardSurface,
OpenPBR, glTF PBR et UsdPreviewSurface : or, jade, perle, chrome, cuivre, miel, verre teinté,
velours, film mince, marbre procédural, bulle de savon…), copiés sans modification dans
`public/examples/materials/materialx/` (Apache-2.0). Les fonctions de distance sont celles
d'iq en WGSL : les surcharges GLSL reçoivent des noms distincts (`sdCylinderV`/`sdCylinderSeg`…)
et les affectations de swizzle sont reconstruites. Le sol est un `Plane` en `Checkerboard` et la
caméra suit son orbite. Le path tracer marche les 22 instances (ombres comprises) ; le raster
ne les projette pas dans ses shadow maps.

| Raster | Path tracing (64 échantillons débruités) |
|---|---|
| ![Raster](images/iq-primitives/iq-primitives-raster.png) | ![Path tracing](images/iq-primitives/iq-primitives-pathtracing.png) |

### Simulations GPU sur grille (`Simulation`)

`new Simulation({ code, passes, width, height, rate, inputs })` transpose les **buffers** d'un
shader Shadertoy : un état qui persiste d'une image à l'autre, calculé sur GPU par plusieurs
passes. Une `ImplicitSurface` le lit en recevant `simulation: sim`.

| Propriété | Rôle |
|---|---|
| `code` | WGSL déclarant chaque passe `fn nom(pos: vec2f, frame: u32, time: f32) -> vec4f` (`pos: vec3f` pour un buffer 3D, `-> vec4u` pour écrire des bits bruts), plus des fonctions, constantes et structures libres. 262 144 caractères au plus. |
| `passes` | Passes dans l'ordre d'exécution (1 à 8) ; la passe k écrit le buffer k. Un nom, ou `{ name, width, height, depth, once }` pour donner au buffer sa propre taille (`depth` > 1 : buffer 3D, comme un Volume Shadertoy) et ne le calculer qu'au premier pas (`once: true`, données précalculées). |
| `width`, `height` | Taille par défaut des buffers (1 à 4096) et `gridSize()` ; le total des cellules de tous les buffers est limité à 4 194 304. |
| `rate` | Pas par seconde de temps de scène (60 par défaut, au plus 1000). |
| `inputs` | Jusqu'à 64 nombres lus par `gridInput(i)` (16 `vec4`), modifiables à tout moment, y compris dans `onKey`/`onFrame` : la valeur arrive à la simulation en cours **sans reconstruire la scène**. Ils remplacent `iMouse` et les commandes à l'écran. |
| `stateless` | `true` quand chaque pas ne dépend que de son instant (rien n'est repris du pas précédent, par exemple une texture animée ou des ombres recalculées) : pour atteindre un instant, seul le dernier pas est calculé, après le pas 0 (passes `once`). De nouveaux `inputs` recalculent aussitôt le pas courant, même barre de temps arrêtée. Par défaut `false`. |
| `sound` | `SoundShader` dont les passes et l'`ImplicitSurface` liée lisent le niveau et le spectre avec `audioLevel(time)` et `audioSpectrum(time, x)` (voir [Analyse du son](#analyse-du-son-visuels-audio-réactifs)). |

Chaque cellule contient un `vec4` de 32 bits par composante (flottants ou entiers, sans
conversion). À chaque pas, les passes s'exécutent dans l'ordre pour toutes les cellules de leur
buffer ; `pos` est le centre de la cellule (`fragCoord`, origine en bas à gauche), `frame` le
numéro du pas (`iFrame`) et `time` son instant `frame / rate` (`iTime` ; `iTimeDelta` vaut
`1 / rate`). Une passe lit les buffers des passes précédentes **du même pas** et les autres (dont
le sien) **du pas précédent**, comme les buffers Shadertoy exécutés dans l'ordre A, B, C, D. Les
buffers valent zéro au premier pas.

Le code des passes et celui de l'`ImplicitSurface` liée (`sdf`, `attributes`, `shade`, `sky`)
disposent des mêmes fonctions :

| Fonction | Effet |
|---|---|
| `gridSize() -> vec2f` | Taille par défaut (`iResolution.xy`). |
| `bufferSize(b: u32) -> vec3f` | Taille du buffer `b` (largeur, hauteur, profondeur). |
| `gridLoad(b: u32, p: vec2i) -> vec4f`, `gridLoad3(b, p: vec3i)` | Cellule `p` du buffer `b` (`texelFetch`) ; zéro hors du buffer. |
| `gridLoadBits(b, p: vec2i) -> vec4u`, `gridLoadBits3(b, p: vec3i)` | Même lecture, en bits bruts (le pendant de `floatBitsToUint`). |
| `gridSample(b: u32, uv: vec2f) -> vec4f`, `gridSample3(b, uvw: vec3f)` | Filtrage bi/trilinéaire entre centres de cellules pour des coordonnées dans [0, 1], bords prolongés (`texture` avec `clamp`). |
| `gridInput(i: u32) -> vec4f` | Entrée `i` (0 à 15) : les nombres `inputs[4i]` à `inputs[4i + 3]`. |
| `envSample(d: vec3f, lod: f32) -> vec3f`, `envSize() -> vec2f` | Carte latlong de l'environnement de la scène (texture de la `DomeLight` ou `EnvironmentShader`) dans la direction `d`, au niveau de mip `lod`, et sa taille ; noir sans carte. Remplace un `iChannel` cubemap : convertir la cubemap en latlong. |

Une `ImplicitSurface`, même sans simulation, dispose aussi de `envSample`, `envSize` et de
`cameraEye() -> vec3f`, la position de la caméra en espace objet : avec `sky(rd, time, uv)`, elle
donne le `ro` d'un passage Image dont la caméra devient celle du viewer (rotation à la souris).
Ces noms, et ceux qui commencent par `mx_` ou `mx` suivi d'une majuscule, sont réservés.
L'`ImplicitSurface` lit le dernier état calculé : dans son `sky(rd, time, uv)`, `uv * gridSize()`
donne le `fragCoord` du passage Image. Le raster et le path tracer lisent la même grille ; le
path tracer accumule à un instant fixe.

L'état affiché à l'instant t est celui des `floor(t × rate) + 1` premiers pas (au plus 1 048 576) :
les pas manquants sont calculés quand le temps avance, et la simulation repart de zéro quand il
recule. Le rendu est donc identique quel que soit l'ordre de lecture, de déplacement du curseur ou
d'export, tant que les `inputs` ne changent pas (les pas recalculés utilisent leurs valeurs
courantes). Une scène qui contient une simulation affiche la barre de temps. Pour une animation
continue comme sur Shadertoy, avancer le temps à chaque image :
`onFrame(async ({ elapsed }) => { await setTime(elapsed * 24); });`. `setTime` se termine quand
le GPU a fini les pas qu'il a demandés : la boucle `onFrame` se cale sur la vitesse du GPU au
lieu d'empiler du travail quand un pas dure plus d'une image. Les simulations identiques
sont partagées ; une scène reconstruite recalcule ses pas jusqu'à l'instant courant. `iMouse`
(remplacé par `inputs`), les `iChannel` de texture plane et les buffers cubiques ne sont pas pris
en charge ; un `iChannel` audio devient la propriété `sound` (voir
[Analyse du son](#analyse-du-son-visuels-audio-réactifs)).

Les pilotes de Chrome (Dawn/DXC) recopient chaque appel de fonction : le temps de compilation
suit la taille du code une fois tous les appels développés. Garder un seul site d'appel pour les
fonctions lourdes (une boucle sur les échantillons plutôt que plusieurs appels) : pour le lapin
ci-dessous, cela fait passer la première image de 44 s à moins de 5 s.

```js
sim = new Simulation({
  width: 256, height: 256,
  passes: ["diffuse"],
  code: `
fn diffuse(pos: vec2f, frame: u32, time: f32) -> vec4f {
  // Diffusion : moyenne des quatre voisins du pas précédent, avec une source qui tourne.
  let p = vec2i(pos);
  var v = 0.25 * (gridLoad(0u, p + vec2i(1, 0)) + gridLoad(0u, p - vec2i(1, 0))
    + gridLoad(0u, p + vec2i(0, 1)) + gridLoad(0u, p - vec2i(0, 1)));
  let source = gridSize() * (0.5 + 0.3 * vec2f(cos(time), sin(time)));
  if (distance(pos, source) < 4.0) { v = vec4f(1.0); }
  return 0.995 * v;
}`,
});
screen = new ImplicitSurface({
  simulation: sim,
  bounds: { min: [-50, -50, -50], max: [50, 50, 50] },
  sdf: `
fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return gridSample(0u, uv).xyz * vec3f(1.0, 0.6, 0.2); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }`,
});
setCamera({ eye: [0, 0, 0], target: [0, 0, -1], fov: 60, projection: "perspective" });
onFrame(async ({ elapsed }) => { await setTime(elapsed * 24); });
```

`examples/scripts/p44-paint-streams.js` porte « Paint streams » de michael0884
([Shadertoy WtfyDj](https://www.shadertoy.com/view/WtfyDj), CC BY-NC-SA 4.0), un fluide
conservatif où chaque cellule porte une particule virtuelle (reintegration tracking). Ses buffers
A (advection), B (forces, parois et jets) et C (densité) deviennent trois passes ; les particules,
que l'original rangeait dans des flottants par `uintBitsToFloat`, sont écrites en `vec4u`. Son
passage Image est repris dans `sky()`. Sur une grille de 800 × 450, il tourne à 60 images par
seconde en raster. À grille et instant égaux, l'image reproduit celle de Shadertoy :

| Shadertoy (412 × 232, 11,5 s) | Moteur (grille 412 × 232, 11,5 s) |
|---|---|
| ![Original](images/p44/p44-shadertoy-original.png) | ![Moteur](images/p44/p44-paint-streams-412x232.png) |

`examples/scripts/p44-iridescent-bunny.js` porte « iridescent bunny trapped star » d'aladin
([Shadertoy 7flcW2](https://www.shadertoy.com/view/7flcW2), CC BY-NC-SA 4.0, d'après le
« Neural Stanford Bunny » de blackle et le volume de FabriceNeyret2, CC BY-NC-SA 3.0) : un
lapin de Stanford en verre aux couleurs d'interférence de Michel-Lévy devant la basilique
Saint-Pierre, où des étoiles rebondissent sur la paroi intérieure. Son Volume A (le champ de
distance appris, 128³) devient une passe 3D `once` ; son Buffer A (étoiles, tables de palettes et
répartition des luminosités de la basilique lue par `envSample`) une passe 129 × 19 ; son passage
Image le `sky()` d'une `ImplicitSurface`, avec `cameraEye()` à la place de sa caméra. La cubemap
de Saint-Pierre de Shadertoy (Emil Persson, CC BY 3.0) est convertie en carte latlong
(`public/examples/environments/st-peters-basilica-blur.hdr`) pour la `DomeLight`. Le viewer
remplace le glisser de la souris ; les touches 1 à 6 (aspect), + / − (nombre d'étoiles) et
[ / ] (vitesse) écrivent les `inputs`. L'anticrénelage adaptatif de l'original (`fwidth`) est
omis. En 1280 × 720 sur une NVIDIA T500, la première image s'affiche en moins de 5 s et
l'animation tourne à 60 images par seconde.

| Shadertoy (412 × 232, 6 s) | Moteur (1280 × 720, 6 s) |
|---|---|
| ![Original](images/p44/p44-bunny-shadertoy-original.png) | ![Moteur](images/p44/p44-iridescent-bunny.png) |

`examples/scripts/p44-volume-attractor.js` porte « VOLUME ATTRACTOR » d'alro
([Shadertoy fXKSDw](https://www.shadertoy.com/view/fXKSDw), CC BY-NC-SA 4.0) : la trajectoire de
l'attracteur d'Aizawa (6 000 pas de Runge-Kutta 4) devient un tube doré dont la distance est
stockée dans un volume 128³. Comme l'original, la passe 3D en calcule une tranche par pas pendant
les 32 premiers pas (le volume se remplit en 0,55 s), puis garde ses valeurs ; chaque pas est
soumis à part, pour qu'un pas lourd ne déclenche pas le chien de garde du pilote. Son Buffer A
(la caméra à la souris) disparaît au profit de `cameraEye()`, et la cubemap de la galerie des
Offices (Emil Persson, CC BY 3.0) est convertie en carte latlong
(`public/examples/environments/uffizi-gallery.hdr`). Le niveau de mip que `texture()` déduisait
des dérivées d'écran est estimé par la rotation de la normale sur l'empreinte d'un pixel.
60 images par seconde en 1280 × 720 sur une NVIDIA T500.

| Shadertoy (348 × 192, 2,7 s) | Moteur (1280 × 720, 2 s) |
|---|---|
| ![Original](images/p44/p44-attractor-shadertoy-original.png) | ![Moteur](images/p44/p44-volume-attractor.png) |

`examples/scripts/p44-volumetric-shadows.js` porte « 2-pass volumetric shadows » de
FabriceNeyret2 ([Shadertoy 7XKXWh](https://www.shadertoy.com/view/7XKXWh), CC BY-NC-SA 4.0) : une
boule de fumée et un sol de brouillard éclairés par une lampe qui tourne ; Volume A précalcule à
chaque image la transmittance de la lumière jusqu'à chaque voxel (128³), que le rayon de l'œil lit
au lieu de relancer un rayon vers la lampe. La texture de bruit 3D de Shadertoy (un fichier
statique 32³) devient une **texture dynamique** : une passe 3D la régénère à chaque pas, chaque
cellule passant en douceur d'une valeur aléatoire à la suivante (`NOISE_SPEED`), lue en
répétition comme l'original. La simulation est `stateless`.

**Améliorer la précision du rendu.** Les erreurs d'un rendu volumique marché viennent du pas
d'échantillonnage, de la façon d'intégrer chaque pas et de la couverture des volumes
précalculés, plus que de la résolution des données (les buffers du moteur sont en flottants
32 bits). Le script en compare deux réglages, `PRECISE = false` (pas et intégration de
l'original) et `PRECISE = true` :

- **pas d'échantillonnage** : 2 voxels de l'ombre au lieu de 4, soit une dizaine d'échantillons par
  cellule du bruit ;
- **départ décalé par pixel** (`jitter`) : les échantillons de pixels voisins ne tombent plus aux
  mêmes profondeurs ; les franges en couches deviennent un léger grain ;
- **intégration exacte par pas** : la lumière diffusée est intégrée avec sa propre extinction,
  `S (1 - e^(-σ dl)) / σ`, au lieu de `S dl`, qui surestime les zones denses (le sol) ; la
  transmittance d'un pas prend la densité en son milieu, et le dernier pas est raccourci ;
- **intégrales analytiques** : la densité du brouillard est linéaire en hauteur, son intégrale le
  long d'un rayon est exacte ; seule la corde à travers la boule est marchée. Le halo de la lampe,
  que les pas tranchaient, est intégré sur sa corde ;
- **couverture des volumes** : l'original lit les ombres du sol au bord de son volume 128³
  (« clamped to the bbox »), d'où des traînées rectilignes et une arête nette ; un second volume
  128 × 32 × 128 couvre le sol (x et z de −4 à 4) ;
- **coût** : sauter l'espace vide jusqu'à la boule ou au sol et arrêter la marche quand la
  transmittance devient négligeable compensent le pas plus fin : 30 images par seconde en
  1280 × 720 sur une NVIDIA T500, contre 39 pour le réglage de l'original.

| Shadertoy (348 × 192, 4 s) | `PRECISE = false` (3 s) | `PRECISE = true` (3 s) |
|---|---|---|
| ![Original](images/p44/p44-shadows-shadertoy-original.png) | ![Réglage original](images/p44/p44-volumetric-shadows-original.png) | ![Réglage précis](images/p44/p44-volumetric-shadows.png) |

D'autres leviers restent possibles : interpoler les ombres en tricubique (comme les normales du
lapin), préintégrer la fonction de transfert `abs(2n - 1)` du bruit, qui crée des fréquences plus
hautes que le bruit lui-même, ou accumuler plusieurs décalages d'une image à l'autre (accumulation
temporelle) pour effacer le grain du décalage.

`examples/scripts/araignee.js` (scène originale) fait marcher une araignée à huit pattes le long
d'un chemin tiré au hasard, par-dessus des rochers et des troncs. Une Simulation `stateless`
rééchantillonne le chemin, place les obstacles et calcule la pose à chaque instant : cycle de
marche en tétrapode alterné, pieds posés sur le relief et cinématique inverse à deux segments pour
chaque patte. Une seule `ImplicitSurface` lit cette pose en vue Corps, Squelette (os et rotules,
comme une armature Blender) ou Robot (chrome et perles de verre réfractantes en `Sphere`, rendu en
path tracing). L'interface du script (`addChoice`, `addButton`, `addText`, `onClick`) propose la
vue, le suivi caméra, un mode Recherche où chaque clic au sol prolonge le chemin, et un nouveau
parcours ; la barre de temps sert d'horloge à la marche. « Play with sound » fait entendre chaque
pied qui se pose : un `SoundShader` synthétise un pas sourd (vue Corps) ou un petit choc métallique
sans hauteur (Squelette, Robot), entendu depuis le point où le pied se pose par rapport à la caméra
(notes avec `position`, `spatial()`), aux instants de pose
calculés par la marche JavaScript ; le script le remplace quand la vue ou le parcours change.

Quatre scènes originales illustrent d'autres usages de la cinématique inverse (IK) avec le même
principe : une Simulation `stateless` résout l'IK en WGSL à chaque instant, une seule
`ImplicitSurface` lit la pose, et une vue Squelette montre ce que fait le solveur.

`examples/scripts/ik-bras-robot.js` : un bras industriel trie des cubes et des palets vers deux tours.
La pince reste verticale, l'IK vise donc le poignet. FABRIK place dans le plan du bras une chaîne
redondante de trois segments, chaque angle relatif borné par sa limite. La vue Squelette montre les
arcs des limites, l'enveloppe de portée et la cible : verte si elle est atteinte, rouge sinon. Elle
montre aussi les étapes du solveur : pose de repos, chaîne détachée de l'épaule après la passe
arrière, puis les itérations. En mode Commande, chaque clic au sol pose un objet que le bras va
trier.

`examples/scripts/ik-comparaison-solveurs.js` : trois bras de 1 m poursuivent la même cible sur une
courbe de Lissajous qui sort parfois de leur portée :
- IK analytique à deux segments : coude sur son cercle, choisi par le pôle ;
- CCD à cinq segments ;
- FABRIK à cinq segments.

La liste Itérations fixe le budget des solveurs itératifs. Les fantômes montrent la chaîne après une,
deux et trois itérations, et les jauges ainsi que le panneau de texte donnent l'erreur de chaque
extrémité.

`examples/scripts/ik-pieuvre.js` : huit tentacules de vingt segments, résolues par FABRIK avec
collisions. À chaque passe avant, les articulations sont repoussées hors du rocher et au-dessus du
sable. Deux tentacules s'enroulent ainsi autour du rocher, et les autres chassent les poissons ou
l'appât déposé d'un clic.

`examples/scripts/ik-bipede-escalier.js` : IK du corps entier d'un mannequin qui monte un escalier,
traverse un palier et descend une rampe :
- jambes à deux segments vers des appuis calculés au démarrage ;
- pieds à plat sur les marches et sur la pente ;
- bassin abaissé tant qu'une cheville sortirait de la portée de sa hanche ;
- main droite sur la main courante ;
- regard (look-at) borné en lacet et en tangage, partagé entre buste, tête et yeux.

| Bras robotique | Squelette : limites, portée, étapes de FABRIK |
|---|---|
| ![Bras robotique](images/ik/ik-bras-robot.png) | ![Squelette du bras](images/ik/ik-bras-robot-squelette.png) |

| Comparaison analytique / CCD / FABRIK (3 itérations) |
|---|
| ![Comparaison des solveurs](images/ik/ik-comparaison-solveurs.png) |

| Pieuvre | Squelette : articulations, cibles, sphère de collision |
|---|---|
| ![Pieuvre](images/ik/ik-pieuvre.png) | ![Squelette de la pieuvre](images/ik/ik-pieuvre-squelette.png) |

| Mannequin dans l'escalier | Squelette sur la rampe : appuis, main courante, regard |
|---|---|
| ![Mannequin](images/ik/ik-bipede-escalier.png) | ![Squelette du mannequin](images/ik/ik-bipede-escalier-squelette.png) |

### Poils et cheveux (`HairSystem`)

`new HairSystem({ emitter, material, ... })` crée un seul maillage triangulé à partir de la
surface d'un objet scripté. `emitter` doit être une primitive ou un maillage de scène vivant ;
`material` doit être un shader de surface MaterialX ou un `surfacematerial`.

| Propriété | Valeur par défaut / limite |
|---|---|
| `density` | 250 mèches par unité d'aire ; le système refuse plus de 5 000 mèches. |
| `length`, `thickness` | `0.1`, `0.008` ; longueur et diamètre à la racine. |
| `seed` | `1`, entier ; distribution reproductible. |
| `orientation`, `comb` | `[0, 0, 0]`, vecteurs `vector3`. |
| `curvature`, `waviness`, `clumping` | `0.35`, `0`, `0` ; respectivement `[0,2]`, `[0,1]`, `[0,1]`. |
| `segments` | `5`, entier de 2 à 8 ; trois côtés par tube. |

Les limites détaillées, les exemples et les rendus raster/path tracing sont dans
[HAIR_FUR.md](HAIR_FUR.md). `HairSystem` et son attribut USD `engine:primitive = "hair"`
sont propres au moteur ; le matériau de surface associé reste un document MaterialX.

### Déformeurs spatiaux (première étape P18)

`new Bend()`, `Twist`, `Taper`, `Shear`, `Wave`, `Wind`, `Spherize`, `Lattice`, `Drape` et `Field`
créent des déformeurs partageables. Chacun agit en espace objet selon `axis`
(`"X"`, `"Y"` ou `"Z"`), entre `min` et `max` (−1 et 1 par défaut).
`falloff` est la largeur d'atténuation à chaque extrémité, de 0 à la moitié
de l'intervalle. Les points hors intervalle ne bougent pas.

| Classe | Propriétés supplémentaires |
|---|---|
| `Bend`, `Twist` | `angle` en degrés (0) ; 0 au début et angle complet en fin d'intervalle |
| `Taper`, `Shear` | `factor` (0) : variation d'échelle ou cisaillement le long de l'axe |
| `Wave` | `amplitude` (0), `frequency` (1), `phase` en radians (0) |
| `Wind` | `amplitude` (0), `frequency` (1), `phase` (0), `seed` entier non signé (0) ; bruit 3D vectoriel, nul au début de l'intervalle |
| `Spherize` | `radius` (1), `strength` de 0 à 1 (0), centrée sur l'origine |
| `Lattice` | `boundsMin`, `boundsMax` (−1 et 1 sur chaque axe), `dimensions` (2, 2, 2), `offsets` |
| `Drape` | tissu posé à plat, soulevé en un point : `center` (2 composantes dans le plan perpendiculaire à `axis`, ex. `[x, z]` pour `"Y"`), `height` (0, ≤ `radius`), `radius` (1) : longueur de tissu soulevée, `curve` (1 : cône ; > 1 : creux près du sommet), `spread` (1) : largeur de la bande de regroupement en fraction de `radius`, `foldCount` (0), `foldDepth` (0), `foldPhase` (0) : plis radiaux |
| `Field` | `field` : sortie MaterialX `vector3` ou grille NanoVDB ; `strength` (1), `steps` (1 à 64, défaut 1), `start` (0), `end` (24), `samples` (2 à 256, défaut 25) |

`Field` intègre le vecteur en espace objet par pas d'Euler : à chaque pas, il
réévalue le graphe à la position déplacée et avance de `strength / steps` fois
le vecteur. Un pas correspond à un déplacement direct. Le graphe peut utiliser
`Position` en espace `"object"` ou `"model"` et les nœuds `Time`/`Frame`.
Les textures et les autres données géométriques ne sont pas prises en charge ;
les nœuds sans évaluation CPU sont refusés. Les modifications de nœuds partagés
reconstruisent les objets concernés. L'export inclut le graphe dans
`engine:deformers` ainsi que la géométrie résultante.

```js
position = new Position(); position.space = "object";
noise = new Noise3d("vector3"); noise.position = position.out;
flow = new Field({ strength: 0.3, steps: 4 }); flow.field = noise.out;
ball = new Sphere(); ball.deformers = [flow];
```

Une grille de vitesses peut être chargée avec
`velocity = await loadVelocityField("velocity.nvdb", "velocity"); flow.field = velocity;`.
Le nom est facultatif si le fichier contient une seule grille vectorielle ;
sinon il est obligatoire. Les types Vec3f et Vec3d, les fichiers `.nvdb` ou
`.nvdb.gz` et les grilles MAC décalées sont acceptés. Les valeurs sont
interpolées trilinéairement dans l'espace monde de la grille, interprété ici
comme l'espace objet ; hors de l'arbre, sa valeur de fond est utilisée.
Le fichier doit rester accessible pour réutiliser les paramètres : l'USD
exporté contient son URL et son nom dans `engine:deformers`, mais incorpore
uniquement la géométrie déformée, pas le fichier de grille.
Les URL relatives sont résolues par rapport à l'URL de base de l'application.
Si la grille est inaccessible ou dépasse les limites GPU, un avertissement est
émis et le viewer utilise les échantillons USD précuits. Le calcul GPU utilise
des flottants 32 bits, y compris pour les grilles Vec3d : il peut donc différer
du calcul CPU en double précision.

Un graphe contenant `Time` ou `Frame` est échantillonné entre `start` et `end`
en `samples` points, en codes temporels USD. Ces temps s'ajoutent aux clés des
autres déformeurs ; les lecteurs USD interpolent les positions entre les
échantillons. Le viewer recalcule les piles compatibles sur GPU au temps demandé
à partir des positions de base stockées dans l'USD. Les anciens USD sans ces
positions et les objets ayant un callback `deform` restent précuits. Si le
matériau comporte un déplacement, celui-ci est réévalué après la déformation.

Le treillis interpole les déplacements en Bézier. Chaque dimension contient 2 à
6 points ; `offsets` est vide ou contient trois nombres par point, X variant le
plus vite, puis Y et Z. Pour modifier un tableau, réassigner la propriété entière.
Les modifications d'un déformeur partagé reconstruisent les objets concernés à la
prochaine commande du viewer. Le maillage de départ est conservé pendant l'exécution
du script ; l'export USD contient le maillage résultant et `engine:deformers`.

Animer les valeurs numériques ou les tableaux de longueur fixe avec
`wind.keyframes = [{ time: 0, phase: 0 }, { time: 24, phase: 3 }]`. Toutes les
clés doivent comporter les mêmes propriétés, et leurs temps être croissants ;
`axis`, `dimensions`, `seed`, `steps`, `start`, `end` et `samples` ne sont pas animables. De 2 à 256 clés sont
acceptées. L'union des temps de toutes les clés de la pile est évaluée sur CPU,
dans la limite de 4 000 000 de couples sommet-temps par objet. Le résultat est
exporté en échantillons USD de positions et normales ; entre deux clés, USD
interpole les positions, pas les paramètres. Ajouter des clés intermédiaires
pour mieux approcher une trajectoire non linéaire. `setTime` et la capture
path tracing avec obturateur exploitent ces échantillons.

Cette étape reste calculée sur CPU. L'import de maillages est limité comme indiqué dans
[Animation et transformations](#animation-et-transformations).

## Systèmes de particules

```js
goutte = new Sphere({ radius: 1, resolution: 6, material: eau });
cascade = new ParticleSystem({ prototype: goutte, preset: "waterfall" });
cascade.count = 128;
cascade.rate = 64;
cascade.seed = 20;
cascade.ground = 0;
await render(1);
await setTime(24);
```

Le prototype fournit la géométrie et le matériau MaterialX ; il n'est pas
affiché séparément. Chaque système utilise un prototype partagé, 1 à 512
instances et une simulation GPU déterministe, réévaluée depuis l'émission à
chaque instant de la timeline. `path` donne son chemin USD et `remove()`
supprime le système. Ses données `engine:particles` sont propres au moteur.

| Propriété | Rôle |
|---|---|
| `prototype` | Objet de surface scripté ; son matériau s'applique à toutes les particules. |
| `preset` | `"waterfall"`, `"mist"`, `"sparks"`, `"rain"` ou `"snow"` ; initialise forces et dimensions, modifiables ensuite. |
| `count`, `seed` | Nombre maximal d'instances et graine entière non signée 32 bits. |
| `emission`, `rate`, `lifetime` | `"continuous"` ou `"burst"` ; débit par seconde et durée de vie en secondes. En continu, `count >= rate * lifetime`. Sans `bursts`, l'impulsion se produit à l'instant zéro. |
| `bursts` | Instants des salves en secondes (au plus `count`), par exemple aux notes d'une partition ; passe l'émission en `"burst"`. La salve k émet les particules d'indice `i % bursts.length == k`, soit `count / bursts.length` chacune ; `[]` revient à une impulsion unique à zéro. |
| `origin`, `positionSpread` | Centre et demi-étendue de la boîte d'émission, en unités de scène. |
| `velocity`, `velocitySpread` | Vitesse initiale et amplitude de variation par axe. |
| `gravity`, `wind`, `turbulence` | Accélérations et amplitude du bruit procédural. |
| `step`, `restitution` | Pas d'intégration en secondes (256 pas maximum par durée de vie) et restitution entre 0 et 1. |
| `ground` | Hauteur du plan horizontal de collision ; `null` désactive le plan. |
| `sphere`, `collider` | Collision sphérique : `{ center: [x,y,z], radius }`, ou objet `Sphere` scripté à échelle uniforme. `null` désactive la propriété ; `collider` prend priorité sur `sphere`. |
| `size`, `trail` | Échelle uniforme ou largeur de traînée, et durée de la traînée en secondes (`0` la désactive). Pour une traînée, utiliser un prototype de hauteur 1 orienté suivant Y. |
| `fade` | Part de la largeur perdue au fil de la vie, de 0 (constante, défaut) à 1 : la particule s'amincit jusqu'à disparaître au bout de `lifetime`. |
| `duration` | Fin de la timeline en codes temporels USD ; 24 codes correspondent par défaut à une seconde. |

La simulation repose sur un pas borné : des objets rapides peuvent traverser
un obstacle entre deux pas. Le collisionneur objet est une sphère statique
recalculée lors de la reconstruction de la scène, pas une collision avec un
maillage arbitraire ou un objet déplacé via `setTransform`. L'intégration GPU
renvoie les positions au CPU pour mettre à jour les instances et le BVH ; elle
ne garantit pas une cadence interactive. Les sprites orientés caméra et les
points GPU natifs ne sont pas encore proposés. Le path tracing applique
l'obturateur en réévaluant la simulation à chaque sous-instant ; les traînées
utilisent aussi l'historique du même occupant, jamais celui d'une particule
remplacée. `video()` produit une vidéo plutôt qu'une série d'images.
La durée de vie est comprise entre `0.000001` et `1000` secondes, le pas entre
`0.000001` et `1000` secondes, et le débit entre `0.000001` et `10000` par
seconde. La taille est comprise entre `0.000001` et `10000` unités. Le temps
simulé est limité à ±100000 secondes et `duration` à 2400000 codes temporels.

## Opérations booléennes

| Écriture | Effet |
|---|---|
| `cut = new Difference()` | Crée une différence entre deux objets de la scène scriptée. |
| `cut.base = body` | Définit l'opérande de base. |
| `cut.tool = cutter` | Définit l'opérande soustrait (ou combiné/intersecté selon l'opération). |
| `cut.material = surface` | Matériau de la géométrie résultante ; les matériaux des opérandes ne sont pas repris. |

`Union`, `Difference` et `Intersection` acceptent aussi leurs propriétés dans le constructeur :
`cut = new Difference({ base: body, tool: cutter, material: surface })`. Les deux opérandes
doivent être des objets créés par script ; les arbres peuvent être imbriqués. Les opérandes
deviennent automatiquement invisibles dans la scène, mais restent modifiables par leurs
variables. Leurs transformations sont appliquées à la géométrie avant l'opération ; celles du
résultat s'appliquent ensuite.

Les maillages doivent être fermés et orientés de façon cohérente. Les primitives solides
(`Sphere`, `Cube`, `Cylinder`, `Cone`, `Capsule`, `Torus`) conviennent ; `Plane` et `Disk` sont
ouverts et déclenchent un diagnostic explicite. Les normales et les coordonnées `st` sont
conservées sur le résultat, y compris les faces créées par une soustraction. Les cycles, les
opérandes manquants et les objets supprimés sont refusés. Une opération booléenne n'accepte pas
`deform` directement ; une primitive déformée peut servir d'opérande si son maillage reste fermé.

```js
left = new Union({ base: new Sphere({ translate: [-0.25, 0, 0] }), tool: new Sphere({ translate: [0.25, 0, 0] }) });
body = new Cylinder({ radius: 0.65, height: 1.6 });
drill = new Sphere({ radius: 0.42, translate: [0.2, 0.3, 0] });
cut = new Difference({ base: body, tool: drill });
overlap = new Intersection({ base: new Cube({ translate: [-0.25, 0, 0] }), tool: new Cube({ translate: [0.25, 0, 0] }) });
left.translate = [-2, 0, 0];
overlap.translate = [2, 0, 0];
```

## Shaders d'environnement et d'image

| Écriture | Effet |
|---|---|
| `env = new EnvironmentShader()` | Ciel, dégradé ou éclairage studio procédural évalué par direction puis converti en carte HDR lat-long ; ses paramètres sont scriptables et animables. |
| `await environment(env.out)` | Active cet environnement pour le fond et l'éclairage raster/path tracing ; sa carte et sa CDF d'échantillonnage sont mises à jour ensemble au changement de temps. |
| `grade = new ImageShader()` / `lens = new LensShader()` | Définit l'étalonnage écran, les effets optiques et le rendu NPR/toon. |
| `await postprocess(grade.out)` | Applique l'étalonnage et les effets NPR après l'affichage raster ou path tracing, y compris les AOV, sans modifier l'accumulation. |
| `output = new AovShader(); await aov(output.out)` | Sélectionne un AOV path tracing intégré : albedo, normal, profondeur, variance, émission ou transmission. |
| `output = new CustomAovShader(); await aov(output.out)` | Sélectionne un AOV nommé de données ou de masque, parmi les sources limitées décrites ci-dessous. |
| `filter = new LightFilterShader(); filter.lightPath = "/World/Spot"; await lightFilter(filter.out)` | Applique un gobo procédural à une lumière spot du path tracer MaterialX. |
| `settings = new ScatterShader(); await scatter(settings.out)` | Répartit des instances sur une surface scriptée, avec densité scalaire ou graphe spatial et graine reproductible. |

L'environnement et l'image shader d'un script restent actifs quand le script charge une autre
scène (`scene()`), mais pas quand l'utilisateur en ouvre une depuis le menu des scènes : celle-ci
retrouve son propre éclairage et un affichage neutre (les préréglages d'éclairage Studio,
Extérieur et Dégradé du menu Rendu sont conservés ; la profondeur de champ du panneau Caméra est
remise à zéro).

`EnvironmentShader.model` accepte `"gradient"`, `"sky"` ou `"studio"`. Les entrées couleur,
direction du soleil, intensité, diamètre angulaire, exposition, rotation et vitesse d'animation
sont définies par le NodeDef `ND_engine_environment_shader`. `ImageShader` et `LensShader` appliquent une partie de leurs réglages dans l'espace écran ; `distortion` règle
la distorsion radiale (-1 à 1) et `chromaticAberration` la séparation rouge/bleu (0 à 0,1).
Le tone mapping intégré reste contrôlé par `render.tonemap`. Ces nœuds
acceptent actuellement des paramètres littéraux, pas des entrées connectées depuis d'autres nœuds.

`ImageShader.toon = true` quantifie la luminance en `toonLevels` bandes (2 à 16).
`outlineStrength` (0 à 1) règle l'encrage ; `outlineThreshold` (0,01 à 0,5)
seuil le contraste entre pixels voisins. Le traitement après affichage fonctionne
sur le raster et le path tracing MaterialX. Les contours sont détectés
à partir des couleurs de l'image, pas des profondeurs ou normales : ils peuvent
donc suivre les détails fortement contrastés des textures et de l'éclairage.
`bloomStrength` (0 à 2, désactivé à 0) règle le halo des pixels lumineux ;
`bloomThreshold` (0 à 4) règle le seuil, converti en luminosité affichée par
`seuil / (1 + seuil)`. Le bloom est appliqué en espace écran et fonctionne en
raster comme en path tracing.
Ce mode stylise l'image finale et ne remplace pas le BSDF ni le transport lumineux.

La distorsion et l'aberration chromatique sont des post-traitements disponibles sur raster,
et path tracing MaterialX. `LensShader` expose aussi `projection` (`"perspective"` par
défaut, `"fisheye"` ou `"equirectangular"`), `apertureRadius` (rayon de l'ouverture en unités
de scène, 0 par défaut), `focusDistance` (distance positive en unités de scène, 5 par défaut),
`bokehBlades` (0 pour une ouverture circulaire, sinon entier de 3 à 16), `bokehRotation`
(degrés), ainsi que `bloomStrength` et `bloomThreshold` comme `ImageShader`. Une ouverture non nulle échantillonne physiquement l'objectif et converge vers le plan
de mise au point de la caméra perspective ou orthographique. Les projections angulaires utilisent
une sphère de mise au point centrée sur la caméra. Le fisheye équidistant couvre 180° dans le
cercle inscrit, noir à l'extérieur ; l'équirectangulaire couvre 360° horizontalement et 180°
verticalement. Ces options de caméra exigent le path tracer MaterialX : le raster est
refusé, de même qu'un repli raster. Les modifier réinitialise l'accumulation. L'option
`"perspective"` conserve la projection de la caméra, y compris si elle est orthographique.

`AovShader` sélectionne les AOV intégrés. `CustomAovShader` définit une sortie nommée pour le path
tracer MaterialX, par exemple :

```js
p = new Position(); p.space = "world";
parts = new Separate3("ND_separate3_vector3"); parts.in = p.out;
output = new CustomAovShader();
output.name = "height";
output.source = "scalar";
output.scalar = parts.outy;
await aov(output.out);
```

Le nom doit commencer par une lettre ASCII ou `_`, puis contenir au plus 63 lettres ASCII,
chiffres, `_` ou `-`. Les sources admises sont :

- `position` : connecter `position` à `Position` en espace `world` (trois composantes) ;
- `scalar` : un float littéral, `Constant("float")` littéral, ou `Separate3("ND_separate3_vector3")`
  connecté directement à `Position` en espace `world` (`outx`, `outy` ou `outz`) ;
- `material_id` : indice numérique du matériau dans les buffers de la scène ;
- `material_mask` : 1 si cet indice est égal à `materialId` (entier 0 à 16777215), sinon 0.

Les autres graphes, espaces, connexions et entrées sans effet sont rejetés, sans approximation.
Les indices de matériau sont locaux à la scène compilée et peuvent changer au rechargement ou après
modification de la scène ; ce ne sont pas des identifiants persistants d'objet ou d'instance.
Les valeurs sont prises au premier hit de surface visible après le test d'opacité, puis moyennées
sur les hits ; les pixels sans hit valent zéro et ceux sans échantillon sont NaN au readback.
Aux contours, un ID peut donc être fractionnaire et un masque donner une couverture partielle.
Une seule sortie est accumulée à la fois (+16 octets/pixel), et changer sa définition relance
l'accumulation. L'affichage est un aperçu linéaire borné à [0, 1], sans tonemapping ni conversion
sRGB ; le PNG contient cet aperçu, le PFM conserve les valeurs flottantes brutes (1 canal pour les
scalaires, 3 pour la position), au nom de l'AOV. Les AOV ne sont pas disponibles en raster.
Les expressions MaterialX arbitraires, textures, données d'instance et plusieurs sorties simultanées
ne sont pas prises en charge.

`LightFilterShader` propose les motifs cercle, rayures et grille, avec échelle, rotation et douceur
réglables. Il ne prend en charge que les lumières spot du path tracer MaterialX ; le raster,
les textures de gobo et les profils IES ne sont pas pris en charge.

`ScatterShader` prend `surfacePath`, `prototypePath`, `density`, `seed`, `scale` et `hidePrototype`.
Il crée un `PointInstancer` et un prototype géométrique partagé par ses placements, compatibles avec
raster et path tracing MaterialX. La surface et le prototype doivent être des primitives
scriptées (éventuellement déformées), pas des objets importés ou booléens. `hidePrototype` masque
l'objet source sans masquer les instances. La densité littérale est en instances par unité de
surface : le nombre reste `round(surface × density)`.

La densité peut aussi être connectée à un graphe MaterialX évalué sur CPU lors de `scatter()` :
`position` en espace `object` ou `world`, `separate3` vector3, et les nœuds float `constant`,
`add`, `subtract`, `multiply`, `divide`, `min`, `max`, `clamp`. Les autres nœuds (notamment
textures, bruit et coordonnées UV), espaces et backends d'évaluation GPU ne sont pas pris en charge
et sont rejetés, sans repli silencieux. Le résultat doit rester fini et dans [0, 100] à chaque
échantillon. Le graphe est évalué sur des candidats uniformes puis accepté selon la densité locale ;
le nombre est donc statistique, déterministe pour une graine donnée, et limité à 5000 instances
et 1 000 000 de candidats. Les changements ultérieurs du graphe ou de la surface ne redistribuent
pas automatiquement les instances : appeler à nouveau `scatter()` crée un nouvel instancer.

```js
pos = new Position(); pos.space = "world";
xyz = new Separate3("ND_separate3_vector3"); xyz.in = pos.out;
mask = new Clamp("float"); mask.in = xyz.outx; mask.low = 0; mask.high = 1;
d = new Multiply("float"); d.in1 = mask.out; d.in2 = 20;
settings.density = d.out;
await scatter(settings.out);
```

```js
sky = new EnvironmentShader();
sky.model = "sky";
sky.animationSpeed = 12;
await environment(sky.out);

grade = new ImageShader();
grade.contrast = 1.1;
grade.vignette = 0.25;
await postprocess(grade.out);

toon = new ImageShader();
toon.toon = true;
toon.toonLevels = 4;
toon.outlineStrength = 0.8;
toon.outlineThreshold = 0.12;
await postprocess(toon.out);
```

## Son (`SoundShader`)

Un `SoundShader` est un générateur de son écrit en **WGSL**, comme l'onglet Sound de Shadertoy :
le code déclare `fn mainSound(samp: i32, time: f32) -> vec2f`, évalué sur GPU pour chaque
échantillon (`samp` est l'indice de l'échantillon, `time = samp / sampleRate` en secondes) et qui
retourne la paire gauche/droite, ramenée dans [-1, 1] (un échantillon NaN ou infini est muet).
`await soundtrack(sound)` l'associe à la barre de temps : « Play with sound » le calcule par blocs de
0,5 s en avance sur l'horloge audio (lecture sans fin, déplacement et pause synchronisés), et
`video()` ajoute à l'export le son de l'intervalle exporté (180 s au plus par export). Une erreur de
compilation WGSL fait échouer `soundtrack()` avec la ligne du code fautive. Un nouvel appel à
`soundtrack()` remplace le son, y compris depuis un rappel (`onKey`, bouton) : pendant la lecture,
celle-ci continue avec le nouveau son à partir de l'instant courant.

| Propriété | Défaut | Effet |
|---|---|---|
| `code` | — | Source WGSL déclarant `mainSound`, ou `voice`, et facultativement `effects` (voir [Synthèse avec état](#synthèse-avec-état-voix-et-effets)) ; les autres fonctions et constantes sont libres. |
| `notes` | `[]` | Notes `{ time, duration, midi, velocity, position }` (secondes, hauteur MIDI éventuellement fractionnaire, vélocité 0 à 1 par défaut 1, position `[x, y, z]` facultative d'où la note est entendue), par exemple `score.animation.notes` ; les autres champs sont ignorés. |
| `duration` | — | Durée en secondes (au plus 3600) ; sans elle, le son dure jusqu'à l'extinction de la dernière note, ou sans fin s'il n'y a pas de note (la barre de temps couvre alors 10 minutes). |
| `sampleRate` | `44100` | Échantillons par seconde (8000 à 96000). |
| `reverb` | `0` | Réverbération de salle synthétique et déterministe appliquée après le shader (0 à 1). |
| `emitters` | `[]` | Sources mobiles lues par `emitterPosition(i, time)` : objets scriptés (leur `translate`, ou leurs `translateKeyframes`) ou positions `[x, y, z]`, au plus 64, lus à l'appel de `soundtrack()` (voir [Son spatialisé](#son-spatialisé-3d)). |
| `speedOfSound` | `343` | Vitesse du son en unités de scène par seconde : retards d'arrivée et effet Doppler. Une grande valeur les supprime. |
| `elevation` | `false` | Indice de hauteur : échos de l'oreille externe et de l'épaule (`spatialEcho`), environ 7 fois plus de calcul par son placé. |
| `impacts` | `[]` | Sources d'impacts (8 au plus) : rebonds d'un `ParticleSystem` `{ particles, ground, sphere, minSpeed, speedScale }`, ou frappes données par le script `{ hits: [{ time, position, speed }], material }`, entendus par `impactScore` (voir [Sons d'impact](#sons-dimpact-matières)). |
| `tail` | `1` | Secondes pendant lesquelles une voix à état (`voice`) sonne encore après sa note, et les effets (`effects`) après la dernière note (0 à 30). |
| `room` | `false` | Réverbération calculée sur la géométrie de la scène, à la place de `reverb` : `true`, ou `{ source, listener, rays }` (positions `[x, y, z]` ou objets scriptés) ; voir [Acoustique de salle](#acoustique-de-salle-lancer-de-rayons-sonores). |

Le moteur déclare pour chaque shader de son (ces noms sont réservés) :

- `sampleRate()`, `noteCount()`, `noteAt(i)` (note `i` par ordre de début : `vec4f(début, durée,
  hauteur MIDI, vélocité)`), `firstNoteFrom(t)` (première note qui commence à `t` ou après) et
  `firstActiveNote(t)` (première note qui peut encore sonner à `t`) ;
- `midiHz(midi)` et `noiseAt(samp)`, un bruit blanc reproductible dans [-1, 1] ;
- une bibliothèque d'instruments : `SINE`, `TRIANGLE` et `SQUARE` (à bande limitée), `PIANO` (corde
  frappée : partiels légèrement étirés, extinction selon la hauteur, timbre qui s'assombrit, étouffée
  au relâchement), `ORGAN` (jeu de fonds 8', 4', 2 2/3', 2', 1 3/5', 1' : attaque des partiels aigus,
  second rang légèrement désaccordé, son tenu jusqu'au relâchement) et `SAX` (anche conique : attaque
  qui remonte vers la hauteur juste, timbre qui s'ouvre avec le souffle, vibrato sur les notes
  tenues, bruit de souffle). `instrumentVoice(instrument, note, samp)` joue une note et
  `scoreInstrument(instrument, samp)` toutes les notes qui sonnent à `samp`.

```js
score = await scoreImage("./examples/music/korobeiniki.musicxml", { animation: true });
sound = new SoundShader({ notes: score.animation.notes, reverb: 0.3 });
sound.code = `
fn mainSound(samp: i32, time: f32) -> vec2f {
  // Piano de la bibliothèque, doublé d'une basse personnalisée une octave plus bas, à gauche.
  var bass = 0.0;
  for (var i = firstActiveNote(time); i < noteCount(); i++) {
    let note = noteAt(i);
    if (note.x > time) { break; }
    bass += instrumentVoice(TRIANGLE, vec4f(note.xy, note.z - 12.0, note.w), samp);
  }
  return vec2f(0.6 * scoreInstrument(PIANO, samp)) + vec2f(0.3, 0.1) * bass;
}`;
await soundtrack(sound);
```

Les voix de la bibliothèque calculent leur phase depuis le début de la note, à partir de l'indice
d'échantillon : un morceau reste juste après des heures de lecture. Un code qui dépend de l'instant
absolu (`time` en `f32`) perd de la précision au fil des minutes ; dériver plutôt le temps local
d'une mesure ou d'une note de `samp`, comme le fait l'exemple suivant.


`examples/scripts/rainbow-spektrum.js` porte « Rainbow Spektrum » de Wolle60
([Shadertoy ffScDd](https://www.shadertoy.com/view/ffScDd), WTFPL) : des barres néon aux couleurs du
spectre suivent chacune une bande de fréquences au-dessus d'un sol de dalles de verre qui les reflète.
Son onglet Sound (groove en fa mineur à 124 BPM : kick, clap, charleston, basse, nappe qui pompe,
arpège en écho) devient le `mainSound` d'un `SoundShader` sans fin, ses phases calculées dans la mesure
courante ; son bruit vient de `noiseAt`. L'image ne lit pas le son : comme l'original, elle calcule le
spectre à partir du même plan de morceau, un code « Common » WGSL partagé tel quel par le
`SoundShader` et l'`ImplicitSurface`. `MODE = "2d"` reprend l'image d'origine dans `sky()` (raster) ;
`MODE = "3d"` en fait une scène : trois rangées de barres émissives à des profondeurs différentes sur
un sol de verre, ombrées en raster par `shade()`/`sky()` (reflets et halos calculés dans les plans des
rangées) et éclairées physiquement en path tracing (`PATH_TRACED`), où le sol reflète les barres.

| Shadertoy (original) | `MODE = "2d"` (raster) |
|---|---|
| ![Original](images/rainbow-spektrum/rainbow-spektrum-shadertoy.png) | ![2D](images/rainbow-spektrum/rainbow-spektrum-2d.png) |
| **`MODE = "3d"` (raster)** | **`MODE = "3d"`, path tracing (128 échantillons débruités)** |
| ![3D raster](images/rainbow-spektrum/rainbow-spektrum-3d.png) | ![3D path tracing](images/rainbow-spektrum/rainbow-spektrum-3d-pt.png) |

Les scripts musicaux d'exemple (`p41-korobeiniki.js`, `p41-trainees.js`, `p42-korobeiniki.js`,
`colonnes-sonores.js`, `p43-orgue.js`, `saxophone-notes.js`) jouent leur partition avec un
`SoundShader` : instruments de la bibliothèque, ou instruments composés dans le script, comme l'orgue
de `p43-orgue.js` (jeu de fonds doublé d'un bourdon 16', chaque tuyau placé dans l'image stéréo comme
sur la façade).

### Son spatialisé (3D)

Un `SoundShader` peut placer ses sons dans la scène : l'**auditeur est la caméra**. Le long de ses
clés (`addCameraKeyframe`), sa trajectoire est échantillonnée à 60 Hz et la lecture comme l'export
vidéo entendent exactement la même chose ; sans clés, c'est la caméra du moment, relue à chaque
bloc de son (un déplacement à la souris s'entend donc avec 1 à 2 s de retard). L'analyse
(`soundAnalysis`) entend depuis l'origine, tournée vers −Z. Le moteur déclare :

- `spatial(position: vec3f, time: f32) -> vec4f` : pour un son émis en `position` et entendu à
  `time`, gains des oreilles gauche et droite (`xy`) et retards d'arrivée en secondes (`zw`).
  Le gain décroît en 1/distance au-delà d'une unité ; l'oreille opposée est atténuée (jusqu'à
  9,5 dB) et un son de dos un peu assourdi ; le retard est distance / `speedOfSound` (au plus 1 s)
  plus la différence interaurale d'une tête de 8,75 cm de rayon (jusqu'à 0,66 ms). Jouer chaque
  oreille à `time - retard` produit l'effet Doppler quand la distance varie ;
- `notePosition(i) -> vec4f` (`xyz`, et `w` = 1 si la note a une position) ;
- `spatialScore(instrument, samp) -> vec2f` : toutes les notes, celles qui ont une position
  entendues depuis elle, les autres au milieu ; `spatialVoice(instrument, note, position, samp)` ;
- `emitterCount()`, `emitterPosition(i, time) -> vec3f` (sources de `emitters`, interpolées entre
  leurs clés) et `emitterSpatial(i, time) -> vec4f`, qui prend la position de la source à l'instant
  où le son l'a quittée (effet Doppler exact d'une source en mouvement) ;
- `listenerPosition(time) -> vec3f` ;
- `spatialDirection(position, time) -> vec2f` : azimut (`x`, radians depuis l'avant, positif à droite)
  et élévation (`y`, positive au-dessus) dans le repère de la caméra ;
- `emitterSource(i, time) -> vec3f` : position de la source i quand le son entendu à `time` l'a
  quittée (`emitterSpatial(i, time)` vaut `spatial(emitterSource(i, time), time)`) ;
- `spatialEchoCount()` et `spatialEcho(direction, n) -> vec2f` : écho `n` (retard supplémentaire en
  secondes, gain) ; l'écho 0 est le son direct, seul sans `elevation`.

**Indice de hauteur** (`elevation: true`) : la hauteur d'une source ne s'entend pas par les écarts
entre oreilles mais par les replis de l'oreille externe, dont les échos très brefs (0,05 à 0,4 ms)
creusent dans les aigus des creux qui se déplacent avec la hauteur, et par l'écho de l'épaule
(jusqu'à 1,2 ms, sources au-dessus seulement). Le moteur reprend le modèle structurel de Brown et
Duda (1998) : cinq échos d'oreille et un d'épaule, dont les retards dépendent de l'élévation et de
l'azimut. `spatialScore` et `spatialVoice` les appliquent ; une voix écrite dans le script parcourt
`spatialEcho` (une seule boucle, donc un seul appel de la voix) :

```wgsl
let source = emitterSource(0u, time);
let ears = spatial(source, time);
let direction = spatialDirection(source, time);
var heard = vec2f(0.0);
for (var k = 0u; k < 2u * spatialEchoCount(); k++) {
  let echo = spatialEcho(direction, k / 2u);
  heard[k % 2u] += echo.y * voice(time - ears[2u + k % 2u] - echo.x);
}
return heard * ears.xy;
```

L'effet est réel mais plus faible que la latéralisation : le modèle est générique (non adapté à une
oreille), il s'entend surtout au casque sur des sons riches en aigus (bruit, chocs, bourdonnement),
à peine sur une note pure, et mieux quand la caméra bouge. Une source derrière a les mêmes échos
d'oreille qu'une source au-dessus.

```js
bee = new Sphere({ radius: 0.1 });
bee.translateKeyframes = [{ time: 0, translate: [-20, 1, -2] }, { time: 96, translate: [20, 1, -2] }];
sound = new SoundShader({ duration: 4 });
sound.emitters = [bee];
sound.notes = [{ time: 0, duration: 1, midi: 72, position: [3, 1, -4] }];
sound.code = `fn mainSound(samp: i32, time: f32) -> vec2f {
  // La note sonne à droite devant ; l'abeille passe devant la caméra, de gauche à droite.
  let ears = emitterSpatial(0u, time);
  var buzz = vec2f(0.0);
  for (var ear = 0; ear < 2; ear++) { buzz[ear] = sin(6.2831853 * fract(220.0 * (time - ears[2 + ear]))); }
  return spatialScore(PIANO, samp) + 0.3 * buzz * ears.xy;
}`;
await soundtrack(sound);
```

Les trajectoires des `emitters` sont lues à l'appel de `soundtrack()` : rappeler `soundtrack(sound)`
après avoir changé leurs clés. Écouter au casque.

`examples/scripts/p46-ronde-sonore.js` fait sonner tour à tour huit cloches en cercle autour d'une
caméra qui tourne, pendant qu'une luciole bourdonnante décrit un huit qui la frôle (effet Doppler),
au-dessus puis en dessous d'elle (`elevation`) ; `examples/scripts/araignee.js` fait entendre chaque
pied depuis le point où il se pose, en contrebas.

| Raster (10 s) |
|---|
| ![Raster](images/p46/p46-ronde-sonore.png) |

### Synthèse avec état (voix et effets)

`mainSound` est évalué pour chaque échantillon indépendamment : il ne peut ni filtrer (filtre
récursif), ni réinjecter (écho), ni faire circuler une onde dans une corde. Deux fonctions
facultatives du code le permettent, chacune avec sa **mémoire d'état** :

- `fn voice(note: vec4f, index: u32, n: i32) -> vec2f` : appelée pour chaque note de `notes`, de son
  début jusqu'à `tail` secondes après sa fin, **échantillon après échantillon** (`n` = échantillons
  depuis le début de la note, `index` = son rang, pour `notePosition`). Un thread GPU par note
  (128 notes simultanées au plus) ; sa mémoire (4096 nombres, nulle au début de la note) est la
  sienne ;
- `fn effects(input: vec2f, samp: i32, time: f32) -> vec2f` : reçoit le mélange (`mainSound` plus
  les voix) **dans l'ordre du temps depuis 0**, avec une mémoire de 131 072 nombres.

Avec `voice`, `mainSound` devient facultatif. La mémoire se lit et s'écrit par `stateLoad(i)`,
`stateStore(i, v)` et `stateSize()` (dans `voice` et `effects` seulement : `mainSound` calcule
tous les échantillons à la fois). Les fonctions du moteur prennent une adresse `base` dans cette
mémoire ; deux appels doivent utiliser des zones distinctes :

| Fonction | Zone | Effet |
|---|---|---|
| `pluck(note, n, base, decay) -> f32` | `rate / f + 4` | Corde pincée (Karplus-Strong) : une salve de bruit circule dans une ligne d'une période, moyennée et accordée à chaque passage ; s'éteint de 60 dB en `decay` secondes, puis en 70 ms après la note. |
| `reed(note, n, base) -> f32` | `rate / (2 f) + 1` | Clarinette (guide d'onde d'après STK) : colonne d'air, table de réflexion de l'anche, souffle avec attaque, vibrato et bruit, coupé à la fin de la note. |
| `svf(base, input, cutoff, q) -> vec3f` | 2 | Filtre à variables d'état résonant : passe-bas (`x`), passe-bande (`y`), passe-haut (`z`) à `cutoff` Hz, résonance `q` (0,5 doux, 10 sonnant). |
| `echo(base, size, input, seconds, feedback, wet) -> vec2f` | `1 + 2 size` | Écho stéréo réinjecté : ajoute `wet` × le son d'il y a `seconds` (moins de `size / rate`), réinjecté avec `feedback` (< 1). |
| `chorus(base, size, input, time, rate, depth, wet) -> vec2f` | `1 + 2 size` | Chorus : chaque canal relit le son d'il y a 7 à 7 + `depth` ms, en balançant à `rate` Hz en opposition de phase. |
| `compress(base, input, threshold, ratio, attack, release) -> vec2f` | 1 | Compresseur : au-dessus de `threshold` dB, le niveau monte `ratio` fois moins vite ; enveloppe de crête (`attack`, `release` en secondes). |

```js
sound = new SoundShader({ notes, tail: 1.5 });
sound.code = `
fn voice(note: vec4f, index: u32, n: i32) -> vec2f {
  // Corde pincée, puis filtre résonant à 1,5 kHz (zones 0 et 1000 de la mémoire de la voix).
  return vec2f(svf(1000u, pluck(note, n, 0u, 2.0), 1500.0, 2.0).x);
}
fn effects(input: vec2f, samp: i32, time: f32) -> vec2f {
  let spaced = echo(0u, 40000u, input, 0.3, 0.4, 0.3);
  return compress(80001u, spaced, -18.0, 3.0, 0.005, 0.25);
}`;
await soundtrack(sound);
```

**Reproductibilité** : la voix d'une note continue d'un bloc de son au suivant et, après un saut dans
la barre de temps, est recalculée depuis le début de sa note ; les effets reprennent du dernier état
enregistré (toutes les 4,5 s environ) au-delà duquel ils recalculent dans l'ordre. Lecture,
déplacement et export vidéo produisent donc exactement les mêmes échantillons. Le rendu reste
rapide (environ 8 fois le temps réel sur un GPU intégré pour une harpe et une clarinette avec
effets) ; une note très longue coûte son recalcul après un saut, et un long son avec effets son
calcul depuis 0 au premier saut lointain.

`examples/scripts/p47-harpe.js` fait jouer une harpe de 12 cordes pincées et une clarinette filtrée,
avec chorus, écho et compresseur ; à l'image, chaque corde vibre selon l'énergie du son à sa
hauteur (`audioSpectrum`).

| Raster (9,1 s) |
|---|
| ![Raster](images/p47/p47-harpe.png) |

### Sons d'impact (matières)

Un impact sonne comme la **matière** frappée : quelques modes propres (fréquence, amortissement,
gain), plus graves et plus longs pour un objet plus grand, les aigus s'éteignant d'abord, sur un
court bruit de contact. La matière se donne par un nom (`"metal"`, `"glass"`, `"wood"`, `"stone"`,
`"plastic"`), par un **objet scripté**, dont le matériau MaterialX et la taille décident (métal s'il
est métallique, verre s'il est transmissif, bois s'il est chaud et mat, pierre s'il est rugueux,
plastique sinon ; `standard_surface` ou `open_pbr_surface`, valeurs non connectées), ou par des
modes explicites `{ modes: [{ frequency, decay, gain }], noise }` (8 modes au plus).

`sound.impacts` liste les sources :

- `{ particles: système, ground, sphere, minSpeed: 0.5, speedScale: 5 }` : les **rebonds** d'un
  `ParticleSystem` sur son sol (`ground`) et sa sphère (`collider`), calculés sur GPU avec les mêmes
  pas que l'affichage (un rebond s'entend à l'instant où on le voit). Chaque surface sonne avec sa
  matière (muette sans) ; les rebonds plus lents que `minSpeed` sont muets (une particule posée
  touche le sol à chaque pas), et `speedScale` est la vitesse d'un coup de pleine force ;
- `{ hits: [{ time, position, speed }], material }` : des **frappes** calculées par le script (un
  mécanisme, une main, des pas).

Le moteur déclare `impactScore(samp) -> vec2f` (tous les impacts, chacun entendu depuis son point,
voir [Son spatialisé](#son-spatialisé-3d)), et pour un traitement propre au script `impactCount()`,
`impactAt(i)` (`vec4f(instant, force 0 à 1, matière, aléa)`), `impactPosition(i)` et
`impactSound(i, x)` (le son de l'impact `x` secondes après lui). Les rebonds sont calculés une fois,
à la création du son, sur sa durée (10 minutes sans fin), 65 536 au plus par source.

```js
floor = new StandardSurface(); floor.base_color = [0.45, 0.28, 0.14]; floor.specular_roughness = 0.6;
bell = new StandardSurface(); bell.base_color = [0.9, 0.65, 0.3]; bell.metalness = 1;
dome = new Sphere({ radius: 0.5, material: bell });
marbles = new ParticleSystem({ prototype: new Sphere({ radius: 0.03 }), collider: dome, ground: -0.5, restitution: 0.6 });
marbles.origin = [0, 1.5, 0]; marbles.positionSpread = [0.4, 0, 0.4]; marbles.rate = 8;
sound = new SoundShader({ duration: 10 });
// Le dôme sonne comme son matériau (métal), le sol comme du bois.
sound.impacts = [{ particles: marbles, sphere: dome, ground: "wood" }];
sound.code = `fn mainSound(samp: i32, time: f32) -> vec2f { return impactScore(samp); }`;
await soundtrack(sound);
```

La synthèse modale est linéaire : le son de plusieurs coups est la somme des réponses de chaque coup,
si bien que les impacts se calculent sans état, échantillon par échantillon, et se placent un par un
dans l'espace ; un modèle non linéaire (choc qui sature, ressort) s'écrit avec `voice` et la mémoire
d'état ([Synthèse avec état](#synthèse-avec-état-voix-et-effets)).

`examples/scripts/p48-interrupteurs.js` reprend « Lightswitch polyrhythm » de Polyfjord : huit bras
articulés basculent huit interrupteurs à deux faces, chacun à son tempo (polyrythmie), et chaque appui
claque comme le plastique du basculeur sur le bois de sa plaque. `examples/scripts/p48-xylophone-matieres.js`
fait jouer à un bras un « xylophone » de sept matières (acier, laiton, verre, chêne, ardoise, marbre,
plastique) : chaque barre sonne comme son matériau MaterialX et sa longueur.

| Interrupteurs (path tracing) | Xylophone de matières (path tracing) |
|---|---|
| ![Interrupteurs](images/p48/p48-interrupteurs.png) | ![Xylophone](images/p48/p48-xylophone-matieres.png) |

### Acoustique de salle (lancer de rayons sonores)

Le moteur calcule la réverbération **de la scène elle-même** : des rayons sonores partent de la source
dans toutes les directions et rebondissent sur les maillages visibles (les mêmes BVH que le path
tracer ; les `ImplicitSurface` sont ignorées). Chaque surface absorbe une part de l'énergie selon son
matériau MaterialX, en trois bandes (250, 1000 et 4000 Hz), et en diffuse une partie ; l'air absorbe
les aigus avec la distance. L'énergie qui traverse une sphère de 0,5 m autour de l'auditeur, rangée
par instant d'arrivée (1 ms), forme l'histogramme de la salle ; sa décroissance de Schroeder donne le
temps de réverbération **RT60** (de −5 à −35 dB, ou −25 dB, prolongé à 60 dB). Une salle fermée suit
les formules de Sabine et d'Eyring ; en plein air, les rayons s'échappent.

| Matière (déduite du matériau) | Absorption 250 / 1000 / 4000 Hz | Exemple |
|---|---|---|
| tissu (rugosité ≥ 0,85 ou `sheen` ≥ 0,3, non métal ni verre) | 0,20 / 0,55 / 0,70 | rideaux, tapis, canapé |
| bois (chaud, saturé, rugosité ≥ 0,35) | 0,15 / 0,10 / 0,08 | parquet, lambris |
| pierre (rugosité ≥ 0,5) | 0,02 / 0,04 / 0,07 | murs, marbre, plâtre |
| verre (`transmission` ≥ 0,5) | 0,18 / 0,06 / 0,04 | vitrages |
| métal (`metalness` ≥ 0,5) | 0,03 / 0,03 / 0,04 | tôles |
| plastique (le reste, ou sans matériau) | 0,05 / 0,05 / 0,08 | — |

`room = await roomAcoustics({ source, listener, rays })` trace la scène construite jusque-là et
renvoie `bands` (`[250, 1000, 4000]`), `rt60` (secondes par bande, 0 si l'énergie s'échappe trop vite
pour mesurer), `lineOfSight` (chemin direct libre), `escaped` (rayons sortis de la scène) et `rays`.
`source` et `listener` sont des positions `[x, y, z]` ou des objets scriptés (leur `translate`) ; par
défaut, l'auditeur est l'œil de la caméra et la source 1 m devant lui. `rays` va de 100 à 100 000
(6000 par défaut) ; le calcul est réparti sur les cœurs du processeur (Web Workers).

`sound.room = { source, listener, rays }` (ou `true` pour les valeurs par défaut) fait **entendre**
cette salle : la réponse impulsionnelle stéréo (3 s, oreilles décorrélées) est synthétisée à partir de
l'histogramme, calée sur l'arrivée du son direct et relative à lui, et appliquée par convolution
après le shader, en lecture comme à l'export vidéo. Ses impulsions de signe aléatoire, de plus en
plus denses avec le temps, gardent les premières réflexions distinctes (un claquement reste un
claquement) et forment une queue dense ensuite. Elle remplace `reverb` et allonge la fin du son de 3 s. Elle est calculée au
démarrage de la lecture, une fois par état de la scène et par placement (source, auditeur).

```js
// Une salle de pierre de 10 × 4 × 6 m, un tapis absorbant.
stone = new StandardSurface(); stone.base_color = [0.5, 0.5, 0.52]; stone.specular_roughness = 0.7;
wool = new StandardSurface(); wool.base_color = [0.3, 0.2, 0.5]; wool.specular_roughness = 0.95;
for (const [c, s] of [[[0, -0.1, 0], [10.4, 0.2, 6.4]], [[0, 4.1, 0], [10.4, 0.2, 6.4]], [[0, 2, -3.1], [10, 4, 0.2]],
  [[0, 2, 3.1], [10, 4, 0.2]], [[-5.1, 2, 0], [0.2, 4, 6]], [[5.1, 2, 0], [0.2, 4, 6]]]) {
  wall = new Cube({ material: stone }); wall.translate = c; wall.scale = s;
}
rug = new Cube({ material: wool }); rug.translate = [0, 0.01, 0]; rug.scale = [4, 0.02, 3];
room = await roomAcoustics({ source: [-3, 1.5, -1], listener: [3, 1.6, 1] });
log(room.rt60);        // secondes à 250 / 1000 / 4000 Hz
sound.room = { source: [-3, 1.5, -1], listener: [3, 1.6, 1] };
await soundtrack(sound);
```

`examples/scripts/p49-trois-salles.js` compare trois volumes fermés vus par leur façade de verre : un
salon meublé (≈ 0,3 s à 1 kHz), un couloir de marbre (≈ 1,7 s) et un grand hall de pierre (≈ 3,9 s) ;
la liste « Salle » choisit celle que l'on entend (claquements de mains puis quelques notes).

| Trois salles (path tracing) |
|---|
| ![Trois salles](images/p49/p49-trois-salles.png) |

### Analyse du son (visuels audio-réactifs)

Le son d'un `SoundShader` est déterministe : le moteur le rend sur GPU puis en mesure, toujours sur
GPU, le **niveau** et le **spectre** à 60 images par seconde. L'image k décrit la fenêtre de son qui
se termine à k/60 s (46 ms ; quatre fois plus longue pour les bandes sous environ 220 Hz, pour
séparer les notes de basse). Les valeurs ne dépendent que de l'instant : lecture, déplacement dans la
barre de temps et export vidéo voient les mêmes. Elles sont dans [0, 1], interpolées entre images :

- **niveau** : RMS du son, 0 = −60 dB, 1 = 0 dB (sinusoïde pleine échelle) ;
- **spectre** à la position `x` dans [0, 1] : amplitude de la bande de fréquence
  `30 Hz × (16000 / 30)^x` (64 bandes logarithmiques, interpolées), 0 = −75 dB, 1 = −15 dB.

L'analyse porte sur le son sec, avant la réverbération de salle, mélangé en mono, et sur ses
10 premières minutes (un son sans fin : toute sa barre de temps) ; au-delà, les valeurs sont nulles.
Elle est calculée une fois par son (environ 2 s pour 10 minutes) et partagée.

En **WGSL**, donner le son à une `ImplicitSurface` (`sound: sound`) ou à une `Simulation`
(`sim.sound = sound`, alors lu aussi par l'`ImplicitSurface` liée) : son code dispose de
`audioLevel(time: f32) -> f32` et `audioSpectrum(time: f32, x: f32) -> f32`. Un matériau MaterialX
y accède par `attributes()` (`geompropvalue` « sdf »). Une surface ne peut pas recevoir un son à la
fois directement et par sa simulation.

En **JavaScript**, `analysis = await soundAnalysis(sound)` renvoie `analysis.level(t)`,
`analysis.spectrum(t, x)` (mêmes valeurs qu'en WGSL, `t` en secondes), `analysis.frequency(x)` (Hz),
ainsi que `rate` (60), `bands` (64), `frames` et `duration` (secondes analysées). Graver ces valeurs
en clés (`scaleKeyframes`, `translateKeyframes`, caméra) anime n'importe quel objet en restant
synchrone à l'export.

```js
sound = new SoundShader({ notes: score.animation.notes });
sound.code = `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.6 * scoreInstrument(PIANO, samp)); }`;
await soundtrack(sound);
// Une barre par bande, dont la hauteur suit le spectre.
bars = new ImplicitSurface({
  sound, bounds: { min: [-4, 0, -0.2], max: [4, 3, 0.2] },
  sdf: `fn sdf(p: vec3f, time: f32) -> f32 {
  let x = clamp(p.x / 8.0 + 0.5, 0.0, 1.0);
  let h = 0.1 + 2.5 * audioSpectrum(time, x);
  let q = vec3f(abs(fract(p.x * 4.0) - 0.5) - 0.35, abs(p.y - 0.5 * h) - 0.5 * h, abs(p.z) - 0.15);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}`,
});
// Une sphère qui bat au niveau du son, 30 clés par seconde.
analysis = await soundAnalysis(sound);
ball = new Sphere({ radius: 0.4 });
ball.translate = [0, 3.5, 0];
ball.scaleKeyframes = Array.from({ length: 24 * 30 + 1 }, (_, i) => ({ time: i / 30 * 24, scale: 0.5 + analysis.level(i / 30) }));
```

`examples/scripts/p45-anneau-spectral.js` fait danser un anneau de 72 barres (une bande chacune,
graves devant) autour d'une sphère qui bat au niveau du son, sur Korobeiniki.

| Raster (10,25 s) |
|---|
| ![Raster](images/p45/p45-anneau-spectral.png) |

## Rendu

| Fonction | Retour | Effet |
|---|---|---|
| `render.<paramètre> = v` | — | Réglage de rendu (table suivante) ; lecture : valeur courante. |
| `await render()` | échantillons | Relance le rendu et attend une image. |
| `await render(n)` | échantillons | Relance et attend `n` échantillons par pixel du path tracer (ou son arrêt sur convergence / budget de temps). En raster : une image. |
| `await converge(secondes = 600)` | `stats()` | Attend l'arrêt du path tracer ; demande `render.backend = "pathtracing"` et `render.stopOnConvergence = true` ou un `render.timeBudget`. |
| `await capture("x.png", { samples })` | — | Rendu path tracing de `samples` échantillons enregistré en PNG (indépendant de l'accumulation affichée). |
| `await capture("x.png", { samples, shutter: [t0, t1], steps })` | — | Idem avec flou de mouvement sur l'intervalle de temps `[t0, t1]`, réparti sur `steps` sous-images (16 par défaut). |
| `await capture("x.png", { samples, denoise: true })` | — | Idem, puis débruitage déterministe (vue beauty) avant l'enregistrement : quelques dizaines d'échantillons suffisent souvent. |
| `await video("x.mp4", { start, end, fps, samples, shutter, steps, denoise })` | — | Rend l'intervalle animé dans une vidéo MP4 ou WebM ; la progression en pourcentage apparaît dans la barre d'état et la tâche du script. |
| `stats()` | objet | État du rendu (ci-dessous). |

`video` capture `[start, end[` en codes temporels USD. `fps` est la cadence de
la vidéo (24 par défaut, au plus 120) ; la cadence USD sert à convertir les
codes temporels en secondes (24 si la scène n'en définit pas). Au plus 10 800
images sont encodées, soit trois minutes à 60 images/s. L'encodage reste en
mémoire ; le temps et la mémoire augmentent avec la durée, la résolution et
les échantillons. En path tracing, `samples` (1 par défaut) donne les
échantillons par image et `shutter: [ouverture, fermeture]` donne des décalages
relatifs à chaque image, en codes temporels ; `steps` règle les sous-images.
L'obturateur n'est pas disponible en raster. En path tracing, l'obturateur réévalue réellement la scène à plusieurs
instants pendant chaque image et produit un flou de mouvement ; augmenter `samples`
améliore cette intégration au prix du temps de rendu. L'instant initial est
restauré après l'export ; la lecture est mise en pause. L'encodage nécessite
WebCodecs et le codec du format choisi. En path tracing, `denoise: true` applique le
débruiteur neuronal du viewer à chaque image, comme en interactif : sur l'image tone-mappée,
avant le shader d'image ou d'objectif (bloom, vignettage…). Il demande la vue `beauty` ; le
raster le refuse.

`stats()` retourne :

| Champ | Contenu |
|---|---|
| `backend`, `drawnBy`, `fallback` | moteur demandé, moteur qui dessine (raster après un repli), raison du repli |
| `pathTracer` | `idle`, `compiling`, `ready`, `error` |
| `samples`, `adaptive`, `paused` | échantillons (balayages en adaptatif), modes |
| `elapsed`, `stopReason` | temps de rendu actif (s), raison de l'arrêt |
| `samplesPerSecond`, `noise`, `maxNoise`, `variance` | débit, bruit relatif moyen et maximal, variance |
| `remaining`, `budgetRemaining` | estimation avant la cible de bruit, budget restant (s) |
| `time`, `warnings` | instant courant, nombre d'avertissements |
| `gpuMemory` | `{ total, peak, textures, buffers, budget?, textureLimit }` (octets) |

## Paramètres de rendu (`render.*`)

Les instructions sont exécutées dans l'ordre : pour un script destiné au path tracing,
placer `render.backend = "pathtracing";` **avant** `await scene(...)` et les affectations
de matériaux. Une sélection du backend en fin de script ne supprime pas les compilations
raster déjà déclenchées pendant le chargement.

| Paramètre | Valeurs |
|---|---|
| `backend` | `"raster"`, `"pathtracing"` |
| `resolution` | `128`, `256`, `512`, `1024`, `"1024x768"`, `"1280x720"`, `"1920x1080"` |
| `depth` | profondeur du path tracing, entier 0–64 |
| `quality` | qualité raster : `"interactive"`, `"reference"` |
| `environment` | éclairage par l'environnement (booléen) |
| `denoise` | débruitage du path tracing (booléen) |
| `exposure` | exposition en EV (nombre) |
| `tonemap` | `"none"`, `"reinhard"`, `"acesFilmic"` |
| `view` | `"beauty"`, `"albedo"`, `"normal"`, `"depth"`, `"variance"`, `"emission"`, `"transmission"` |
| `adaptive` | échantillonnage adaptatif (booléen) |
| `noiseTarget` | cible de bruit relative, 0,005–0,25 |
| `stopOnConvergence` | arrêt automatique à la cible (booléen) |
| `timeBudget` | budget de temps actif en secondes (0 : illimité) |
| `paused` | pause de l'accumulation (booléen) |
| `compare` | comparaison brut/débruité (en pause, débruitage actif) |
| `temporalHistory` | échantillons gardés après un changement dynamique (0 : relance) |
| `memoryBudget` | budget mémoire GPU en Mio (0 : sans budget) |

`exposure`, `tonemap` et `view` ne relancent pas l'accumulation.

## Enregistrement de fichiers

| Appel | Fichier |
|---|---|
| `await save("rendu.png")` | image affichée (PNG) |
| `await save("aov.pfm")` | AOV sélectionnée par `render.view` (PFM 32 bits ; path tracing, `view` ≠ `"beauty"`) |
| `await save("diagnostics.json")` | journal des diagnostics |
| `await save("materiau.mtlx", m)` | document MaterialX du matériau `m` du script |
| `await save("scene.usda")` | scène des primitives du script : couche USD (gprims `Sphere`, `Cube`, `Cylinder`, `Cone`, `Capsule`, `Plane`, `PointLight` ; tore, disque et objets déformés en `Mesh`) et un `<matériau>.mtlx` par matériau, écrits dans le même dossier |
| `await capture("x.png", { … })` | voir [Rendu](#rendu) |
| `await video("animation.mp4", { start: 0, end: 24 })` | vidéo MP4 (ou WebM) ; voir [Rendu](#rendu) |

Les noms peuvent contenir des sous-dossiers (`"seq/frame-01.png"`), pas `..`. Destination :
téléchargement dans le viewer, dossier `--out` avec `npm run script`, téléchargement côté client
pour un [rendu distant](REMOTE_RENDER.md).

## Animation et transformations

`await importMesh("objet.usda", "/Chemin/Mesh")` importe la géométrie locale
d'un prim USD `Mesh` comme objet scriptable. On peut lui affecter `material`,
`translate`, `rotate`, `scale` et une pile `deformers` ; la géométrie triangulée
et ses échantillons de déformation sont incorporés à l'export USD. Seuls les
points, normales et coordonnées `primvars:st` sont conservés : les
transformations et matériaux USD d'origine ne sont pas importés et doivent
être définis sur l'objet du script. Les couches doivent être en USDA et la
géométrie source statique, sans trous ni GeomSubsets, avec
`subdivisionScheme = "none"` et sans autres primvars. Ces cas non pris en
charge sont signalés par une erreur.

`await importMesh("objet.obj", "/World/Mesh")` charge un OBJ indépendant :
le second argument conserve la forme de l'API USD mais ne sélectionne pas de
sous-objet OBJ. Tous ses maillages triangulés sont regroupés, avec leurs normales
et UV ; les matériaux MTL ne sont pas chargés. Le graphe de scène incorpore les
fichiers locaux dans une URL `data:model/obj;base64,…`, conservée dans le script,
et leur géométrie dans l'export USD. Les lignes/points OBJ sont ignorés avec un
avertissement ; l'absence de triangles est une erreur.

`await importMesh(url, chemin, { maxEdgeLength, within: { min, max } })` raffine
le maillage à l'import : toute arête plus longue que `maxEdgeLength` (unités du
maillage, en espace objet) est coupée en son milieu, jusqu'à ce qu'il n'en reste
plus, et seulement près de la boîte `within` si elle est donnée (une extrémité
ou le milieu de l'arête dedans). Les nouveaux points suivent la surface courbe
décrite par les normales (milieu d'Hermite) ; les arêtes vives restent droites
et les coutures (UV, normales) ne s'ouvrent pas. Utile avant un déformeur `Field`
qui grave un motif plus fin que le maillage d'origine. Au-delà de 4 000 000 de
triangles, l'import échoue : augmenter `maxEdgeLength` ou réduire `within`.

```js
// Raffine la panse d'une théière à 0,6 mm, puis y grave un motif (voir theiere-frise-grecque.js).
teapot = await importMesh("./scenes/pathtracer/renderman/teapot.obj", "/World/Mesh", {
  maxEdgeLength: 0.0006, within: { min: [-0.1, 0.056, -0.07], max: [0.03, 0.074, 0.07] },
});
```

`examples/scripts/theiere-frise-grecque.js` reconstruit la scène « LamaConductor - Conductor
Tint » (mêmes OBJ, matériaux `materials.mtlx#conductor_tint`, éclairage et caméra), raffine la
panse puis y grave une frise grecque en creux de 0,7 mm avec un déformeur `Field` : un champ
MaterialX enfonce les sommets vers l'axe là où le motif de la grecque est actif.

| Théière gravée (path tracing) | Détail de la frise |
|---|---|
| ![Théière gravée](images/frise/theiere-frise-grecque.png) | ![Détail](images/frise/theiere-frise-grecque-detail.png) |

| Fonction | Retour | Effet |
|---|---|---|
| `timeline()` | `{ start, end, fps }` ou `undefined` | Intervalle d'une scène animée. |
| `time()` | nombre | Instant courant (code temporel). |
| `await setTime(t)` | — | Évalue la scène à l'instant `t`. |
| `transform({ translate, rotate, scale })` | `number[16]` | Matrice : échelle (nombre ou `[x, y, z]`), puis rotations X, Y, Z en degrés, puis translation. |

La vue affiche une barre de temps pour les scènes animées et les matériaux
utilisant `time` ou `frame`. Elle permet de lire, arrêter et choisir l'instant ;
déplacer le curseur met la lecture en pause. Sans intervalle USD, elle utilise
par défaut les codes 0 à 240 à 24 codes par seconde, prolongés jusqu'à la fin du son et
de la dernière clé de caméra pour une scène sonore (`soundtrack`) ; un son sans fin donne 10 minutes.
La lecture et le déplacement du curseur appliquent aussi les clés de caméra (`addCameraKeyframe`),
comme l'export vidéo, sauf pendant la lecture propre de la caméra.

## Lumières et caméra

| Fonction | Retour | Effet |
|---|---|---|
| `lights()` | `{ path, type }[]` | Lumières de la scène. |
| `setLight("/lumière", { intensity, exposure, color, transform })` | — | Modifie les champs donnés (`color` : 3 nombres, `transform` : 16) ; sans changements : valeurs de la scène. |
| `setCamera({ eye, target, fov, near, far, projection })` | — | Place et règle la caméra ; `fov` est le champ vertical en degrés, projection `perspective` ou `orthographic`. |
| `sceneCameras()` | `{ path, projection }[]` | Caméras importées de la scène. |
| `await selectSceneCamera(path)` | — | Sélectionne une caméra importée. |
| `cameraViews()` | `{ name }[]` | Noms des cadrages mémorisés dans le viewer. |
| `await saveCameraView(name)` | — | Enregistre ou remplace le cadrage courant. |
| `await goToCameraView(name, durationSeconds = 0)` | — | Applique un cadrage, immédiatement ou par transition (0 à 30 secondes). |
| `await addCameraKeyframe(time)` | — | Enregistre ou remplace la pose courante à l'instant de timeline indiqué. Non annulable : efface l'historique d'annulation (un script pose souvent des milliers de clés). |
| `await removeCameraKeyframe(time)` | — | Supprime la clé caméra à cet instant ; échoue si aucune clé ne s'y trouve. Non annulable, comme `addCameraKeyframe`. |
| `await setCameraTime(time)` | — | Évalue les poses clés de caméra à cet instant. |
| `cameraPose()` | `{ eye, target, fov, near, far, distance, projection }` | Pose courante (`fov` en degrés), y compris après une navigation à la souris ou au clavier. |

**Navigation au clavier** (après un clic dans la vue) : ZQSD/WASD ou flèches pour avancer et
glisser, E/A (QWERTY : E/Q), Espace/C ou Page haut/bas pour monter et descendre, Maj pour aller
4 × plus vite. Les touches sont physiques (`KeyboardEvent.code`) : elles gardent leur position
quelle que soit la disposition du clavier. La vitesse suit la distance de cadrage (0,6 distance par
seconde).

### Scripts interactifs

| Fonction | Effet |
|---|---|
| `onFrame(({ dt, elapsed, keys }) => …)` | Après la fin du corps du script, appelée à chaque image jusqu'à l'arrêt du script, jamais en parallèle (une fonction `async` est attendue). `dt` et `elapsed` sont en secondes ; `keys` est le `Set` des codes physiques enfoncés (`"KeyW"`, `"ArrowUp"`…). |
| `onKey(event => …)` | Reçoit chaque touche de la vue : `{ type: "down" \| "up", key, code, repeat, shift, ctrl, alt, meta, preventDefault() }` ; `preventDefault()` retire la touche du mode vol. |
| `onClick(event => …)` | Reçoit chaque clic sur l'image (appui et relâchement à moins de 5 pixels : glisser fait toujours tourner la caméra) : `{ x, y, button, shift, ctrl, alt, meta, ray: { origin, direction } }`. `x`, `y` vont de 0 à 1 depuis le coin supérieur gauche de l'image ; `ray` est le rayon de la caméra par ce pixel, en espace monde (direction unitaire). Pas de clic en mode « Select object ». |
| `b = addButton("libellé", b => …)` | Bouton affiché sur la vue, en haut à droite, dans l'ordre de création. La fonction reçoit le bouton à chaque appui. `b.label` change le libellé, `b.active = true` l'affiche enfoncé (bascule), `b.remove()` le retire. |
| `c = addChoice("libellé", ["A", "B"], (valeur, c) => …)` | Liste déroulante parmi les boutons ; la première valeur est choisie au départ. La fonction reçoit la valeur choisie et la liste. `c.value = "B"` change la sélection sans appeler la fonction ; `c.choices`, `c.label`, `c.remove()` comme pour un bouton. |
| `t = addText("texte")` | Texte flottant sur la vue, en haut à gauche (retours à la ligne conservés), pour expliquer la scène et ses commandes. `t.text` le remplace, `t.remove()` le retire ; un clic sur le panneau le replie sur sa première ligne. |

Les boutons et listes n'existent que pendant l'exécution : ils disparaissent à l'arrêt du script.
Un appui ou un choix fait pendant le corps du script (par exemple pendant un `render()`) est traité
à la fin du corps, à l'ouverture de la session ; pour une liste, seul le dernier choix compte.
Les textes restent affichés jusqu'à l'exécution suivante, même pour un script sans session.
`addButton`, `addChoice` et `onClick` ouvrent, comme `onFrame` et `onKey`, une session interactive.
Dans les rappels, `time()` lit l'instant du viewer : la barre de temps (lecture, curseur) le
déplace aussi.

```js
follow = true;
followButton = addButton("Suivi caméra", b => { follow = !follow; b.active = follow; });
followButton.active = true;
addChoice("Vue", ["Corps", "Squelette"], value => log("vue", value));
addText("Clic au sol : nouveau point\nBouton Suivi caméra : caméra libre");
onClick(({ ray }) => {
  if (ray.direction[1] >= 0) return; // vers le ciel
  const t = -ray.origin[1] / ray.direction[1];
  log("sol", ray.origin[0] + t * ray.direction[0], ray.origin[2] + t * ray.direction[2]);
});
```

Le script reste « en cours » tant que la session dure : **Arrêter** la termine normalement. Les
commandes du viewer appelées dans les rappels (`setCamera`, `setTransform`, `setLight`…) et les
changements des primitives sont appliqués à la fin de chaque image ; `setCamera` n'y crée pas
d'entrée d'annulation. Une erreur dans un rappel arrête la session. La validation en direct et les
exécutions sans viewer interactif (`npm run script`, rendu distant, grille) n'ouvrent pas de
session : le script se termine après son corps.

Les vues et poses clés sont conservées dans les projets `.mxproject`. Les commandes et
limites de l'interface sont décrites dans [CAMERA_WORKFLOW.md](CAMERA_WORKFLOW.md).

## Variantes USD et paramètres de matériau

| Fonction | Retour | Effet |
|---|---|---|
| `expose(nœud, "entrée", "libellé"?)` | — | Déclare une entrée littérale modifiable dans l'onglet **Paramètres** du script exécuté. |
| `variants()` | `{ path, set, variants, selection }[]` | Variant sets de la scène. |
| `await setVariant("/prim", "set", "variante")` | — | Sélectionne une variante (recomposition). |
| `materialParameters("/objet")` | `{ id, label, type, value, min, max }[]` | Paramètres exposés en uniformes. |
| `await setMaterialParameters("/objet", { id: valeur })` | — | Modifie des paramètres sans recompilation ; valeur : nombre, booléen ou tableau. |

`expose` accepte une entrée littérale ou son défaut du NodeDef, pas une connexion.
Une entrée ne peut être déclarée qu'une fois. L'onglet conserve les types numériques,
booléens, chaînes, énumérations, couleurs, vecteurs et matrices ; il ne liste que les
entrées déclarées par le dernier script exécuté. Les modifications ne changent pas le
texte du script et ne réexécutent pas ses commandes. Elles réappliquent les matériaux
et les shaders d'environnement, d'image, d'AOV ou de filtre de lumière concernés ;
la dispersion est reconstruite sans réexécuter le script. La réapplication d'un
matériau peut nécessiter une recompilation. Pour les presets développés en graphes,
les autres modifications sont conservées ; si une entrée nécessaire a été reconnectée
ou que son nœud ne peut plus être identifié, la modification est refusée.
Les entrées non liées à un shader actif sont refusées. Une erreur pendant une
modification touchant plusieurs cibles peut laisser certaines cibles déjà modifiées :
vérifier le rendu.

Les contrôles appartiennent à l'exécution courante : ils deviennent périmés si la
scène est remplacée et ne sont pas restaurés à l'ouverture d'un projet. Relancer le
script les recrée avec les valeurs du script. Le panneau général des paramètres de
matériau reste indépendant de cet onglet. La reconstruction de la dispersion et le
déplacement d'un filtre de lumière effacent l'historique d'annulation.

## Messages, vérifications et diagnostic

| Fonction | Retour | Effet |
|---|---|---|
| `log(a, b, …)` | — | Message dans la console de l'éditeur (`npm run script` : sortie standard) ; nœuds affichés par leur nom, primitives par leur chemin, objets en JSON. |
| `check(condition, "message")` | — | Arrête le script si `condition` est fausse, sinon journalise `OK  message`. Ignorée pendant la validation en direct. |
| `capabilities()` | objet | Adaptateur GPU, limites, `features`, support par backend, `mobile`. |
| `diagnostics()` | `{ level, code, message }[]` | Journal des diagnostics. |

## Règles d'exécution

- **Ordre** : les actions du viewer (`setTime`, `setTransform`, `setVisibility`, `setLight`,
  `setCamera`, `setVariant`, `setMaterialParameters`, réglages `render.*`) s'exécutent dans l'ordre
  du script ; `await` y est facultatif, mais une erreur non attendue arrête les commandes suivantes.
  `scene`, `assign`, `load`, `render(n)`, `converge`, `capture`, `save` sont asynchrones : les
  attendre avec `await`.
- **Validation en direct** (pendant la saisie) : les nœuds sont construits et les commandes
  vérifiées, sans les exécuter ; après `scene()`, `objects()`, `lights()`… répondent comme pour une
  scène vide, `material()` retourne un matériau de substitution et `check` est ignorée. Au-delà de
  2 s, la validation s'arrête (« infinite loop? »).
- **Pause, pas à pas, arrêt** : l'éditeur peut suspendre le script avant chaque instruction
  (et l'accumulation du path tracer) et l'arrêter, y compris pendant une commande du viewer. Les
  fonctions non `async` du script s'exécutent sans pause.
- **Script seul** : sans `scene`, `render`, `assign`… (aucune commande du viewer), **Appliquer**
  affecte le matériau du script à l'objet sélectionné.
- **Noms réservés** : `scene`, `objects`, `render`, `assign`, `load`, `save`, `log`, `check`,
  `stats`, `converge`, `video`, `importMesh`, `scoreImage`, `diagnostics`, `capabilities`, `timeline`, `setTime`, `setTransform`,
  `setVisibility`, `lights`, `setLight`, `setCamera`, `sceneCameras`, `selectSceneCamera`,
  `cameraViews`, `saveCameraView`, `goToCameraView`, `addCameraKeyframe`, `removeCameraKeyframe`,
  `setCameraTime`, `cameraPose`, `onFrame`, `onKey`, `onClick`, `addButton`, `addChoice`, `addText`,
  `variants`, `setVariant`,
  `materialParameters`, `setMaterialParameters`, `expose`, `Math`, les classes de nœuds et les classes de
  primitives (`Sphere`, `Cube`, `Cylinder`, `Cone`, `Capsule`, `Torus`, `Plane`, `Disk`, `PointLight`,
  `HairSystem`, `Simulation`) ne
  peuvent pas être réaffectés. `material`, `node`, `time`, `transform` et `capture` peuvent servir
  de noms de nœuds (la variable masque alors la fonction). `window`, `document`… restent ceux du
  navigateur : ne pas les utiliser comme noms de variables.
- **Rendu distant** : le script part seul (sans l'état du viewer local) ; il doit charger sa scène,
  et ne peut lire que les fichiers servis par le serveur (`./scenes/…`) — voir
  [REMOTE_RENDER.md](REMOTE_RENDER.md).

## Exemple complet

```js
await scene("./scenes/standard-shader-ball/standard-shader-ball.usda");
render.resolution = 512;
render.backend = "pathtracing";
render.noiseTarget = 0.02;
render.stopOnConvergence = true;
setCamera({ eye: [0, 1.5, 4], target: [0, 0.8, 0], fov: 35 });

n = new Fractal3d("float");
n.octaves = 5;
surface = new StandardSurface();
surface.base_color = n.out > 0 ? [0.9, 0.3, 0.1] : [0.1, 0.2, 0.8];
surface.specular_roughness = Math.abs(n.out) * 0.4 + 0.1;
for (const object of objects()) await assign(object, surface);

const result = await converge(300);
check(result.noise <= 0.02, "bruit sous 2 %");
log(`${result.samples} spp, arrêt : ${result.stopReason}`);
await save("rendu.png");
await save("materiau.mtlx", surface);
```
