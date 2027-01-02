---
name: materialx-scene-script
description: Écrire un script de scène JavaScript pour le moteur MaterialX WebGPU (primitives, matériaux MaterialX texturés, lumières, caméra, animation, surfaces implicites WGSL, simulations GPU, créatures articulées par cinématique inverse, scènes interactives avec boutons, clics et clavier, rendu raster ou path tracing) à partir d'une description en langage naturel. À utiliser pour toute demande de type « crée une scène / un objet / une animation / une créature qui marche » destinée à ce moteur.
---

# Scripts de scène du moteur MaterialX WebGPU

Tu écris **un seul fichier `.js`** exécuté par le moteur dans le navigateur (WebGPU). Tu n'as pas
accès au code source du moteur : n'utilise que ce qui est décrit ici. Si une fonctionnalité n'y
figure pas, ne l'invente pas : propose l'approximation la plus proche avec les briques listées et
signale-la à l'utilisateur.

## 1. Environnement d'exécution

- JavaScript moderne **sans `import`/`require`**, sans DOM (`document`, `window`, `fetch`…).
  `await` est autorisé au niveau supérieur. Boucles, fonctions (y compris fléchées et `async`),
  tableaux, objets, `Math` (dont `Math.imul`, `Math.hypot`), `Uint8Array`, `btoa` sont
  disponibles.
- Le script est exécuté depuis l'éditeur du viewer (bouton **Run**), en ligne de commande
  (`npm run script -- mon-script.js --out dossier`) ou par un serveur de rendu distant.
- Unités : mètres ; **Y vers le haut** ; angles des propriétés `rotate` en **degrés** (X puis Y
  puis Z) ; couleurs linéaires `[r, g, b]` entre 0 et 1.
- Temps de la timeline : **codes temporels USD, 24 par seconde** (code 48 = 2 s). Le nœud `Time`
  et la fonction WGSL `sdf(p, time)` reçoivent des **secondes**.

## 2. Règles du langage (pièges à éviter absolument)

1. **Le nom de la variable devient le nom du nœud ou de l'objet** : `ball = new Sphere()` crée
   `/World/ball`. Donne des noms parlants, uniques, en camelCase ASCII.
2. Une déclaration **initialisée** (`const x = 1`, `let y = 2`, même dans une fonction) perd son
   mot-clé : la variable devient **globale au script**. Restent locales : les déclarations **sans
   valeur** (`let a, b, c;` puis `a = …`), les têtes de boucle (`for (let i = 0; …)`,
   `for (const o of list)`) et les paramètres de fonction. Dans toute fonction utilitaire, déclare
   d'abord ses variables locales en une ligne sans valeur :
   ```js
   const frameAtJs = (track, s) => {
     let c, a, b, f;                       // locales : aucune fuite vers le script
     c = trackAtJs(track, s);
     …
   };
   ```
   Sinon deux fonctions qui utilisent la même variable (`s`, `p`, `pose`…) s'écrasent, surtout
   depuis les rappels `onFrame`/`onClick`.
3. **N'utilise jamais un nom de propriété de `window`** comme variable : `top`, `name`, `status`,
   `parent`, `self`, `frames`, `closed`, `origin`, `location`, `history`, `screen`, `event`,
   `opener`, `external`… (ex. `const top = 2; top * 3` donne `NaN`).
4. Noms réservés, non réaffectables : `scene`, `objects`, `render`, `assign`, `load`, `loadScriptModule`, `save`, `log`,
   `check`, `stats`, `converge`, `video`, `importMesh`, `physics` (utilisable comme nom de variable),
   `diagnostics`, `capabilities`, `timeline`,
   `setTime`, `setTransform`, `setVisibility`, `lights`, `setLight`, `setCamera`, `cameraPose`,
   `addCameraKeyframe`, `setCameraTime`, `onFrame`, `onKey`, `onClick`, `addButton`,
   `addChoice`, `addText`, `expose`, `Math`, toutes les classes de nœuds et de primitives
   (`Sphere`, `Simulation`, `ImplicitSurface`…). `time` et `transform` peuvent servir de noms de
   nœuds, mais la variable masque alors la fonction : n'en fais rien si tu appelles `time()`.
5. Créer un nœud ou un objet exige `new` (`Sphere()` sans `new` est une erreur).
6. **Une entrée inconnue ou un mauvais type arrête le script** à la ligne fautive : n'utilise que
   des noms d'entrées MaterialX standard (voir §4).
7. Le JS du script est environ 100 fois plus lent que du JS normal : pas de boucles de plusieurs
   millions d'itérations ; précalcule, évite les O(n²).
8. `if`, `for`, `while` s'exécutent **à la construction**. Une condition **par pixel** sur une
   sortie de nœud s'écrit uniquement avec `? :` (voir §4.4) ; `if (noise.out > 0.5)` est refusé.

### Bibliothèques de scripts

`lib = await loadScriptModule("./chemin.js")` charge un script fiable qui se termine par
`return { fonction }` : ce n'est pas un module ES. Ses variables sont isolées du script appelant,
ses fonctions peuvent construire des nœuds et chaque appel charge une instance distincte. Un
chargement imbriqué est relatif au fichier de la bibliothèque ; les cycles d'initialisation sont
refusés. Le débogueur ne fait pas de pas à pas à l'intérieur.

Pour les textures ONELVXE installées localement, après configuration de la jonction décrite dans
`scenes/disney-studio/README.md` :

```js
textures = await loadScriptModule("./script-modules/onelvxe-textures.js");
maps = await textures.loadOnelvxeTextures(
  "./.cache/local-textures/ONELVXE/Metal/GreenPaintedMetal", "GreenPaintedMetal", "4k");
// maps : albedo (sRGB), ao, metallic, roughness, normal, height (données).
```

Adapter le répertoire, le préfixe et la résolution au jeu : les six fichiers DIF, AO, MTL, RGH,
NRM et DSP sont requis et vérifiés par HTTP HEAD. Connecter `maps.normal.out` à `Normalmap.in`,
pas directement à la surface ; `maps.height.out` peut alimenter un `Bump` ou un `Displacement`.
Les textures sont sous licence séparée et ne sont pas fournies.

Sans jonction : `importOnelvxeTextures("2k", "slot")` (sélecteur de dossier, à appeler depuis un
`addButton` ; copie dans le stockage du navigateur) et `storedOnelvxeTextures("slot")` (relit la
copie, ou `undefined`). Avec `npm run script -- s.js --arg textures=D:\dossier`, le script lit
l'objet `args` (chaînes, vide dans le viewer) et appelle
`loadOnelvxeFolder(args.textures, "2k")`. Ces fonctions retournent aussi `setName` et `quality`.

## 3. Squelette canonique

```js
// <Titre> : <une ligne de description>
const mobile = capabilities()?.mobile === true;
const FPS = 24;                       // codes temporels par seconde
const DURATION = 6 * FPS;             // 6 s d'animation

render.backend = "raster";            // choisir "pathtracing" ici pour un rendu physique

// 1. Matériaux (nœuds MaterialX)
// 2. Géométrie (primitives) + affectation des matériaux
// 3. Animation (clés, déformeurs, nœud Time, clés caméra)
// 4. Lumières
// 5. Caméra : TOUJOURS projection "perspective" (la caméra par défaut est orthographique)
setCamera({ eye: [4, 2.5, 6], target: [0, 0.8, 0], fov: 40, projection: "perspective" });

// 6. Rendu
render.resolution = mobile ? 256 : 1024;
render.environment = true;
render.tonemap = "acesFilmic";
await render(1);

// 7. Exports (laisser commentés sauf demande explicite)
// await save("rendu.png");
// await video("animation.mp4", { start: 0, end: DURATION, fps: FPS });
```

Le script **remplace** la scène affichée par une scène USD en mémoire (`/World/<nom>`), sauf après
`scene(...)` : ses objets s'ajoutent alors à la scène chargée. Les
modifications sont envoyées au viewer avant chaque commande (`render`, `setCamera`, `render.*`…)
et à la fin du script.

Choisir `render.backend` avant `await scene(...)`, la création des objets et l'affectation
des matériaux : le choisir seulement en fin de script déclenche d'abord des compilations
dans le backend précédemment actif, inutiles pour un script destiné au path tracing.

## 4. Matériaux MaterialX

### 4.1 Créer et connecter des nœuds

| Écriture | Effet |
|---|---|
| `x = new Classe()` | Nœud MaterialX ; classe = catégorie en PascalCase (`standard_surface` → `StandardSurface`, `fractal3d` → `Fractal3d`, `tiledimage` → `Tiledimage`). |
| `new Classe("float")` | Variante par type de sortie. |
| `new Classe("ND_…")` | Variante par nom de NodeDef (ex. `new Combine2("ND_combine2_vector2")`). |
| `x.entree = valeur` | Valeur littérale : nombre, booléen, chaîne, tableau (`[0.8, 0.2, 0.1]`) ; un nombre seul est répété sur toutes les composantes. |
| `x.entree = y.out` | Connexion ; **types identiques obligatoires**. Autres sorties : `outr`, `outg`, `outb`, `outa`, `outx`, `outy`, `outz`, `outw`. |
| `x.colorspace = "srgb_texture"` | Espace couleur d'une texture couleur (photos, albédo). Ne pas le mettre sur les cartes de données (rugosité, normales, hauteur). |

