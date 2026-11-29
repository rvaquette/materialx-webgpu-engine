# Matrice de conformité MaterialX

> Les termes historiques `supported` et `reference` ci-dessous décrivent ce
> corpus et ses critères de test, et ne prouvent pas une équivalence générale
> avec les générateurs ou rendus officiels. Pour les limites par backend,
> extensions, sources et stratégies d'export, voir
> [MATERIALX_COMPATIBILITY.md](MATERIALX_COMPATIBILITY.md).

Cette matrice recense **tous les nœuds MaterialX** utilisés par le corpus de
référence (`MaterialX-rva/resources/Materials/Examples`) et leur niveau de prise
en charge par chaque backend. Elle est la contrepartie lisible des fixtures
machine :

- Inventaire des nœuds : [`tests/fixtures/materialx-nodes.json`](../tests/fixtures/materialx-nodes.json)
- Scènes de contrôle déterministes : [`tests/fixtures/control-scenes.json`](../tests/fixtures/control-scenes.json)

Les tests d'exécution par nœud (T034) et la comparaison de rendus (T035)
consomment ces fixtures. Le test [`tests/fixtures/conformance.test.ts`](../tests/fixtures/conformance.test.ts)
garantit que cette matrice et les fixtures restent cohérentes.

## Légende des niveaux

| Niveau | Signification |
| --- | --- |
| `supported` | Évaluation exacte (fonction déterministe ou BSDF/transport analytique). |
| `reference` | Transport de référence non biaisé (path tracing). |
| `approximated` | Approximation **déclarée** côté raster (plan 9.1). |

## Corpus

| Famille | Matériaux | Surface racine |
| --- | --- | --- |
| StandardSurface | 21 | `standard_surface` |
| OpenPbr | 10 | `open_pbr_surface` |
| DisneyPrincipled | 5 | `disney_principled` |
| GltfPbr | 6 | `gltf_pbr` |
| UsdPreviewSurface | 6 | `UsdPreviewSurface` |
| SimpleHair | 1 | `simple_hair` |

## Nœuds par catégorie

### Surfaces

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `standard_surface` | StandardSurface | supported | reference |
| `open_pbr_surface` | OpenPbr | supported | reference |
| `disney_principled` | DisneyPrincipled | supported | reference |
| `gltf_pbr` | GltfPbr | supported | reference |
| `UsdPreviewSurface` | UsdPreviewSurface | supported | reference |
| `surface` | SimpleHair | supported | reference |
| `simple_hair` | SimpleHair | native Chiang | native Chiang |

### BSDF / cheveux

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `chiang_hair_bsdf` via `simple_hair` | SimpleHair | native Chiang | native Chiang |
| `chiang_hair_absorption_from_color` | SimpleHair | supported | supported |
| `chiang_hair_roughness` | SimpleHair | supported | supported |
| `deon_hair_absorption_from_melanin` | SimpleHair | supported | supported |

### Texturing

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `image` | StandardSurface | supported | supported |
| `tiledimage` | StandardSurface, UsdPreviewSurface | supported | supported |
| `hextiledimage` | StandardSurface | supported | supported |
| `gltf_image` | GltfPbr | supported | supported |
| `gltf_colorimage` | GltfPbr | supported | supported |
| `normalmap` | StandardSurface | supported | supported |
| `gltf_normalmap` | GltfPbr | supported | supported |

### Géométrie / placement

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `place2d` | StandardSurface | supported | supported |
| `texcoord` | StandardSurface | supported | supported |
| `position` | StandardSurface | supported | supported |

### Math

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `add` | StandardSurface | supported | supported |
| `subtract` | StandardSurface | supported | supported |
| `multiply` | StandardSurface | supported | supported |
| `divide` | StandardSurface | supported | supported |
| `power` | StandardSurface | supported | supported |
| `max` | StandardSurface | supported | supported |
| `clamp` | StandardSurface | supported | supported |
| `sin` | StandardSurface | supported | supported |
| `dotproduct` | StandardSurface | supported | supported |
| `mix` | StandardSurface, SimpleHair | supported | supported |

### Couleur

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `hsvtorgb` | StandardSurface | supported | supported |
| `rgbtohsv` | StandardSurface | supported | supported |
| `convert` | StandardSurface | supported | supported |
| `constant` | StandardSurface | supported | supported |

### Canaux

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `combine3` | StandardSurface | supported | supported |
| `separate3` | GltfPbr | supported | supported |
| `extract` | StandardSurface | supported | supported |

### Procédural

| Nœud | Familles | Raster | Path tracing |
| --- | --- | --- | --- |
| `fractal3d` | StandardSurface | supported | supported |

## Fermetures raster : de stub à évaluation physique (P8)

Jusqu'au correctif P8 (plan §9.5), les nœuds de fermeture (`closure` :
BSDF/EDF/VDF et surfaces) marqués `supported` l'étaient par un **stub non
physique** `Closure(color·weight, weight)` : la couleur était propagée sans
aucune BRDF, la validation device comparant ce stub à un oracle qui reproduisait
la même formule (comparaison circulaire).

P8 remplace ces stubs par une **évaluation physique réelle** dans les deux
chemins WGSL — le corpus par nœud ([`src/compiler/nodes.ts`](../src/compiler/nodes.ts))
et le backend raster exécutable (bloc OpenPBR analytique T045, unifié depuis sur
l'IR partagé `mx_closure_eval` en T056/T058) — validée contre une **référence
analytique indépendante** fp64 ([`src/render/bsdf/reference.ts`](../src/render/bsdf/reference.ts),
T041) qui n'est pas dérivée du WGSL.

| Fermeture | Avant P8 | Après P8 (raster) | Tâche |
| --- | --- | --- | --- |
| `oren_nayar_diffuse_bsdf`, `burley_diffuse_bsdf` | stub `color·weight` | diffus rugueux `1/π` | T039 |
| `dielectric_bsdf`, `conductor_bsdf`, `generalized_schlick_bsdf`, `sheen_bsdf` | stub | microfacette GGX + Smith + Fresnel | T040 |
| `translucent_bsdf`, `subsurface_bsdf`, `uniform_edf`, `generalized_schlick_edf`, `anisotropic_vdf` | stub | transmission / repli diffus / émission / single-scatter | T040 |
| `mx_layer`, `mix`/`add`/`multiply` de closures | passe-plat | composition énergétique réelle | T041 |
| Surfaces (`standard_surface`, `open_pbr_surface`, …) | stub | composition OpenPBR exécutable (5 lobes + 3 ops) | T043/T045 |

Les formules exactes, limites par lobe et tolérances par cible GPU sont décrites
dans [docs/validation.md](validation.md) (sections « Tolérances des fermetures
physiques (P8) » et « Évaluation physique des fermetures (P8) »). Les lobes
`subsurface_bsdf` (repli diffus raster) et l'ambiant diffus d'environnement
restent des **approximations raster déclarées**.

`simple_hair` est abaissé vers une fermeture Chiang dédiée, partagée par le
raster et le path tracing : absorption mélanine/couleur, Fresnel diélectrique,
lobes R/TT/TRT et résidu des réflexions internes, inclinaison des cuticules,
rugosités longitudinale et azimutale. L'évaluation, la PDF et l'échantillonnage
utilisent le même modèle dans les deux moteurs. Le raster intègre cette réponse
contre l'environnement par quadrature ; il ne trace pas de rayons d'ombre ni de
rebonds inter-fibres. Le raster de scène possède une carte d'ombre directionnelle
limitée aux maillages opaques (voir [poils et cheveux](HAIR_FUR.md)). Sur le shaderball, la tangente UV définit l'axe des fibres
virtuelles : cela ne génère ni mèches ni courbes géométriques. Ce raccordement
concerne la famille `simple_hair`, pas l'abaissement de graphes de closures
arbitraires contenant un nœud `chiang_hair_bsdf` isolé.

Le harnais BxDF vérifie aussi l'évaluation et l'échantillonnage Chiang sur
72 cas CPU/GPU (rugosités, absorption, incidences rasantes et deux hémisphères).
L'oracle CPU contrôle séparément la normalisation, l'énergie et les moments du
sampler analytique par quadrature.

## Effets à approximation déclarée (raster)

Pour `UsdPreviewSurface`, avec `opacityThreshold = 0`, `opacity` mélange
la réponse diffuse avec une transmission diélectrique incolore, sans supprimer
les réflexions de Fresnel ni l'émission. Un verre à `opacity = 0` reste donc
optiquement présent. Avec un seuil strictement positif, l'opacité devient un
masque binaire (égalité au seuil incluse), sans transmission. Le raster utilise
son approximation de réfraction existante ; le path tracing échantillonne le BSDF.

Conformément au plan 9.1, les effets suivants sont **exacts en path tracing** et
**approximés en raster**, avec l'approximation déclarée dans le module raster
correspondant :

| Effet | Module raster | Référence path tracing |
| --- | --- | --- |
| Transmission / réfraction | `src/render/raster/transmission.ts` | `src/render/pathtracing/media.ts` |
| Transparence (OIT) | `src/render/raster/transmission.ts` | intégrateur |
| Subsurface | `src/render/raster/subsurface.ts` | `src/render/pathtracing/subsurface.ts` |
| Volumes | `src/render/raster/volume.ts` | `src/render/pathtracing/media.ts` |
| Thin film / dispersion (spectral) | approximation RGB déclarée | `src/render/pathtracing/spectrum.ts` |
| Cheveux (`simple_hair`) | BSDF Chiang natif, éclairage sans visibilité inter-fibres | même BSDF, visibilité et rebonds tracés |

## Scènes de contrôle

Caméra, lumière directionnelle, résolution et graine du sampler sont fixées pour
garantir des rendus déterministes et comparables entre backends.

| Scène | Famille | Backends | Focus |
| --- | --- | --- | --- |
| `standard_surface_default` | StandardSurface | raster, pathtracing, hybrid | base |
| `standard_surface_thin_film` | StandardSurface | pathtracing | thin_film, spectral |
| `standard_surface_glass` | StandardSurface | raster, pathtracing | transmission |
| `standard_surface_jade` | StandardSurface | raster, pathtracing | subsurface |
| `open_pbr_default` | OpenPbr | raster, pathtracing, hybrid | base |
| `open_pbr_soapbubble` | OpenPbr | pathtracing | thin_film, spectral |
| `open_pbr_glass` | OpenPbr | raster, pathtracing | transmission |
| `open_pbr_honey` | OpenPbr | pathtracing | volume, subsurface |
| `disney_principled_default` | DisneyPrincipled | raster, pathtracing | base |
| `disney_principled_glass` | DisneyPrincipled | raster, pathtracing | transmission |
| `gltf_pbr_default` | GltfPbr | raster, pathtracing | base |
| `gltf_pbr_glass` | GltfPbr | raster, pathtracing | transmission |
| `usd_preview_surface_default` | UsdPreviewSurface | raster, pathtracing | base |
| `simple_hair_default` | SimpleHair | raster, pathtracing | hair |

## Parité device des familles BxDF (T059)

Au-delà des scènes de contrôle, la parité GPU réelle des familles de surface
avancées est vérifiée **sur device** par les deux backends depuis la source
d'ombrage unique du compilateur (`mx_closure_eval` sur la `LayeredClosure`
reconstruite depuis l'enregistrement matériau compacté), puis comparée à l'oracle
analytique indépendant `referenceClosureDirect` sur des frames et une lumière
partagés. Chaque famille est validée raster, path tracing et accord raster ↔ path
tracer.

| Famille | Surface racine | Device (raster + path tracing) |
| --- | --- | --- |
| StandardSurface | `standard_surface` | supported |
| OpenPbr | `open_pbr_surface` | supported |
| DisneyPrincipled | `disney_principled` | supported |
| GltfPbr | `gltf_pbr` | supported |
| UsdPreviewSurface | `UsdPreviewSurface` | supported |
| Lama (assemblage) | `lama_*` | supported |
| Nodegraph procédural | nodegraph | supported |

### LamaSurface

Les scènes `scenes/lama/surface/` illustrent les entrées MaterialX
`materialFront`, `materialBack` et `presence`, ainsi que les deux faces
géométriques. Le masque peut être constant ou connecté à un graphe ; sans face
arrière connectée, le matériau avant est utilisé par le path tracer. Le raster
ne désactive le culling opaque que lorsqu'une face arrière est connectée.

Les cinq scènes étiquetées **NOT SUPPORTED** illustrent les effets associés mais
ne contrôlent pas les options RenderMan Compute Presence, Compute Opacity,
Presence / Opacity Cached, Compute Subsurface et Compute Interior. Ces options
ne sont pas exposées par le NodeDef MaterialX LamaSurface utilisé ici. Les
exemples et leur statut sont régénérés par `node scripts/build-lama-surface-scenes.mjs`.

Harnais et cas : [`tests/render/bxdf-device.harness.ts`](../tests/render/bxdf-device.harness.ts),
[`tests/fixtures/bxdf-families.ts`](../tests/fixtures/bxdf-families.ts). Orchestrateurs
`npm run test:local-bxdf` (GPU local) et `npm run test:bxdf-device` (mobile Adreno
7xx via ADB). Tolérances par famille et par cible, approximations raster restantes
(direct seul, pas d'ombres, environnement constant) détaillées dans
[docs/validation.md](validation.md) (section « Parité device des familles BxDF »).