Variante par défaut d'un nœud polymorphe : première sortie trouvée dans l'ordre `color3`,
`float`, `vector3`, `color4`, `vector2`, `vector4`… **Précise toujours le type** quand tu veux
autre chose que `color3` : `new Image("float")`, `new Image("vector3")`, `new Texcoord("vector2")`,
`new Noise3d("float")`, `new Mix("ND_mix_color3_color3")`.

### 4.2 Shaders de surface

`StandardSurface` (Autodesk Standard Surface) — entrées courantes : `base`, `base_color`,
`metalness`, `specular`, `specular_color`, `specular_roughness`, `specular_IOR`, `transmission`,
`transmission_color`, `subsurface`, `subsurface_color`, `sheen`, `sheen_color`, `coat`,
`coat_roughness`, `emission`, `emission_color`, `opacity`, `normal`, `thin_walled`.

`OpenPbrSurface` est aussi disponible (entrées OpenPBR : `base_color`, `base_metalness`,
`specular_roughness`, `coat_weight`…).

Préréglages prêts à l'emploi (classes instanciables) : `Water`, `Lava`, `Ice`, `Mud`, `WetSand`
(surfaces) ; `Fire`, `Smoke`, `Clouds` (volumes, à affecter à une primitive `Volume`) ;
`WaterCaustics` (motif émissif décoratif, raster). Entrées principales : `Water` → `speed`,
`scale`, `waveHeight`, `color`, `foamColor`, `depth`, `roughness`, `ior` ; `Lava` → `speed`,
`scale`, `crustColor`, `temperature`, `emission` ; `Ice` → `color`, `roughness`, `depth` ;
`Mud`/`WetSand` → `color`, `wetColor`, `wetness`, `scale`, `roughness`. Ils s'animent seuls avec le
temps.

### 4.3 Textures

Nœuds utiles (stdlib MaterialX 1.39) :

| Nœud | Entrées | Rôle |
|---|---|---|
| `Image("color3" \| "float" \| "vector3")` | `file`, `texcoord`, `uaddressmode`/`vaddressmode` (`"periodic"`, `"clamp"`, `"mirror"`), `default` | Lecture d'une image (PNG, JPG, SVG). |
| `Tiledimage("color3" \| "float")` | `file`, `uvtiling` (`[u, v]`), `uvoffset` | Image répétée. |
| `Texcoord("vector2")` | — | Coordonnées UV de l'objet. |
| `Place2d()` | `texcoord`, `offset`, `scale`, `rotate` (degrés), `pivot` | Transforme des UV. |
| `Normalmap()` | `in` (sortie `vector3` d'une image), `scale` | Carte de normales tangente → `normal`. |
| `Noise3d`, `Fractal3d` (`octaves`, `amplitude`), `Cellnoise3d`, `Worleynoise3d`, `Noise2d` | `position` / `texcoord` | Bruits procéduraux. |
| `Position()` | `space` (`"object"`, `"world"`) | Position du point (texturage 3D sans UV). |
| `Mix` | `fg`, `bg`, `mix` | Mélange. |
| `Time()` | — | Temps en secondes (anime un matériau). |
| `Combine2("ND_combine2_vector2")`, `Combine3("ND_combine3_vector3")`, `Separate3`, `Convert` | `in1`, `in2`… / `in` | Assemblage et conversion de types. |

Chemins de fichiers : relatifs à la page du viewer (ex. `"./textures/bois.jpg"`) ou URL `https://`
accessible en CORS. **Utilise uniquement les fichiers que l'utilisateur te donne** ; sinon fais un
matériau procédural (bruits, `? :`, `Mix`). Ressources fournies avec le moteur :
`./examples/environments/st-peters-basilica-blur.hdr`, `./examples/environments/uffizi-gallery.hdr`,
`./examples/music/paper001-color.jpg` (+ `-roughness.jpg`, `-normal.jpg`, `-displacement.jpg`),
`./scenes/mtlx-library/nodes/image/textures/grid.png`.

Les primitives ont des coordonnées UV (`Plane` : l'image couvre toute la surface ; utiliser
`Place2d.scale` ou `Tiledimage.uvtiling` pour la répéter). Pour un motif sans couture sur une forme
quelconque, préférer un bruit 3D sur `Position("object")`.

### 4.4 Expressions et conditions par pixel

Sur des sorties de nœuds, les opérateurs **créent des nœuds** ; sur des nombres JS, ils calculent
normalement.

| Script | Nœud |
|---|---|
| `a + b`, `a - b`, `a * b`, `a / b`, `a % b`, `a ** b`, `-a` | `add`, `subtract`, `multiply`, `divide`, `modulo`, `power` |
| `Math.sin/cos/tan/asin/acos/atan2/abs/floor/ceil/round/sqrt/exp/log/sign/pow/min/max` | nœuds correspondants |
| `a > b ? x : y`, `<`, `>=`, `<=`, `==`, `!=` | `ifgreater`, `ifgreatereq`, `ifequal` |
| `c1 && c2`, `c1 \|\| c2`, `!c` sur des comparaisons | `and`, `or`, `not` |

`[1, 0.5, 0] * n.out` multiplie une couleur par un flottant. Pour fabriquer un `vector2` animé,
passe par `Combine2("ND_combine2_vector2")` plutôt qu'un tableau à 2 éléments.

### 4.5 Exemples de matériaux

Matériau texturé dont les UV défilent :

```js
uv = new Texcoord("vector2");
clock = new Time();
scroll = new Combine2("ND_combine2_vector2");
scroll.in1 = clock.out * 0.1;          // 0,1 UV par seconde
scroll.in2 = 0;
placed = new Place2d();
placed.texcoord = uv.out;
placed.offset = scroll.out;
placed.scale = [0.5, 0.5];

albedo = new Image("color3");
albedo.file = "./examples/music/paper001-color.jpg";
albedo.colorspace = "srgb_texture";
albedo.texcoord = placed.out;
roughnessMap = new Image("float");
roughnessMap.file = "./examples/music/paper001-roughness.jpg";
roughnessMap.texcoord = placed.out;
normalImage = new Image("vector3");
normalImage.file = "./examples/music/paper001-normal.jpg";
normalImage.texcoord = placed.out;
bump = new Normalmap();
bump.in = normalImage.out;

paper = new StandardSurface();
paper.base_color = albedo.out;
paper.specular_roughness = roughnessMap.out;
paper.normal = bump.out;
```

Matériau procédural (veines par bruit) :

```js
n = new Fractal3d("float");
n.octaves = 5;
marble = new StandardSurface();
marble.base_color = n.out > 0.05 ? [0.92, 0.88, 0.82] : [0.18, 0.12, 0.1];
marble.specular_roughness = Math.abs(n.out) * 0.4 + 0.1;
```

## 5. Géométrie

### 5.1 Primitives

Style objet : `x = new Sphere(); x.radius = 0.5; x.material = surface;` ou tout dans le
constructeur `new Sphere({ radius: 0.5, translate: [0, 0.5, 0], material: surface })`.

Propriétés communes : `translate` (`[x, y, z]`), `rotate` (degrés X, Y, Z), `scale` (nombre ou
`[x, y, z]`), `visible`, `material`, `deformers`. `x.remove()` supprime l'objet. Sans `material`,
l'objet reçoit un `standard_surface` gris par défaut.

| Classe | Propriétés (défauts) |
|---|---|
| `Sphere` | `radius` (0.5), `resolution` (48) |
| `Cube` | `size` (1), `resolution` (1 ; monter à 16–32 si déformé) |
| `Cylinder`, `Cone` | `radius` (0.5), `height` (1), `axis` (`"Y"`), `resolution` (48) |
| `Capsule` | `radius` (0.25), `height` (0.5, partie cylindrique), `axis` |
| `Torus` | `radius` (0.5), `minorRadius` (0.15), `axis` |
| `Plane` | `width` (1), `length` (1), `axis` (normale, `"Y"` = sol), `resolution` (1) |
| `Disk` | `radius` (0.5), `axis` |
| `Tube` | `points` (`[[x,y,z], …]`, requis), `radius` (0.01), `resolution` (8) — tube le long d'une polyligne |
| `Extrusion` | `shapes` (contours plans `[[u0,v0,u1,v1,…], …]` entre 0 et 1), `width`, `length`, `depth` — extrudés selon +Y |
| `Sdf` | `field` (fonction JS `point => distance`), `bounds` `{min, max}`, `resolution` (12–96) — maillé une fois |
| `ImplicitSurface` | `sdf` (code WGSL), `bounds`, voir §5.3 — évalué sur GPU à chaque image, animable |
| `Volume` | volume pour `Fire`, `Smoke`, `Clouds` |

Les primitives sont **centrées sur l'origine** : pour poser un objet de hauteur `h` sur le sol
(y = 0), translate-le de `h / 2` en Y.

### 5.2 Booléens, déformeurs, particules, maillages

- Booléens CSG sur primitives fermées : `new Union({ base, tool })`, `new Difference({ base, tool,
  material })`, `new Intersection(...)`. Les opérandes deviennent invisibles.
- Déformeurs partageables (agissent le long de `axis` entre `min` et `max`, défaut −1 à 1,
  `falloff` optionnel) : `Bend`, `Twist` (`angle` en degrés), `Taper`, `Shear` (`factor`), `Wave`
  (`amplitude`, `frequency`, `phase`), `Wind` (`amplitude`, `frequency`, `phase`, `seed`),
  `Spherize` (`radius`, `strength`), `Lattice`, `Drape` (tissu soulevé en un point : `center`, `height`,
  `radius`, `curve`, `spread`, `foldCount`, `foldDepth`, `foldPhase`). Application : `obj.deformers = [twist, wave];`
  (donner une `resolution` élevée à l'objet).
- Particules : `drops = new ParticleSystem({ prototype: dropSphere, preset: "waterfall" })` ;
  préréglages `"waterfall"`, `"mist"`, `"sparks"`, `"rain"`, `"snow"` ; propriétés `count`
  (≤ 512), `rate`, `lifetime` (s), `origin`, `positionSpread`, `velocity`, `velocitySpread`,
  `gravity`, `wind`, `turbulence`, `ground`, `size`, `trail`, `seed`. Le prototype n'est pas
  affiché lui-même.
- Maillage externe : `await importMesh("./modele.obj", "/World/Mesh")` (OBJ ou USDA), puis
  `material`, `translate`, `rotate`, `scale`, `deformers` comme une primitive. Troisième argument
  `{ maxEdgeLength, within: { min, max } }` : raffine le maillage (arêtes ≤ `maxEdgeLength`, près
  de la boîte) avant un déformeur `Field` plus fin que le maillage d'origine (gravure, relief).
- Matériau d'un document : `x.material = "./doc.mtlx#nomDuMateriau"` (premier matériau sans `#`) ;
  seule façon d'utiliser un matériau que le script ne sait pas construire (Lama…).
- Objets ajoutés à une scène chargée : après `await scene("./scene.usda")` (USD, glTF/GLB), les
  objets créés (primitives, lumières, `ImplicitSurface`, `importMesh`…) s'**ajoutent** sous son
  `/World`, en coordonnées monde de la scène ; caméra, lumières et matériaux de la scène sont
  gardés. Un nom déjà pris par la scène est suffixé (`ball_2`) ; pas de second `DomeLight` si
  elle en a un. Pour graver ou décorer un maillage (creux, reliefs), ancrer une `ImplicitSurface`
  à ce maillage avec `base` (§ 5.3) plutôt que de le reconstruire.

### 5.3 `ImplicitSurface` : formes complexes ou organiques en WGSL

Pour un personnage, une statue, une créature ou toute forme impossible à assembler en primitives,
écris un champ de distance signée (SDF, à la manière de Shadertoy / Inigo Quilez) :

```js
blob = new ImplicitSurface({
  bounds: { min: [-1, -0.6, -0.6], max: [1, 0.6, 0.6] },   // boîte englobante obligatoire
  maxSteps: 256, precision: 0.0005, stepScale: 1,           // stepScale < 1 si le champ n'est pas exact
  sdf: /* wgsl */ `
    fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
    fn sdf(p: vec3f, time: f32) -> f32 {
      let x = 0.35 * sin(3.0 * time);                      // time en secondes : la forme s'anime
      return smin(length(p - vec3f(x, 0.0, 0.0)) - 0.3, length(p + vec3f(x, 0.0, 0.0)) - 0.3, 0.25);
    }
    // Optionnel : 4 valeurs par point, lues par le matériau (couleur + rugosité ici)
    fn attributes(p: vec3f, time: f32) -> vec4f { return vec4f(0.5 + 0.5 * p.x, 0.3, 0.8, 0.4); }`,
});
attr = new Geompropvalue("vector4");
attr.geomprop = "sdf";
tint = new Convert("ND_convert_vector4_color3");
tint.in = attr.out;
channels = new Separate4("ND_separate4_vector4");
channels.in = attr.out;
blobSurface = new StandardSurface();
blobSurface.base_color = tint.out;
blobSurface.specular_roughness = channels.outw;
blob.material = blobSurface;
```

Règles WGSL : déclarer `fn sdf(p: vec3f, time: f32) -> f32` (distance en espace objet, négative à
l'intérieur) ; `attributes` optionnel. Fonctions, `const` et `struct` libres ; **interdits** :
`@group`, `@binding`, points d'entrée, directives. Pour la vitesse de compilation, évite les grands
tableaux `const` indexés dynamiquement et les appels dupliqués de grosses fonctions. Pour sauter
les parties lointaines, utilise une borne **avec une marge** : la valeur renvoyée ne doit jamais
approcher 0, sinon les rayons s'arrêtent sur la sphère englobante (coque fantôme visible) :

```wgsl
let bound = length(p - centre) - rayon;           // sphère qui contient tout l'objet
if (bound > 0.1) { return bound; }                // loin : on renvoie la borne (toujours > 0,1)
// près : vraie distance de l'objet ; ne jamais renvoyer la borne quand elle est < marge
```

Creux et reliefs sur un maillage existant (gravure, frise, lierre, rivets…) : `base: objet`
(maillage du script ou chemin d'un objet de la scène). Les triangles de ce maillage entièrement
dans `bounds` sont remplacés par le champ, qui lit leur distance signée avec
`surfaceDistance(p)` (`.x` distance, `.yz` uv du maillage, `.w` = 1 loin de lui). Relief limité à
~1/60 de l'étendue de la zone ; `precision` et `normalEpsilon` petits (≈ 1/20 du relief),
`stepScale` 0,4 à 0,5 ; même matériau pour le maillage et le champ (`attributes()` le module, zéro
sur le maillage) :

```wgsl
fn sdf(p: vec3f, time: f32) -> f32 {
  let base = surfaceDistance(p).x;
  if (base > 3.0 * DEPTH) { return base - DEPTH; }  // loin : le motif n'est pas évalué
  return base + DEPTH * motif(p);                    // + : creux, - : relief (motif entre 0 et 1)
}
```

Primitives SDF de base (WGSL, à copier selon les besoins) :

```wgsl
fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
fn ellipsoid(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
// segment effilé de a (rayon ra) à b (rayon rb) : (distance, position 0..1 le long du segment)
fn stick(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> vec2f {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return vec2f(length(pa - ba * h) - mix(ra, rb, h), h);
}
fn box3(p: vec3f, halfSize: vec3f) -> f32 { let q = abs(p) - halfSize; return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0); }
fn cylinderY(p: vec3f, radius: f32, halfHeight: f32) -> f32 {      // axe Y, extrémités plates
  let d = vec2f(length(p.xz) - radius, abs(p.y) - halfHeight);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
fn torusY(p: vec3f, major: f32, minor: f32) -> f32 { return length(vec2f(length(p.xz) - major, p.y)) - minor; }
```

Repère local : exprimer `p` dans le repère de l'objet (`vec3f(dot(w, right), dot(w, up), dot(w, fwd))`
avec `w = p - centre`) avant d'appeler ces fonctions ; une union est `min`, une intersection `max`,
une soustraction `max(a, -b)`.

La transformation `translate/rotate/scale` de l'objet s'applique au champ. Limites : pas d'ombre
portée en raster (le path tracer les calcule, et `shade` peut les calculer, voir plus bas), pas de
booléens ni de déformeurs ; un rayon **réfracté** ne retrouve pas la face de sortie d'une
`ImplicitSurface` : le verre et les liquides transparents se font avec des primitives (`Sphere`…).

Options de `new ImplicitSurface({ … })` :

| Option | Rôle |
|---|---|
| `sdf` (requis), `bounds` (requis) | Code WGSL et boîte de marche en espace objet. |
| `maxSteps` (256), `precision` (0,0005), `stepScale` (1), `normalEpsilon` (0,0005) | Pas maximum par rayon, tolérance de contact relative à la distance, réduction des pas (0,6–0,9 pour un champ non exact : `smin`, déformations, ellipsoïdes), écart des sondes de la normale. |
| `follow: true` | La boîte suit la caméra en X/Z, le champ reste fixe dans le monde : un sol ou un relief défini partout paraît **infini** sans agrandir la boîte (ex. `bounds: { min: [-30, -0.05, -30], max: [30, 6, 30] }`). Les rayons un peu sous l'horizon sortent alors par les côtés de la boîte **avant** de toucher le sol et arrivent dans `sky()` avec `rd.y < 0` : `sky` doit rester continu de part et d'autre de l'horizon (jamais de `select(…, rd.y >= 0.0)`), et la brume de `shade` doit être totale avant le bord (distance de brume ≈ 2/3 de la demi-largeur de la boîte). |
| `simulation: sim` | Lit les buffers d'une `Simulation` (§11) : `gridLoad`, `gridInput`… disponibles dans `sdf`, `attributes`, `shade`, `sky`. |
| `sound: s` | Lit l'analyse d'un `SoundShader` : `audioLevel(time)` et `audioSpectrum(time, x)` dans [0, 1] (x = position logarithmique de 30 Hz à 16 kHz), mêmes valeurs en lecture et en export ; aussi propriété de `Simulation`. En JavaScript : `a = await soundAnalysis(s)`, puis `a.level(t)`, `a.spectrum(t, x)` pour des clés. |
| `material`, `translate`, `rotate`, `scale`, `visible` | Comme une primitive. |

Fonctions WGSL optionnelles supplémentaires (raster seulement ; le path tracer les ignore et éclaire
physiquement avec le matériau) :

- `fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f` : radiance du
  point touché, qui **remplace l'éclairage MaterialX** (ombrage à la Shadertoy : soleil, ombres
  douces et occlusion calculées en rappelant ses propres fonctions de champ, brume). `p`, `n`, `rd`
  en espace objet, `t` distance à l'œil, `uv` position à l'écran (0–1, origine en bas à gauche).
- `fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f` (avec `shade`) : couleur des rayons qui sortent
  de la boîte sans contact. Caméra dans la boîte (`follow`) : tout l'écran passe par `shade`/`sky`.
- Fonctions fournies : `cameraEye() -> vec3f` (position de la caméra en espace objet),
  `envSample(d: vec3f, lod: f32) -> vec3f` (carte de la `DomeLight`). Noms réservés : ceux-ci, ceux
  du §11 et tout nom commençant par `mx_`.

**Plusieurs matières dans un champ** : une fonction `map(p) -> vec3f` renvoie `(distance,
identifiant, donnée)` ; `sdf` en prend `.x`, `attributes` rappelle `map` et choisit couleur et
rugosité selon l'identifiant (`.z` peut porter une position le long d'un segment, un indice
d'objet…). Convention utile pour mélanger métal et diélectrique : `w ≤ 1` rugosité d'un
diélectrique, `w > 1` métal de rugosité `w − 1`, décodé par le matériau :

```js
attr = new Geompropvalue("vector4");
attr.geomprop = "sdf";
tint = new Convert("ND_convert_vector4_color3");
tint.in = attr.out;
channels = new Separate4("ND_separate4_vector4");
channels.in = attr.out;
metal = new Ifgreater("float");                       // 1 si w > 1
metal.value1 = channels.outw;
metal.value2 = 1;
metal.in1 = 1;
metal.in2 = 0;
fieldSurface = new StandardSurface();
fieldSurface.base_color = tint.out;
fieldSurface.metalness = metal.out;
fieldSurface.specular_roughness = channels.outw - metal.out;
```

Pièges WGSL fréquents :

- Pas de conversion implicite entre entiers et flottants : `f32(i)`, `i32(floor(x))`, `u32(…)` ;
  littéraux flottants avec un point (`1.0`). En injectant une valeur JS dans le code (gabarit
  `` `…${v}…` ``), formate les flottants avec `v.toFixed(5)` (un `1` deviendrait un entier).
- **`let` est constant** : toute variable WGSL réaffectée (`x = …`, `x += …`, `x.y = …`) doit être
  déclarée `var`. `select(siFaux, siVrai, condition)` (ordre inversé par rapport à `? :`, qui
  n'existe pas en WGSL) ; pas de récursion ; boucles `for (var i = 0; i < N; i++)` avec `N`
  constant de préférence.
- Syntaxe stricte : **accolades obligatoires** après `if`, `else`, `for`, `while`
  (`if (r < 1.0) { h = 2.0; }`, jamais `if (r < 1.0) h = 2.0;`) ; parenthèses obligatoires pour
  mélanger opérateurs binaires et arithmétiques (`(a * 7u) ^ (b * 13u)`, `(x >> 2u) & 3u`) ou
  `&&` et `||` ; pas d'opérateur `++`/`--` dans une expression (seulement `i++;` en instruction) ;
  pas de `x ** y` (utiliser `pow`) ; `%` sur les flottants autorisé, mais préférer `fract`.
- WGSL n'est pas GLSL : `atan2(y, x)` (jamais `atan(y, x)`), `x - y * floor(x / y)` au lieu de
  `mod`, `f32(i)` au lieu de `float(i)`, `vec3f(…)` (ou `vec3<f32>`) au lieu de `vec3(…)` seul
  quand le type n'est pas déductible, `inverseSqrt`, pas de `lessThan`/`texture`/`gl_*`, pas de
  surcharge de fonctions (deux fonctions ne peuvent pas porter le même nom), pas de paramètre
  `inout` (renvoyer une `struct`).
- **Mots réservés WGSL** (erreur de compilation s'ils servent de nom de variable, de fonction ou
  de champ) : `active`, `alias`, `as`, `attribute`, `auto`, `case`, `cast`, `class`, `common`,
  `compile`, `concept`, `continuing`, `default`, `demote`, `discard`, `do`, `enable`, `enum`,
  `export`, `extends`, `extern`, `external`, `filter`, `final`, `finally`, `friend`, `from`, `get`,
  `goto`, `impl`, `import`, `inline`, `interface`, `layout`, `loop`, `macro`, `match`, `meta`,
  `mod`, `module`, `move`, `mut`, `namespace`, `new`, `nil`, `null`, `of`, `operator`,
  `override`, `package`, `partition`, `pass`, `patch`, `precise`, `precision`, `priv`, `public`,
  `readonly`, `ref`, `register`, `require`, `requires`, `resource`, `self`, `set`, `shared`,
  `smooth`, `static`, `std`, `super`, `switch`, `target`, `template`, `this`, `throw`, `trait`,
  `try`, `type`, `typedef`, `union`, `unless`, `use`, `using`, `varying`, `virtual`, `where`,
  `with`, `yield`. Règle simple : nomme les variables WGSL en camelCase de deux mots
  (`smoothU`, `lookTarget`, `stepPass`), jamais d'un seul mot anglais courant, et ne masque pas
  une fonction intégrée (`length`, `distance`, `mix`, `step`, `smoothstep`, `select`, `min`,
  `max`, `clamp`, `dot`, `cross`, `normalize`, `fract`, `floor`, `sign`, `exp`, `pow`).
- Tableaux constants injectés depuis JS : `` const A = array<f32, 4>(${values.map(v => v.toFixed(5)).join(", ")}); ``
  (petits tableaux seulement).

## 6. Lumières, environnement, caméra

```js
new DomeLight({ texture: "./examples/environments/st-peters-basilica-blur.hdr", intensity: 1 }); // sans texture : ciel uniforme
new DistantLight({ rotate: [-45, 30, 0], color: [1, 0.95, 0.85], intensity: 2.5 });              // soleil, éclaire selon −Z local
lamp = new PointLight({ translate: [0, 2, 1], color: [1, 0.8, 0.6], intensity: 20, radius: 0.1 });
spot = new SpotLight({ translate: [0, 3, 0], rotate: [-90, 0, 0], intensity: 50, innerAngle: 15, outerAngle: 25 });
// Aussi : SphereLight, RectLight (width, height), DiskLight, CylinderLight
setCamera({ eye: [4, 2.5, 6], target: [0, 0.8, 0], fov: 40, projection: "perspective" });
```

`render.environment = true` affiche le fond et l'éclairage du `DomeLight`. Une surface émissive
(`emission`, `emission_color`) éclaire la scène en path tracing.

Les lumières sont des objets comme les primitives : nomme-les (`sun = new DistantLight(…)`) et
modifie leurs propriétés à tout moment, y compris dans les rappels du §12 (`sun.intensity = 0.2;
sun.color = [0.5, 0.6, 1]; lamp.translate = [0, 1, 0]; dome.texture = autreCiel;`) ;
`x.visible = false` l'éteint, `x.remove()` la supprime. Propriétés : `color`, `intensity`,
`exposure`, `translate`, `rotate`, `visible`, plus `radius` (`PointLight`, `SphereLight`),
`width`/`height` (`RectLight`), `innerAngle`/`outerAngle` (`SpotLight`), `texture` (`DomeLight`).

**Ciel procédural cohérent entre raster et path tracing.** Définis le ciel et le soleil une seule
fois en constantes JS, injecte-les dans le WGSL de `shade`/`sky` (raster), et donne au path tracer
la même lumière : une `DomeLight` dont la texture est une carte latlong HDR (RGBE) calculée en JS
et passée en URL `data:`, plus une `DistantLight` orientée vers le soleil.

```js
const SUN = [0.5, 0.62, 0.6].map((v, _, a) => v / Math.hypot(...a));   // direction vers le soleil
const SUN_COLOR = [1, 0.93, 0.82];
const SUN_INTENSITY = 2.2;
const skyRadiance = (dx, dy, dz) => { /* même formule que fn skyColor(rd) du WGSL */ };
const skyTexture = (width, height) => {
  let header, bytes, offset, theta, phi, rgb, peak, exponent, mantissa, green, binary;
  header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  bytes = new Uint8Array(header.length + width * height * 4);
  for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
  offset = header.length;
  for (let row = 0; row < height; row++) {
    theta = Math.PI * (row + 0.5) / height;
    for (let column = 0; column < width; column++) {
      phi = 2 * Math.PI * (column + 0.5) / width;
      rgb = skyRadiance(-Math.sin(theta) * Math.cos(phi), Math.cos(theta), -Math.sin(theta) * Math.sin(phi));
      peak = Math.max(...rgb, 1e-6);
      exponent = Math.ceil(Math.log2(peak) + 1e-9);
      mantissa = 256 / 2 ** exponent;
      green = Math.min(255, Math.floor(rgb[1] * mantissa));
      // une ligne ne doit pas commencer comme un marqueur RLE (2, 2)
      bytes.set([Math.min(255, Math.floor(rgb[0] * mantissa)), column === 0 && green === 2 ? 3 : green,
        Math.min(255, Math.floor(rgb[2] * mantissa)), exponent + 128], offset);
      offset += 4;
    }
  }
  binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/vnd.radiance;base64,${btoa(binary)}`;
};
new DomeLight({ texture: skyTexture(256, 128), intensity: 1 });
new DistantLight({                                                     // éclaire vers −SUN
  rotate: [-Math.asin(SUN[1]) * 180 / Math.PI, Math.atan2(SUN[0], SUN[2]) * 180 / Math.PI, 0],
  color: SUN_COLOR,
  intensity: SUN_INTENSITY,
});
```

Dans `shade`, la radiance du soleil vaut `SUN_COLOR × SUN_INTENSITY / π` pour correspondre à la
`DistantLight`.

## 7. Animation — choisir le bon mécanisme

Tout ce qui suit est lu par la **barre de temps** du viewer et par l'export `video()`, sauf mention.

| Besoin | Mécanisme |
|---|---|
| Déplacer une `Sphere`, `PointLight`, `SphereLight` | `obj.translateKeyframes = [{ time: 0, translate: [0,0,0] }, { time: 48, translate: [1,0,0] }]` (linéaire ; ajouter des clés intermédiaires pour une courbe) |
| Mettre à l'échelle `Sphere`, `Cylinder`, `Extrusion`, `Tube` | `obj.scaleKeyframes = [{ time: 0, scale: 0.1 }, { time: 24, scale: [3, 1, 3] }]` |
| Apparition/disparition `Sphere`, `Cylinder`, `Extrusion`, `Tube`, `Volume` | `obj.visibilityKeyframes = [{ time: 0, visible: false }, { time: 24, visible: true }]` (par paliers) |
| Plier, tordre, onduler, faire flotter n'importe quelle primitive ou maillage | déformeur + `deformer.keyframes = [{ time: 0, angle: 0 }, { time: 48, angle: 90 }]` (mêmes propriétés dans chaque clé, 2 à 256 clés) |
| Matériau animé (défilement, pulsation, couleur) | nœud `Time()` dans le graphe (§4.5) |
| Forme qui se transforme, mouvement libre, rotation d'un objet complexe, personnage | `ImplicitSurface` : utiliser `time` dans `sdf()` et `attributes()` |
| Mouvement procédural calculé (marche, IK, trajectoire, physique, fluide, automate cellulaire), état partagé par plusieurs objets | `Simulation` GPU (§11) lue par une `ImplicitSurface` (`simulation: sim`) |
| Eau, lave, feu, fumée, nuages | préréglages `Water`, `Lava`, `Fire`, `Smoke`, `Clouds` (animés seuls) |
| Tissu qui tombe ou claque au vent, gelée, ballon, collisions | `physics()` (ci-dessous) |
| Pluie, neige, étincelles, cascade | `ParticleSystem` |
| Mouvement de caméra | boucle de `setCamera(...)` + `await addCameraKeyframe(time)` |
| Interaction temps réel (clavier, souris, boutons) — **viewer interactif seulement, absent de `video()`** | §12 : `onFrame`, `onKey`, `onClick`, `addButton`, `addChoice`, `addText` |

Les clés exigent des temps strictement croissants (2 à 10 000 clés). Génère-les par boucle :

```js
const END = 4 * 24;
bounceKeys = [];
for (let i = 0; i <= 32; i++) {
  const u = i / 32;
  bounceKeys.push({ time: u * END, translate: [0, 0.3 + 1.2 * Math.abs(Math.sin(u * Math.PI * 3)), 0] });
}
ball.translateKeyframes = bounceKeys;

for (let i = 0; i <= 8; i++) {                       // orbite de caméra
  const angle = (i / 8) * Math.PI * 2;
  setCamera({ eye: [6 * Math.sin(angle), 2.5, 6 * Math.cos(angle)], target: [0, 0.6, 0], fov: 40, projection: "perspective" });
  await addCameraKeyframe((i / 8) * END);
}
```

`translate`/`rotate`/`scale` des `Cube`, `Cone`, `Torus`, `Plane`… **n'ont pas de clés** : pour les
animer dans la timeline, utilise un déformeur (`Twist`, `Bend`…), une `ImplicitSurface`, ou rends
image par image :

```js
for (let f = 0; f < END; f++) {
  box.rotate = [0, f * 360 / END, 0];                 // appliqué sans reconstruction de la scène
  await setTime(f);
  await render(1);
  // await save(`frames/f${String(f).padStart(4, "0")}.png`);
}
```

Commandes de temps : `await setTime(t)` évalue la scène à l'instant `t` ; `await setCameraTime(t)`
applique les clés caméra ; `time()` lit l'instant courant ; `timeline()` donne `{ start, end, fps }`.

**Fixer la durée de la barre de temps** (scène procédurale sans clés, ou durée calculée) : une
petite sphère invisible portant deux clés de visibilité définit l'intervalle ; la barre de temps
devient l'horloge (Play, Stop, curseur, boucle) :

```js
clockKeeper = new Sphere({ radius: 0.01, translate: [0, -1, 0], visible: false,
  visibilityKeyframes: [{ time: 0, visible: false }, { time: Math.ceil(durationSeconds * 24), visible: false }] });
```

**Caméra qui suit un objet en vidéo** : une clé par image calculée en JS, puis l'export :
`for (let f = 0; f <= END; f++) { setCamera(chaseCamera(f / 24)); await addCameraKeyframe(f); }`.

### Tissus et corps mous : `physics()`

Simulation Rapier (CPU) calculée une fois, puis lue par la barre de temps et `video()` :

```js
ball = new Sphere({ radius: 0.5, translate: [0, 0.5, 0] });
jelly = new Cube({ size: 0.8, translate: [1.6, 1.5, 0] });
animated = await physics({ duration: 3, colliders: [ball], bodies: [
  { type: "cloth", size: 2, position: [0, 1.6, 0] },                 // nappe qui tombe
  { type: "soft", object: jelly, stiffness: 0.3 },                   // gelée (0 molle, 1 ferme)
] });
animated[0].material = "./tissu.mtlx";
```

- Retourne **un objet par corps**, dans l'ordre de `bodies` ; l'objet d'origine d'un corps mou est
  remplacé (il garde son matériau).
- `cloth` : `size` (côté ou `[largeur, profondeur]`), `segments` (24, ≤ 64), `position` (centre),
  `rotation` (autour de Y), `vertical` (rideau, drapeau), `pin` (`"none"`, `"corners"`,
  `"topCorners"`, `"edge"` = haut, `"side"` = côté), `mass`, `stiffness`, `selfContact`, `textureSize`.
- `soft` (plein) ou `balloon` (creux, `pressure`) : `object` (primitive ou maillage importé fermé),
  `stiffness`, `mass`, `resolution` (6, cellules d'un corps `soft`).
- `colliders` : objets immobiles, ou sphères avec `translateKeyframes`. `floor` (0, `null` : aucun),
  `gravity`, `wind` (vitesse de l'air, tissus seulement ; 5 à 8 fait flotter un drapeau).
- `duration` ≤ 20 s, 3 s par défaut ; le calcul prend plusieurs secondes : garder peu de corps.
- Feu, fumée et liquides ne sont pas gérés par `physics()`. Pour une fumée ou des flammes qui
  contournent des obstacles : `lib = await loadScriptModule("./script-modules/smoke-sim.js");
  smoke = lib.smokeSim({ source: { position, radius }, obstacles: [{ center, radius }], wind, fire: 4 });`
  puis `smoke.set({ wind })` en direct (sol à y = 0, 4 obstacles au plus, raster ; la bibliothèque
  dessine elle-même sol et obstacles, sans les autres objets de la scène).

## 8. Rendu et export

| Réglage `render.*` | Valeurs |
|---|---|
| `backend` | `"raster"` (temps réel), `"pathtracing"` (physique, ombres et réflexions exactes) |
| `resolution` | `128`, `256`, `512`, `1024`, `"1280x720"`, `"1920x1080"`, `"1024x768"` |
| `depth` | rebonds du path tracer (0–64, typiquement 4–8) |
| `denoise` | débruitage du path tracer |
| `environment` | fond et éclairage par le `DomeLight` |
| `tonemap` | `"none"`, `"reinhard"`, `"acesFilmic"` |
| `exposure` | EV |

- `await render(1)` en raster ; `await render(128)` en path tracing (128 échantillons/pixel).
- Verre, liquides, chrome qui se reflètent : `render.depth` 8–12 (entrée, sortie, reflets) ; sinon 4.
- Les réglages `render.*` peuvent changer à tout moment (ex. une vue « rendu final » qui passe en
  path tracing débruité, puis revient au raster) ; regroupe-les dans une fonction `applyView()`.
- `await save("image.png")`, `await save("scene.usda")`, `await save("materiau.mtlx", surface)`.
- `await video("anim.mp4", { start: 0, end: END, fps: 24 })` ; en path tracing :
  `samples`, `denoise: true`, flou de mouvement `shutter: [-0.5, 0.5]`, `steps`.
- `log(...)` écrit dans la console ; `check(condition, "message")` arrête le script si faux.
- `expose(surface, "base_color", "Couleur")` crée un réglage modifiable dans l'onglet Paramètres.

## 9. Méthode de travail à partir d'une description

Tu dois produire **en une seule réponse** un script complet qui s'exécute du premier coup : ne
demande pas de précisions, choisis des valeurs plausibles et signale-les. Plus la demande est
détaillée, plus tu en respectes chaque élément (formes, couleurs, mouvements, vues, boutons,
touches, constantes citées).

**Longueur de la réponse** : les assistants conversationnels (Microsoft 365 Copilot…) coupent les
réponses au-delà d'environ 40 000 caractères ; un script coupé ne s'exécute pas. Vise **au plus
30 000 caractères** pour toute la réponse, script compris, même pour une scène très riche :

- style compact : un appel, un objet littéral ou une expression sur **une seule ligne** tant
  qu'elle tient en 120 colonnes (`new Sphere({ radius: 0.2, translate: [0, 1, 0], material: m })`,
  jamais un argument par ligne) ; plusieurs `let`/affectations courtes sur une ligne en WGSL ;
- pas de bannières de commentaires (`// ====`), pas de lignes vides doubles ; commentaires d'une
  ligne, seulement là où ils aident ; l'en-tête du fichier en 10 lignes au plus ;
- pas de code dupliqué : fonctions WGSL partagées, boucles plutôt que copies, le miroir JS
  (§13) limité à ce dont les primitives et la caméra ont besoin ;
- si tout ne tient pas, simplifie les détails décoratifs (motifs, petites pièces), **jamais** la
  fin du script : lumières, rendu initial et interface doivent toujours être écrits ;
- pas de texte avant le bloc de code ; le résumé après le bloc en 5 lignes au plus ;
- si la réponse est malgré tout coupée et que l'utilisateur demande la suite (« continue »),
  reprends **exactement** après la dernière ligne complète du bloc précédent, dans un nouveau
  bloc de code, sans rien répéter ni réécrire : l'utilisateur colle les blocs bout à bout.

1. **Analyse** la description : objets, matières (couleur, rugosité, métal, transparence,
   textures fournies), décor, lumière (heure, ambiance), mouvements et durée, cadrage,
   interactions (boutons, clics, touches), modes d'affichage, moteur de rendu.
2. **Décompose** chaque objet : primitives assemblées (objets simples, architecturaux),
   `ImplicitSurface` (formes organiques, détaillées, nombreuses ou qui se métamorphosent ; une
   seule surface peut contenir tout un décor), `Sphere`… pour le verre réfractant.
3. **Choisis le mécanisme d'animation** dans la table du §7 ; vérifie que la classe animée accepte
   bien les clés utilisées. Mouvement calculé (marche, IK, trajectoire, physique) : `Simulation`
   (§11) et patrons du §13.
4. **Écris le script** dans l'ordre du squelette (§3), ou de l'organisation du §13 pour une scène
   complexe, avec des constantes en tête (`DURATION`, `MODE`, `SEED`, dimensions) et un
   commentaire d'en-tête décrivant la scène, son architecture et ses commandes.
5. **Relis la checklist** :
   - chaque `new` a une variable au nom unique et non réservé (§2) ;
   - dans chaque fonction JS, les variables locales sont déclarées sans valeur (`let a, b;`) ;
   - types précisés pour `Image`, `Texcoord`, `Noise3d`, `Combine2`… ; `colorspace =
     "srgb_texture"` sur les seules textures de couleur ;
   - uniquement des entrées MaterialX existantes ; aucune condition `if` sur une sortie de nœud ;
   - WGSL : conversions explicites `f32()`/`i32()`, flottants injectés avec `toFixed`, aucune
     variable `let` réaffectée (sinon `var`), aucun mot réservé (liste du §5.3, `smooth`,
     `target`, `type`, `common`…) comme identifiant, toutes les fonctions et constantes appelées
     sont définies dans le code concaténé (commun + spécifique) ;
   - plan des `inputs` identique côté JS (ordre du tableau) et WGSL (`gridInput(i).xyzw`) ; ≤ 64
     nombres ;
   - objets posés sur le sol (translation = demi-hauteur) et dans le champ de la caméra ;
   - `setCamera` avec `projection: "perspective"` ;
   - clés à temps croissants, en codes temporels (24/s) ; `Time` et WGSL en secondes ;
   - pas de `import`, `document`, `window`, `fetch` ; `await` devant `render`, `save`, `video`,
     `setTime`, `setCameraTime`, `addCameraKeyframe`, `importMesh` ;
   - rendu initial avant l'interface ; exports commentés sauf demande contraire ;
   - réponse complète sous 30 000 caractères, script terminé (dernière ligne = fin de l'interface).
6. **Livre** le script complet dans un seul bloc de code, suivi de 3 à 5 lignes : ce qui est animé,
   les approximations faites, les fichiers de texture attendus et comment le lancer (bouton Run du
   panneau Script ou `npm run script -- fichier.js --out dossier`).

## 10. Exemple complet (validé sur le moteur)

Sol en papier texturé dont les UV défilent, cube quadrillé qui se tord et se détord, sphère
lumineuse qui rebondit en pulsant, colonne qui grandit, caméra en orbite.

```js
// Démo : textures, matériaux animés, clés, déformeur et orbite de caméra (4 s).
const FPS = 24;
const END = 4 * FPS;

uv = new Texcoord("vector2");
clock = new Time();
shift = new Combine2("ND_combine2_vector2");
shift.in1 = clock.out * 0.1;
shift.in2 = 0;
placed = new Place2d();
placed.texcoord = uv.out;
placed.offset = shift.out;
placed.scale = [0.5, 0.5];
paperColor = new Image("color3");
paperColor.file = "./examples/music/paper001-color.jpg";
paperColor.colorspace = "srgb_texture";
paperColor.texcoord = placed.out;
paperRough = new Image("float");
paperRough.file = "./examples/music/paper001-roughness.jpg";
paperRough.texcoord = placed.out;
paperNormal = new Image("vector3");
paperNormal.file = "./examples/music/paper001-normal.jpg";
paperNormal.texcoord = placed.out;
bump = new Normalmap();
bump.in = paperNormal.out;
paper = new StandardSurface();
paper.base_color = paperColor.out;
paper.specular_roughness = paperRough.out;
paper.normal = bump.out;

grid = new Tiledimage();
grid.file = "./scenes/mtlx-library/nodes/image/textures/grid.png";
grid.uvtiling = [2, 2];
boxSurface = new StandardSurface();
boxSurface.base_color = grid.out;

pulse = (Math.sin(clock.out * 6.28) * 0.5 + 0.5) * 4;
glowSurface = new StandardSurface();
glowSurface.base_color = [1, 0.4, 0.1];
glowSurface.emission = pulse;
glowSurface.emission_color = [1, 0.4, 0.1];

ground = new Plane({ width: 6, length: 6, material: paper });

twist = new Twist();
twist.axis = "Y";
twist.min = -0.5;
twist.max = 0.5;
twist.keyframes = [{ time: 0, angle: 0 }, { time: END / 2, angle: 90 }, { time: END, angle: 0 }];
box = new Cube({ size: 1, resolution: 16, translate: [-1.2, 0.5, 0], rotate: [0, 20, 0], material: boxSurface });
box.deformers = [twist];

ball = new Sphere({ radius: 0.3, material: glowSurface });
ballKeys = [];
for (let i = 0; i <= 16; i++) {
  const u = i / 16;
  ballKeys.push({ time: u * END, translate: [1.2, 0.3 + 1.2 * Math.abs(Math.sin(u * Math.PI * 2)), 0] });
}
ball.translateKeyframes = ballKeys;

pillar = new Cylinder({ radius: 0.2, height: 1, translate: [0, 0.5, -1.2], material: boxSurface });
pillar.scaleKeyframes = [{ time: 0, scale: [1, 0.2, 1] }, { time: END, scale: [1, 1.5, 1] }];

new DomeLight({ texture: "./examples/environments/st-peters-basilica-blur.hdr", intensity: 1 });
new DistantLight({ rotate: [-45, 30, 0], intensity: 2.5 });

for (let i = 0; i <= 4; i++) {
  const angle = (i / 4) * Math.PI / 2;
  setCamera({ eye: [5 * Math.sin(angle), 2.5, 5 * Math.cos(angle)], target: [0, 0.5, 0], fov: 40, projection: "perspective" });
  await addCameraKeyframe((i / 4) * END);
}

render.backend = "raster";
render.resolution = 1024;
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(0);
await setCameraTime(0);
await render(1);
// await video("demo.mp4", { start: 0, end: END, fps: FPS });
```

## 11. Simulations GPU (`Simulation`)

Une `Simulation` calcule sur GPU, à chaque pas, des **buffers** de `vec4f` (comme les buffers A–D
de Shadertoy) ; une `ImplicitSurface` les lit avec `simulation: sim`. Usages : pose d'un
personnage (marche, IK), trajectoires, placement procédural d'objets, physique, fluides, jeux de
la vie, textures animées.

```js
sim = new Simulation({
  code: sharedWgsl + simulationWgsl,                // WGSL : une fonction par passe
  passes: [                                         // dans l'ordre ; la passe k écrit le buffer k
    { name: "track", width: 512, height: 2 },       // taille propre au buffer
    { name: "props", width: 10, height: 2, once: true }, // once : calculé au premier pas seulement
    "pose",                                         // un nom seul : taille width × height
  ],
  width: 8, height: 5,                              // taille par défaut (1 à 4096)
  rate: 60,                                         // pas par seconde de scène (≤ 1000)
  stateless: true,                                  // chaque pas ne dépend que de son instant
  inputs: [/* ≤ 64 nombres */],
});
surface = new ImplicitSurface({ simulation: sim, sdf: sharedWgsl + surfaceWgsl, bounds: { … } });
```

- Passe : `fn nom(pos: vec2f, frame: u32, time: f32) -> vec4f` ; `pos` est le **centre** de la
  cellule (`vec2i(pos)` donne ses indices), `time = frame / rate` en secondes. Une passe lit les
  buffers des passes précédentes **du même pas**, les autres (dont le sien) du pas précédent ;
  tout vaut zéro au premier pas. Buffer 3D : `{ name, width, height, depth }` et `pos: vec3f`.
- Fonctions disponibles (passes et `ImplicitSurface` liée) : `gridLoad(b: u32, p: vec2i) -> vec4f`
  (zéro hors du buffer), `gridLoad3`, `gridSample(b, uv: vec2f)` (bilinéaire, uv 0–1),
  `gridSize() -> vec2f`, `bufferSize(b) -> vec3f`, `gridInput(i: u32) -> vec4f` (entrées
  `inputs[4i..4i+3]`, i de 0 à 15).
- `stateless: true` dès que l'état se recalcule entièrement à partir de l'instant (animation
  procédurale, pose, ombres) : aller à n'importe quel instant ne coûte qu'un pas. Avec `false`
  (physique intégrée), l'état à t est celui des `floor(t × rate) + 1` premiers pas, rejoués depuis
  zéro quand le temps recule.
- `sim.inputs = [...]` peut être réaffecté à tout moment (y compris dans `onFrame`, `onClick`) :
  la valeur arrive au pas en cours **sans reconstruire la scène**. C'est le canal des paramètres
  réglables, des modes d'affichage et des données JS (points de contrôle, graine…).
- Documente le plan des `inputs` dans un commentaire et donne à chaque champ un accesseur WGSL :

```js
// inputs : points (x, z) × 12 en 0..23 ; inputs[60] graine ; inputs[61] départ (s) ; inputs[62] mode
const sharedWgsl = /* wgsl */ `
const NPTS: i32 = ${N_POINTS};
fn ctrl(i: i32) -> vec2f {                      // point i : 2 points par vec4
  let k = clamp(i, 0, NPTS - 1);
  let v = gridInput(u32(k / 2));
  return select(v.xy, v.zw, (k & 1) == 1);
}
fn seed() -> u32 { return u32(gridInput(15u).x); }
fn startTime() -> f32 { return gridInput(15u).y; }
fn viewMode() -> i32 { return i32(gridInput(15u).z + 0.5); }
`;
simInputs = () => [...points.flat(), ...Array(60 - 2 * points.length).fill(0), seed, startTime, viewMode, 0];
```

- Le code commun (`sharedWgsl` : constantes, accès aux buffers, relief, repères) est concaténé au
  code de la simulation **et** à celui de la surface, pour que les deux lisent les données de la
  même façon.
- Hasard reproductible : un hachage entier identique en WGSL et en JS (pour placer depuis JS des
  objets qui coïncident avec ceux du GPU) :

```js
// WGSL
fn hashU(x: u32) -> u32 { var h = x * 747796405u + 2891336453u; h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u; return (h >> 22u) ^ h; }
fn hash01(k: u32) -> f32 { return f32(hashU(k) >> 8u) / 16777216.0; }
// JS
const hash01Js = key => {
  let h;
  h = (Math.imul(key >>> 0, 747796405) + 2891336453) >>> 0;
  h = Math.imul(((h >>> ((h >>> 28) + 4)) ^ h) >>> 0, 277803737) >>> 0;
  return (((h >>> 22) ^ h) >>> 0 >>> 8) / 16777216;
};
```

- Plafond : 8 passes, 4 194 304 cellules au total, code ≤ 262 144 caractères. Une scène avec
  simulation affiche la barre de temps ; pour une animation continue façon Shadertoy :
  `onFrame(async ({ elapsed }) => { await setTime(elapsed * 24); });`.

## 12. Scènes interactives

Dans le viewer (pas en ligne de commande ni dans `video()`), le script peut rester actif après son
corps et réagir à l'utilisateur. Le rendu initial (`await render(…)`) se fait avant d'installer
l'interface.

| Fonction | Effet |
|---|---|
| `onFrame(async ({ dt, elapsed, keys }) => …)` | Appelée à chaque image (jamais en parallèle) ; `dt`, `elapsed` en secondes, `keys` = `Set` des touches enfoncées (`"KeyW"`, `"ArrowUp"`). |
| `onKey(event => …)` | `{ type: "down" \| "up", key, code, repeat, shift, ctrl, alt, meta, preventDefault() }` ; `code` physique (`"KeyV"`) ; `preventDefault()` retire la touche de la navigation caméra. |
| `onClick(({ x, y, button, shift, ray }) => …)` | Clic sur l'image (glisser fait tourner la caméra) ; `ray: { origin, direction }` en espace monde. |
| `b = addButton("Libellé", b => …)` | Bouton en haut à droite ; `b.active = true` l'affiche enfoncé (bascule), `b.label`, `b.remove()`. |
| `c = addChoice("Libellé", ["A", "B"], (valeur, c) => …)` | Liste déroulante ; `c.value = "B"` change la sélection sans appeler la fonction. |
| `t = addText("texte\nmulti-ligne")` | Panneau d'aide en haut à gauche ; `t.text = …` le remplace. |

- `time()` donne, dans les rappels, l'instant de la barre de temps (lecture, curseur) : compare-le
  à l'instant affiché précédemment pour réagir quand il change.
- Les rappels peuvent modifier caméra (`setCamera`), primitives, `render.*`, `sim.inputs`.
  Créer ou supprimer une primitive (`new Sphere(…)`, `obj.remove()`) **reconstruit la scène** :
  fais-le rarement (quand le curseur s'arrête, sur un bouton), puis, à l'image suivante,
  `await setTime(instantAffiché)` pour retrouver l'instant.
- Sol cliqué : intersection du rayon avec le plan y = 0 :

```js
onClick(({ ray }) => {
  let hit;
  if (ray.direction[1] > -1e-4) return;              // vers le ciel
  hit = -ray.origin[1] / ray.direction[1];
  addPoint(ray.origin[0] + hit * ray.direction[0], ray.origin[2] + hit * ray.direction[2]);
  sim.inputs = simInputs();
});
```

- Organisation type : l'état est dans des variables globales (`following`, `viewName`,
  `shownCode`…), chaque action est une fonction (`setView(name)`, `setFollowing(on)`,
  `restart()`) appelée à la fois par un bouton, une liste et une touche ; `onKey` filtre
  `event.type === "down" && !event.repeat` ; un `addText` décrit la scène, les contrôles et les
  touches.

```js
VIEWS = ["Normal", "Squelette", "Rendu final"];
viewChoice = addChoice("Vue", VIEWS, value => setView(value));
followButton = addButton("Suivi caméra", () => setFollowing(!following));
followButton.active = following;
addButton("Nouveau tirage", () => restart());
addText(`Titre de la scène : ce qu'elle montre.
Play : animation · curseur : instant
Vue : …   Suivi caméra : …
Touches : V vue · F suivi · R nouveau tirage`);
onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyV") setView(VIEWS[(VIEWS.indexOf(viewName) + 1) % VIEWS.length]);
  else if (event.code === "KeyF") setFollowing(!following);
  else if (event.code === "KeyR") restart();
  else return;
  event.preventDefault();
});
onFrame(async ({ dt }) => {
  let now;
  if (resync) { resync = false; await setTime(shownCode); return; }
  now = time();
  if (now !== shownCode) {
    shownCode = now;
    if (following) setCamera(chaseCamera(shownCode / 24));
  }
});
```

## 13. Scènes complexes : patrons éprouvés

Ces patrons se combinent pour toute scène ambitieuse (créature, véhicule, machine, paysage,
jeu, visualisation). Choisis ceux que la demande exige.

**Organisation du fichier** (dans cet ordre) : commentaire d'en-tête détaillé (ce que fait la scène,
architecture, commande de lancement, interface et touches) ; constantes réglables commentées
(`VIEW`, `MODE`, `SEED`, `STILL`, dimensions, vitesses) ; constantes de lumière et de ciel ; code
WGSL commun ; code de la simulation ; code de la surface ; miroir JS ; création de la simulation,
des matériaux, des objets, des lumières ; rendu initial ; interface.

**Paramétrage depuis JS** : toute grandeur réglable est une constante JS injectée dans le WGSL
(`const SPEED: f32 = ${SPEED};`, tableaux par `array<f32, N>(…)`), jamais dupliquée à la main.
`SEED = null` tire une graine au hasard (`Math.floor(Math.random() * 1e6)`), un entier la reproduit.

**Trajectoire lisse** : une marche aléatoire (pas et virages tirés d'un générateur à graine) donne
des points de contrôle, centrés sur l'origine ; une courbe de Catmull-Rom les relie (bornée aux
extrémités), puis est **rééchantillonnée à abscisse curviligne régulière** (N points) dans une
passe de la simulation et, à l'identique, en JS. Un objet avance alors de `s = distance(t)` (vitesse
variable : `SPEED * (t + 0.6 * sin(0.9 t) / 0.9)`) ; son repère au sol est `{ o, f, r }` (origine,
cap par différence finie ±0,12, droite `(-f.z, 0, f.x)`).

```wgsl
fn catmullRom(p0: vec2f, p1: vec2f, p2: vec2f, p3: vec2f, u: f32) -> vec2f {
  return 0.5 * (2.0 * p1 + (p2 - p0) * u + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u * u
    + (3.0 * p1 - p0 - 3.0 * p2 + p3) * u * u * u);
}
```

**Objets dispersés procéduralement** (rochers, troncs, arbres) : une passe calcule pour chaque
objet i, depuis `hash01(seed * 131u + u32(i) * 16u + k)`, sa position (le long de la trajectoire,
décalée latéralement), son type et ses dimensions sur deux lignes de buffer ; une fonction
`height(xz)` (dessus des objets, 0 ailleurs) sert de **relief** à la fois au champ, aux pieds et au
corps.

**Créature articulée (marche et cinématique inverse)** : la passe « pose » écrit une cellule par
articulation (colonne = membre, ligne = hanche, genou, cheville, pied ; une ligne de plus pour le
centre et le repère du corps). Le corps suit le relief (hauteur moyenne sous lui, tangage selon la
pente, petit balancement). Chaque membre a un décalage de phase (tétrapode alterné pour huit
pattes, diagonales pour quatre, alternance pour deux) ; pendant l'appui (`DUTY` ≈ 0,6 du cycle) le
pied reste planté à l'endroit où le corps sera au milieu de l'appui, puis vole en arc lissé vers
l'appui suivant, sans descendre sous le relief. IK analytique à deux segments :

```wgsl
fn solveKnee(hip: vec3f, ankle: vec3f, l1: f32, l2: f32, pole: vec3f) -> vec3f {
  let v = ankle - hip;
  let dir = normalize(v);
  let d = clamp(length(v), abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  let ca = clamp((l1 * l1 + d * d - l2 * l2) / (2.0 * l1 * d), -1.0, 1.0);
  let bend = normalize(pole - dot(pole, dir) * dir);       // le genou plie du côté de pole
  return hip + l1 * (ca * dir + sqrt(1.0 - ca * ca) * bend);
}
// cycle : c = s / STRIDE + offset ; n = floor(c) ; phase = c - n ;
// appui n : toWorld(frameAt(clamp((n + 0.5 * DUTY - offset) * STRIDE, 0, fin)), piedAuRepos), y = height(xz)
// vol (phase >= DUTY) : u = (phase - DUTY) / (1 - DUTY) ; mix(appui n, appui n + 1, smoothstep) + UP * levée * sin(π u)
```

La surface lit ces articulations (`gridLoad(b, vec2i(membre, ligne)).xyz`) et les habille :
segments effilés `stick(p, a, b, ra, rb)` (distance + position le long), ellipsoïdes fusionnés par
`smin`, détails (yeux, griffes, anneaux colorés selon la position le long du segment). Prévois une
borne autour de la créature pour sauter son évaluation loin d'elle (borne avec marge, §5.3).

**Plusieurs vues d'une même scène** (liste « Vue », touche V) : un mode passé par `inputs` change le
champ et les couleurs sans reconstruction : vue normale, **squelette** (os octaédriques et rotules
aux articulations, sol quadrillé à axes colorés, comme dans Blender), variante stylisée (robot en
chrome à doubles tiges, charnières et écrous ; jouet ; cristal)… Une vue « rendu final » peut
passer en path tracing (`render.backend`, `render.depth`, `render.denoise`, plus d'échantillons).

**Miroir JS de la simulation** : quand des primitives doivent coïncider avec le champ (perles de
verre aux articulations, objets réfractants, lumières attachées, caméra), recalcule la même pose en
JS avec les mêmes formules et la même graine (`poseJs(t)`, `hash01Js`), à l'instant du pas affiché
`Math.floor(t * RATE + 1e-6) / RATE`. Crée ces primitives seulement quand le temps s'arrête (§12).

**Sol infini et ombrage raster soigné** : `ImplicitSurface` avec `follow: true`, sol `p.y` fusionné
aux objets (`smin(p.y, objets, 0.03)`), texture procédurale du sol (bruit de valeur, cailloux par
cellules, tracé en pointillés d'un chemin), et une fonction `shade` :

```wgsl
// constantes injectées depuis JS : PI, SUN (direction), SUN_RAD (SUN_COLOR × SUN_INTENSITY / π),
// HORIZON, ZENITH, GROUND_BOUNCE ; fonctions de la scène : mapDist(p), surfaceColor(p), skyColor(rd)
fn softShadow(ro: vec3f, rd: vec3f) -> f32 {
  var res = 1.0; var t = 0.01;
  for (var i = 0; i < 48; i++) {
    let h = mapDist(ro + rd * t);
    res = min(res, 12.0 * h / t);
    t += clamp(h, 0.006, 0.25);
    if (res < 0.003 || t > 3.0) { break; }
  }
  return clamp(res, 0.0, 1.0);
}
fn occlusion(p: vec3f, n: vec3f) -> f32 {
  var occ = 0.0; var sca = 1.0;
  for (var i = 0; i < 5; i++) { let h = 0.012 + 0.11 * f32(i) / 4.0; occ += (h - mapDist(p + n * h)) * sca; sca *= 0.8; }
  return clamp(1.0 - 2.5 * occ, 0.0, 1.0);
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let m = surfaceColor(p);                              // couleur (xyz) et rugosité (w)
  let rough = select(m.w, m.w - 1.0, m.w > 1.0);
  let sha = softShadow(p + n * 0.004, SUN);
  let occ = occlusion(p, n);
  let ndl = max(dot(n, SUN), 0.0);
  let ndv = max(dot(n, -rd), 0.05);
  let hv = normalize(SUN - rd);
  let ndh = max(dot(n, hv), 0.0);
  let a2 = max(rough * rough * rough * rough, 0.0005);
  let dd = ndh * ndh * (a2 - 1.0) + 1.0;
  let fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(hv, -rd), 0.0), 5.0);
  let spec = a2 / (PI * dd * dd) * fresnel * ndl / (4.0 * max(ndl, ndv));
  let ambient = mix(GROUND_BOUNCE, 0.45 * HORIZON + 0.55 * ZENITH, 0.5 + 0.5 * n.y);
  var col = m.xyz * (SUN_RAD * ndl * sha + ambient * occ) + SUN_RAD * spec * sha;
  col += skyColor(reflect(rd, n)) * (0.04 + 0.96 * pow(1.0 - ndv, 5.0)) * occ * (1.0 - rough);
  let haze = 1.0 - exp(-pow(length((p - cameraEye()).xz) / 20.0, 4.0));  // brume avant le bord
  return mix(col, skyColor(normalize(vec3f(rd.x, 0.01, rd.z))), haze);
}
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return skyColor(rd); }
```

`skyColor(rd)` : dégradé horizon → zénith en `sqrt(clamp(rd.y, 0, 1))`, puis transition **douce**
vers une teinte de sol sous l'horizon (`mix(col, UNDER, 1.0 - smoothstep(-0.15, 0.0, rd.y))`),
halo `pow(max(dot(rd, SUN), 0), 48)` ; la même formule en JS alimente la `DomeLight` (§6).

**Caméra de poursuite** : position sur la trajectoire à l'instant t, cap moyenné entre s − 0,6 et
s + 0,6 pour éviter les à-coups, caméra placée à `[distance, plongée, champ]` sous un angle fixe
autour de l'objet ; appliquée dans `onFrame` quand l'instant change (bouton « Suivi caméra » pour
la libérer) et par une clé par image pour la vidéo (§7).

**Image fixe de départ** : `await setTime(STILL * 24)`, caméra calculée pour cet instant, puis
`await render(…)`, avant l'interface.

## 14. Pour aller plus loin

Si l'utilisateur te fournit `SCRIPT_REFERENCE.md` (référence exhaustive des commandes), elle fait
foi pour les détails : shaders d'environnement et de post-traitement (`environment()`,
`postprocess()`), buffers 3D et lectures binaires des simulations, cheveux (`HairSystem`), son
(`SoundShader` ; son spatialisé depuis la caméra : notes avec `position`, `sound.emitters = [objet]`,
`spatial()`, `spatialScore()`, `emitterSpatial()`, indice de hauteur `elevation: true` et `spatialEcho()` ; synthèse avec état : `fn voice(note, index, n)` par note, `fn effects(input, samp, time)` sur le mélange, `pluck`, `reed`, `svf`, `echo`, `chorus`, `compress` ; sons d'impact : `sound.impacts = [{ particles, ground, sphere }]` ou `[{ hits, material }]` (matière par nom, objet scripté ou modes), `impactScore(samp)` ; acoustique de salle : `await roomAcoustics({ source, listener })` → `rt60` en 3 bandes, `sound.room = { source, listener }` pour entendre la réverbération des maillages et matériaux de la scène), partitions (`scoreImage`), chargement de scènes USD/glTF (`scene()`), variantes et
paramètres de matériaux.
