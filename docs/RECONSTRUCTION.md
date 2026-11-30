# Prototype local de reconstruction depuis une image

Ce prototype accepte une photographie ou un rendu PNG, JPEG ou WebP local,
jusqu'à 8 Mio et 16 millions de pixels. Pour une image accessible par URL,
enregistrez-la d'abord sur votre poste et vérifiez vos droits d'utilisation.
Par exemple, une image de tissu peut ne montrer qu'une texture : elle ne permet
pas de déduire à elle seule une forme 3D fiable.

## Démarrer

Dans le dépôt, avec Node et les dépendances de développement installées :

```powershell
npm run reconstruct
```

Ouvrir l'adresse locale affichée, avec son fragment contenant un jeton
temporaire. Ne pas partager cette adresse : le jeton autorise les opérations
de l'outil sur ce poste. Le serveur écoute uniquement sur `127.0.0.1`. Il
utilise le serveur Vite et le moteur du dépôt ; WebGPU et les mêmes ressources
MaterialX que l'application sont nécessaires au rendu. Arrêter le serveur par
Ctrl+C. Ne pas exposer ce serveur à Internet.
Le serveur de développement habituel (`npm run dev`, par exemple sur le port
5174) ne fournit pas cette API : ouvrir directement la page sur ce serveur ne
permet pas de charger les modèles. Utiliser l'adresse complète affichée par
`npm run reconstruct`.

1. Charger une image, nommer chaque objet à conserver et tracer son rectangle.
   On peut sélectionner aussi le sol si on souhaite le reconstruire. Retirer
   une sélection exclut l'objet correspondant. Peindre sur l'aperçu masqué
   pour exclure manuellement des pixels supplémentaires à l'intérieur des
   rectangles ; la gomme peut être réinitialisée avant l'analyse.
2. Charger le catalogue Copilot : cette opération nécessite une connexion et
   une authentification Copilot, mais ne transmet pas l'image. Choisir un
   modèle annoncé comme acceptant les images. Si la connexion, les droits ou
   le modèle sont indisponibles, le message d'erreur est affiché.
3. Vérifier le modèle, son fournisseur et l'aperçu masqué, puis donner
   explicitement l'accord pour l'analyse. L'image envoyée est un PNG réduit
   à 1 024 pixels maximum sur le plus grand côté, sans métadonnées ni nom
   de fichier : en dehors des rectangles elle est grise. Une image non carrée
   est centrée sans déformation sur un fond gris carré ; les coordonnées
   envoyées sont rapportées à ce cadrage. Les rectangles
   peuvent toutefois contenir d'autres objets. Les noms et les coordonnées
   des sélections ainsi que l'instruction de reconstruction sont également
   transmis à Copilot et au fournisseur du modèle. La conservation et les
   coûts dépendent du fournisseur et de l'abonnement ; vérifier les politiques
   et budgets avant de donner son accord.
4. Examiner les réglages proposés et, si nécessaire, le JSON avancé. Les formes disponibles sont sphère, cube,
   cylindre, capsule, tore et plan. Un objet complexe, comme un humain, peut
   être approximé par plusieurs primitives : chacune possède son propre `id`
   et référence l'objet sélectionné par `target`. Un objet qui ne peut être
   représenté doit figurer dans `unsupported`, avec une explication. Modifier position, rotation,
   échelle, caméra, lumière ou matériau avec les commandes ou dans le JSON ; les paramètres
   `confidence` et `reason` expriment des hypothèses, pas une certitude
   mesurée. Retirer une sélection supprime aussi sa proposition.
5. Valider et comparer le rendu local avec l'image masquée. Les modifications
   sont conservées lors des relances. Le statut indique quand le rendu affiché
   ne correspond plus aux hypothèses. La référence non carrée est cadrée sans
   déformation dans le carré ; les bandes grises ne sont pas forcément le fond
   de la scène reconstruite. Télécharger le script ou l'ouvrir dans
   l'éditeur existant, puis l'appliquer et enregistrer le projet depuis
   l'application. Le script est construit par un générateur de confiance à
   partir des valeurs validées ; le code libre d'une réponse IA n'est jamais
   exécuté.

La sélection utilise des rectangles et une gomme manuelle, **pas une
segmentation automatique par objet** : sans gommage précis, elle ne sépare
pas deux objets qui se chevauchent à l'intérieur d'un rectangle. Le modèle
reçoit tous les pixels encore visibles et peut mal identifier un objet. Le
contrôle de sortie interdit les identifiants non sélectionnés et le sol
implicite ; il ne peut pas prouver que la forme proposée correspond bien au
contenu de la sélection. Une nouvelle analyse nécessite de recharger l'image :
elle ne remplace jamais silencieusement les corrections. Le rendu de
comparaison n'est pas interruptible depuis ce prototype ; l'analyse, elle,
peut être annulée, sans garantie d'effacement d'une image déjà transmise.
Les parties d'un objet complexe restent des primitives indépendantes : ce
prototype ne crée ni squelette ni animation, et ses matériaux constants ne
reproduisent pas une texture photographique. Une image fixe ne permet pas
d'observer le mouvement. L'estimation de textures et l'articulation ou le
mouvement à partir de vues temporelles relèvent des priorités 37 et 38.

## Étude : TripoSR et Hunyuan3D-2.1 puis reconnaissance MaterialX

Étude de code au 30 novembre 2026 ; **aucune inférence TripoSR, installation,
génération de maillage ni analyse MaterialX n'a été effectuée**. Le modèle
reste une piste à valider, et l'agent MaterialX décrit ci-dessous n'existe pas
encore. Le prototype Copilot actuel propose des valeurs constantes, pas un
graphe inféré.

### Ce que fournit TripoSR

[TripoSR](https://github.com/VAST-AI-Research/TripoSR/tree/107cefdc244c39106fa830359024f6a2f1c78871)
est un modèle local image-vers-objet, pas un reconstructeur de scène complète.
La [carte du modèle](https://huggingface.co/stabilityai/TripoSR) indique une
licence MIT pour les poids ; le dépôt annonce MIT pour son code. Les
dépendances et leurs poids éventuels nécessitent leur propre vérification.
À partir d'une image isolée, le modèle prédit un champ 3D, extrait un
maillage et estime des couleurs. Les parties cachées sont des hypothèses.
Il ne fournit ni décomposition sémantique fiable, ni squelette, ni paramètres
physiques MaterialX ; il ne sait pas séparer automatiquement éclairage et
couleur intrinsèque depuis une image.

Le [programme amont](https://github.com/VAST-AI-Research/TripoSR/blob/107cefdc244c39106fa830359024f6a2f1c78871/run.py)
utilise par défaut `rembg`, recadre l'avant-plan et le compose sur gris ;
`--no-remove-bg` attend une image RGB déjà préparée. Il extrait le maillage
avec `--mc-resolution 256` par défaut. Sans `--bake-texture`, il exporte des
couleurs par sommet en OBJ ou GLB. Avec `--bake-texture`, il crée des UV
avec xatlas et une image PNG des couleurs prédites, pas des cartes PBR
séparées. Le [bake](https://github.com/VAST-AI-Research/TripoSR/blob/107cefdc244c39106fa830359024f6a2f1c78871/tsr/bake_texture.py)
nécessite aussi un contexte OpenGL autonome ; sa disponibilité sous Windows
reste à tester.

**Attention au format :** dans la version examinée, le chemin `--bake-texture`
appelle `xatlas.export` quelle que soit l'extension choisie. L'exporteur
[xatlas 0.0.9](https://github.com/mworchel/xatlas-python/blob/v0.0.9/src/module.cpp)
écrit du texte OBJ et ne lie pas le PNG à un matériau, même si le nom finit
par `.glb`. Il faut donc assembler explicitement géométrie, indices remappés,
UV, normales et PNG dans un véritable GLB avec matériau et texture incorporés,
puis vérifier son contenu ; changer simplement l'extension ne suffit pas.
Tester aussi l'orientation des UV et de l'image, les coutures et l'espace
couleur à l'import.

### Intégration proposée

1. **Isoler chaque sélection.** Conserver l'identifiant de l'objet et son
   rectangle dans l'image d'origine. Ajouter un masque par objet, inspectable
   et corrigeable : la gomme actuelle est commune et ne sépare pas exactement
   les objets superposés. Préparer pour chaque objet une image carrée centrée,
   avec marge et fond gris ; composer explicitement son masque avant
   `--no-remove-bg`. Ne pas considérer `rembg` comme une garantie qu'aucun
   autre objet ne subsiste. Les objets sélectionnés mais impossibles à isoler
   doivent être signalés, pas remplacés silencieusement.
2. **Exécuter localement un travail par objet.** Un adaptateur séparé lance un
   environnement Python dédié, sans shell construit à partir des entrées,
   avec une tâche bornée et un dossier temporaire propre. Il rapporte les
   étapes, erreurs, délais et annulations, et ne modifie pas la scène acceptée
   avant validation. Conserver l'identifiant de sélection, les versions,
   paramètres et empreintes des modèles, le masque et les transformations.
   Prévoir un diagnostic explicite si Python, GPU, mémoire ou OpenGL manquent ;
   ne pas supposer que le repli CPU termine dans un délai acceptable.
3. **Importer le résultat.** Emballer chaque résultat en vrai GLB texturé,
   vérifier taille, géométrie, UV, textures et absence de dépendances non
   autorisées, puis conserver son association à la sélection. L'importeur
   [local glTF](../src/scene/local-gltf.ts) prend en charge les maillages et
   textures UV et les convertit en graphes
   [`gltf_pbr` MaterialX](../src/scene/gltf-materialx.ts). Il avertit que les
   couleurs par sommet ne sont actuellement **pas appliquées** : un GLB TripoSR
   ordinaire n'est donc pas suffisant pour conserver l'apparence. L'import
   actuel ouvre une scène glTF à la fois ; assembler plusieurs objets avec
   leurs transformations nécessite une extension ou la construction d'une
   scène GLB commune. Vérifier orientation, échelle, caméra et persistance :
   la forme reconstruite seule ne fournit pas son placement exact dans la scène.
4. **Analyser le matériau ensuite.** Donner au futur agent, pour le seul objet
   choisi et avec accord si le modèle est distant, le recadrage masqué
   original et éventuellement l'atlas généré, clairement identifiés.
   L'atlas comprend des parties inventées et peut incorporer ombres et
   reflets : il ne constitue pas une albedo mesurée. Proposer un graphe
   MaterialX typé et borné, avec incertitude sur couleur, rugosité, métal,
   relief et zones cachées ; valider nœuds, types, connexions et ressources
   avant application, sans exécuter de code généré. Conserver l'atlas comme
   hypothèse de référence réversible, sans le cumuler automatiquement avec
   un motif procédural qui reproduirait deux fois les mêmes détails.
5. **Comparer et préserver.** Afficher séparément forme et matériau, permettre
   d'accepter, rejeter ou corriger chaque proposition, puis enregistrer et
   rouvrir le projet avec maillage, texture, graphe et affectation. Comparer
   raster et path tracing sous plusieurs éclairages : un bon rendu sous la
   lumière d'origine ne prouve pas une bonne séparation matériau/éclairage.
   Les projets v2 incorporent déjà les glTF locaux et les textures simples ;
   le parcours multi-objets et la persistance des nouvelles associations
   restent à démontrer.

### Faisabilité et protocole

Le dépôt amont annonce environ **6 Go de VRAM** pour les options par défaut.
La machine observée dispose d'une NVIDIA T500 de **2 048 Mio**, de Python
3.8.1 et ne dispose pas de PyTorch dans l'environnement `python` courant.
Le [modèle](https://huggingface.co/stabilityai/TripoSR/tree/main) comprend un
checkpoint d'environ 1,68 Go ; le code demande aussi la configuration
`facebook/dino-vitb16`. Un `--chunk-size` plus faible réduit certaines
allocations, sans garantir que le modèle tienne dans 2 Go. Le temps CPU,
la mémoire RAM, la compatibilité des dépendances natives Windows et le bake
OpenGL sont inconnus. Le checkpoint utilise un format PyTorch avec données
pickle : ne charger que des poids de provenance vérifiée, versions et
empreintes fixées, dans un environnement isolé adapté. Un téléchargement
initial de poids et dépendances nécessite le réseau ; ne pas assimiler cela à
un envoi d'image. Désactiver et vérifier les accès réseau lors du traitement
local, y compris les téléchargements implicites de configurations ou de
modèles `rembg`.

Avant intégration, effectuer un pilote local avec une image d'objet autorisée
et isolée, puis avec les objets du corpus P30bis/P31/P32 et des photographies
autorisées distinctes. Mesurer séparément préparation, initialisation,
inférence, extraction, bake, import et rendu ; relever temps complet, RAM,
VRAM, taille des fichiers et causes d'échec. Vérifier la silhouette et la
position, les faux objets, l'apparence, les UV, les coutures et la sauvegarde /
réouverture. Tester explicitement l'absence de fuite de pixels entre masques,
l'annulation et le maintien des corrections. Comparer aux primitives actuelles,
sans adapter a posteriori les seuils de l'étude. Le choix du modèle et son
fonctionnement sur cette machine restent conditionnés à ces résultats.

### Comparaison avec Hunyuan3D-2.1

[Hunyuan3D-2.1](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/tree/82920d643c0dc2f7bfd7255f45f62d386edfe60c)
sépare génération de forme et génération de texture à partir d'une image et
d'un maillage. Son
[pipeline Paint](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/82920d643c0dc2f7bfd7255f45f62d386edfe60c/hy3dpaint/textureGenPipeline.py)
génère des vues et des cartes d'albedo et de métallicité/rugosité, les
projette et complète les zones non couvertes. Ces cartes PBR sont intéressantes
pour proposer des entrées au futur agent MaterialX, mais restent des
**estimations**, non une mesure des matériaux cachés ou de la BRDF réelle.
Le pipeline utilise aussi un remeshing par défaut et un dépliage UV : il faut
vérifier les correspondances géométriques avant de conserver des affectations
ou des annotations. Le chemin examiné n'établit pas qu'une carte de normales
matériau soit produite par défaut.

| Point | TripoSR | Hunyuan3D-2.1 |
| --- | --- | --- |
| Sorties étudiées | Maillage et couleurs prédites, atlas RGB optionnel | Étapes forme et texture ; atlas albedo et métallicité/rugosité prédits |
| Ressources annoncées | Environ 6 Go VRAM par défaut | 10 Go forme, 21 Go texture, 29 Go les deux, selon le dépôt |
| Machine de ce projet | GPU 2 Go inférieur au besoin annoncé ; CPU à mesurer | GPU 2 Go inférieur aux besoins annoncés ; aucun fonctionnement local démontré |
| Droits | MIT annoncé pour code et poids ; vérifier les dépendances | Licence communautaire spécifique avec restrictions territoriales et d'usage |
| État | Étude documentaire, pas d'essai | Étude documentaire, pas d'essai |

Les chiffres viennent des dépôts, pas de mesures comparables réalisées ici.
Le dépôt Hunyuan mentionne un mode `low_vram_mode`, sans démontrer qu'il
fonctionne sur ce GPU. Son environnement testé est Python 3.10 et PyTorch
2.5.1/CUDA 12.4, avec des extensions natives et des dépendances
supplémentaires ; le [dépôt de poids](https://huggingface.co/tencent/Hunyuan3D-2.1/tree/main)
affiche 14,9 Go au total. Coût disque exact, compatibilité Windows et temps
d'exécution restent à mesurer.

**Licence : porte bloquante avant tout essai ou intégration.** La
[licence communautaire publiée](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/82920d643c0dc2f7bfd7255f45f62d386edfe60c/LICENSE)
exclut l'Union européenne, le Royaume-Uni et la Corée du Sud de son territoire
et indique que l'utilisation des œuvres et de leurs résultats hors territoire
n'est pas autorisée par cet accord. Elle interdit également d'utiliser ses
résultats pour améliorer un autre modèle d'IA, sous réserve de ses exceptions
explicites. Elle comporte d'autres conditions de distribution et d'usage ;
certaines en-têtes de fichiers évoquent en outre une licence non commerciale.
Il faut obtenir une clarification et, si nécessaire, une autorisation distincte
du titulaire avant usage, distribution ou combinaison avec un autre modèle ;
ne pas présumer qu'un service hébergé lève ces restrictions.

Si les droits applicables sont confirmés, le pilote devra vérifier le contenu
réel du GLB et son import, plutôt que se fier à son extension : le code
examiné écrit d'abord OBJ et textures, puis utilise Blender pour convertir en
GLB ; cette conversion peut échouer. Le tenseur interne `mr` utilise le
canal rouge pour la métallicité et le vert pour la rugosité, tandis que le
glTF attendu par l'importeur utilise bleu pour métallicité et vert pour
rugosité. Tester le remappage et l'espace couleur sur des textures connues,
puis vérifier que le graphe `gltf_pbr` obtenu et ses textures restent
éditables et persistés. Ne pas entraîner ni améliorer un autre modèle avec
ces sorties en l'absence de droits explicites.

## Étude : blueprint NVIDIA et TRELLIS

Étude documentaire au 30 novembre 2026 du
[3D Object Generation Blueprint](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/tree/67d756888dc2c2ac41e3b7b3d15b3d716decd15e),
sans installation, téléchargement de poids ni inférence. Ce dépôt fournit
une application d'orchestration, pas un nouveau modèle image-vers-3D.

### Chaîne réellement utilisée

Le parcours principal est **description textuelle de scène → suggestions
d'objets → images générées → objets 3D → export vers Blender**. Le README
évoque Llama 3.1 8B, mais la
[configuration examinée](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/blob/67d756888dc2c2ac41e3b7b3d15b3d716decd15e/config.py)
utilise par défaut :

- `Qwen/Qwen3-4B` pour la planification textuelle ;
- [SANA Sprint](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/blob/67d756888dc2c2ac41e3b7b3d15b3d716decd15e/download_models.py)
  pour générer les images ;
- `microsoft/TRELLIS-image-large` pour passer de l'image à l'objet ;
- des backends natifs PyTorch activés, avec des alternatives NIM configurables.

Le [service TRELLIS natif](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/blob/67d756888dc2c2ac41e3b7b3d15b3d716decd15e/services/trellis_service.py)
accepte déjà un fichier image, appelle `pipeline.run(image, seed=1)`, puis
construit un GLB depuis les sorties maillage et gaussiennes. **Pour P36,
retenir ce chemin image-vers-objet, sans passer par Qwen ou SANA** : régénérer
l'image depuis une description pourrait remplacer les objets ou leurs détails
au lieu de reconstruire la référence sélectionnée. L'export est une collection
d'assets ; il ne démontre ni le placement dans la scène d'origine ni une
décomposition articulée.

### Géométrie, texture et MaterialX

Le [post-traitement livré](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/blob/67d756888dc2c2ac41e3b7b3d15b3d716decd15e/trellis_patch/utils/postprocessing_utils.py)
effectue simplification, réparation, dépliage UV et cuisson de l'apparence
depuis des vues synthétiques. Le service demande une texture de 1 024 pixels
et `simplify=0.95`, défini comme la proportion de faces à supprimer, pas à
conserver. L'exporteur applique une conversion Z-up vers Y-up et construit
un matériau glTF avec `baseColorTexture` et `roughnessFactor=1.0`.
Ce chemin **n'infère pas des cartes PBR séparées de rugosité et de métallicité**.
Le mot `PBRMaterial` désigne ici le conteneur d'export, pas une reconnaissance
physique démontrée. Les gaussiennes servent au bake ; le moteur peut recevoir
le maillage GLB sans nécessiter un nouveau renderer de splats.

Le GLB texturé correspond donc mieux à l'importeur actuel qu'un GLB à seules
couleurs par sommet. La compatibilité reste à tester : vérifier texture
incorporée, UV, espace couleur, échelle, normales, effet de la simplification
sur les parties fines et conservation du graphe
[`gltf_pbr`](../src/scene/gltf-materialx.ts) dans le projet.

Pour P37, conserver deux étapes distinctes :

1. Importer fidèlement la texture produite comme hypothèse d'apparence,
   avec sa provenance et les zones non observées explicitement signalées.
2. Soumettre au futur agent MaterialX le recadrage masqué original et,
   facultativement, l'atlas identifié comme généré. Proposer un graphe
   éditable et comparer sous éclairages contrôlés, en gardant la version
   initiale réversible. L'atlas n'est pas une vérité terrain et ne suffit
   pas à identifier la rugosité, le métal ou les ombres incorporées.

### Ressources et exploitation

Le [README](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/blob/67d756888dc2c2ac41e3b7b3d15b3d716decd15e/README.md)
annonce Windows 10/11, CUDA Toolkit 12.8, environ 50 Go de modèles et au
moins 48 Go de RAM recommandés. Les GPU listés sont RTX 5090, 5080, 4090,
4080 et RTX 6000 Ada. Les roues gsplat annoncées ciblent Ampere, Ada et
Blackwell. La T500 de 2 Go et les 32 Go de RAM observés sur ce poste ne
correspondent pas à cette configuration ; aucun repli CPU exploitable n'est
démontré par le service, qui utilise explicitement CUDA. La taille et les
besoins du seul chemin TRELLIS devront être mesurés séparément : on ne peut
pas lui attribuer les 50 Go de la pile complète.

Le temps annoncé « jusqu'à 45 s par objet sur RTX 5090 » n'est pas une mesure
sur notre corpus ni une garantie de bout en bout. Le post-traitement peut être
coûteux : le chemin examiné utilise notamment 100 vues de bake et jusqu'à
1 000 vues pour la réparation. Le déplacement des modèles inactifs vers le
CPU libère de la VRAM, sans faire tenir le modèle actif dans 2 Go.

Ne pas reprendre l'installation administrateur et le lancement de toute
l'application pour notre pilote. Préférer un environnement dédié et le seul
worker image-vers-GLB. Le service natif déclare un `timeout`, sans l'appliquer
autour de l'inférence synchrone ; sa vérification de disponibilité peut se
limiter aux imports. Notre adaptateur devra distinguer dépendances présentes,
poids disponibles et inférence réellement possible, appliquer un délai externe,
annuler le processus concerné et ne publier aucun résultat partiel comme succès.

### Versions, droits et décision

Le blueprint est sous Apache-2.0 ; le code
[TRELLIS](https://github.com/microsoft/TRELLIS/blob/main/LICENSE) et la
[carte des poids image-large](https://huggingface.co/microsoft/TRELLIS-image-large)
annoncent MIT. Cela ne couvre pas automatiquement tous les composants.
Le dépôt fournit des
[patches versionnés](https://github.com/NVIDIA-AI-Blueprints/3d-object-generation/blob/67d756888dc2c2ac41e3b7b3d15b3d716decd15e/trellis_patch/README.md)
pour remplacer certains chemins dépendant notamment du rasterizer Inria par
gsplat, ainsi qu'une alternative scipy à igraph. Examiner les fichiers et
dépendances effectivement installés plutôt que déduire leur licence de celle
de l'application ; ne pas assimiler l'alternative NIM à la pile native.
Le protocole doit fixer le commit TRELLIS, les patches et les révisions des
poids. Préparer les caches des dépendances, de DINOv2 et du détourage avant un
traitement hors ligne ; un chargement local ne garantit pas à lui seul
l'absence de téléchargements implicites.

**Décision proposée :** garder TripoSR comme candidat léger relatif et
TRELLIS avec le chemin d'export NVIDIA comme second candidat image-vers-GLB,
à évaluer sur une machine adaptée. Ne pas remplacer l'UI existante par le
blueprint complet. Pour les deux candidats, reprendre le même protocole :
masque validé pour chaque objet conservé, identité stable de sélection,
limites de calcul, comparaison forme/apparence, édition, sauvegarde et
réouverture. Aucun résultat de qualité ni de performance n'est encore établi
pour ce blueprint dans l'application.

## État de validation et limites

La validation de la scène, le refus des objets non sélectionnés, le contrôle
du consentement, le refus des accès locaux sans jeton et l'annulation ont été
testés avec un modèle simulé. Le parcours de sélection et les corrections
ont été testés dans le navigateur, et un script généré a été rendu sur GPU.

Un seul essai réel a été effectué avec l'accord explicite de l'utilisateur :
le rendu public [Fabric022 d'ambientCG](https://acg-media.struffelproductions.com/file/ambientCG-Web/media/thumbnail/2048-WEBP/Fabric022.webp),
ramené à 1 024 × 1 024 et composé sur fond gris, avec une sélection « tissu »
couvrant toute l'image. Le catalogue a confirmé le modèle vision
`gpt-5.6-luna`, fournisseur OpenAI ; l'analyse via l'agent a duré 6,5 s,
hors chargement du catalogue et rendu. L'image est un **rendu**, pas une
photographie. Le modèle a proposé une sphère et un matériau constant bleu,
avec une confiance moyenne, sans texture tissée. La proposition validée a
été reproduite dans [l'exemple éditable](../examples/scripts/p36-reconstruction.js)
et rendue localement sur GPU :

![Rendu de l'hypothèse issue de l'essai Fabric022](images/p36/p36-reconstruction.png)

Le résultat est visiblement trop clair et trop petit par rapport à la
référence. Après réduction de celle-ci en 256 × 256, l'écart RGB normalisé
est de 0,5471 et le RMSE sur moyennes de blocs 8 × 8 de 0,5431. Ces mesures
décrivent ce seul essai, fond compris ; elles ne valident pas les seuils
fixés pour le corpus synthétique. Le rendu local a aussi signalé une
ressource HTTP 404 en console sans empêcher l'export.

## Essais sur le corpus synthétique

Avec un nouvel accord, les trois rendus publics P30bis, P31 et P32 du
[corpus de l'étude](RECONSTRUCTION_STUDY.md#corpus-de-calibration-et-état-initial)
ont été transmis à Copilot sous forme de PNG masqués, avec des rectangles,
les noms « objet gauche », « objet centre », « objet droite » et « sol »
selon le cas, et l'instruction de reconstruction. Aucun script source n'a
été joint. Le sol est explicitement sélectionné ; son rectangle contient
aussi des pixels des objets. Les rectangles et propositions exacts figurent
dans les [données des essais](reconstruction-p36-pilot.json).

Douze analyses GPT-5.6 Luna et dix analyses GPT-6.2 Sol (OpenAI) ont été
effectuées. Les instructions ont été améliorées entre les quatre passes
Luna ; la première passe Sol utilise la même instruction que la dernière
passe Luna. Les neuf analyses Sol suivantes sur P31 et P32 utilisent une
instruction d'éclairage modéré. Les dix analyses Sol durent individuellement
de 35,7 à 62,9 s, hors catalogue et rendu ; coût et mémoire ne sont pas
mesurés. Une relance de rendu local a été nécessaire après un conflit de
cache Vite ; aucun nouvel appel au modèle n'a été effectué pour cette relance.

| Cas | Seuil RMSE blocs | Luna : 4 essais | Sol : tous les essais |
| --- | ---: | --- | --- |
| P30bis | 0,0891 | 0,0992 ; 0,1153 ; 0,1108 ; 0,1098 | 0,0753 |
| P31 | 0,0516 | 0,0858 ; 0,0842 ; 0,0873 ; 0,1198 | 0,0746 ; 0,0571 ; 0,0394 ; 0,0340 |
| P32 | 0,0658 | 0,1084 ; 0,0914 ; 0,1052 ; 0,1275 | 0,0823 ; 0,0844 ; 0,0861 ; 0,0620 ; 0,0575 |

Les meilleurs essais Sol franchissent le seuil d'image sur les trois cas,
mais ont été **choisis après plusieurs essais** et le prompt a été ajusté
sur ce corpus : ce ne sont ni des résultats indépendants ni une garantie
au premier essai. Les classes des objets de premier plan sont correctes
dans les 22 propositions (F1 1,0 avec appariement par sélection), mais les
rectangles fournissent déjà leur nombre et leur emplacement. Le tore était
à plat dans la première proposition Luna. Les matériaux des meilleurs
essais Sol de P31 et P32 échouent aux seuils : l'erreur de rugosité du cube
est respectivement 0,37 et 0,38, pour un maximum de 0,20 ; celle de couleur
du cube P32 est 0,227, pour un maximum de 0,20.

Les IoU des rectangles de sortie n'ont pas été annotées ni validées par un
annotateur indépendant ; le temps de bout en bout, le working set et la
mémoire GPU n'ont pas été mesurés. Un test GPU a vérifié l'ouverture dans
l'éditeur, l'application, la sauvegarde et la réouverture d'un projet pour
une proposition de test simulée, suivies d'un nouveau rendu. Le même parcours
a réussi pour la dernière proposition Sol de chacun des trois cas du corpus
(P30bis v5, P31 v8 et P32 v9), en renommant les identifiants de sélection
pour l'interface et sans nouvel appel au modèle. Ce test n'établit pas la
réouverture des autres propositions ni la qualité des photographies réelles.
La priorité 36 ne satisfait donc pas encore toutes les portes de l'étude.
Le prototype ne calcule pas automatiquement ces métriques dans son interface.

Pour régénérer localement les scripts des 22 propositions et mesurer les
classes, matériaux et RMSE, sans appel au modèle :

```powershell
$work = Join-Path $env:TEMP ('mx-p36-' + [guid]::NewGuid().ToString('N'))
node scripts\reconstruction-pilot.mjs generate "$work\scripts"
npm run script -- "$work\scripts" --out "$work\renders" --timeout 180000
node scripts\reconstruction-pilot.mjs report "$work\renders"
```

Le rapport vérifie les empreintes des références, signale les rendus dont
l'empreinte diffère des essais enregistrés et ne prétend pas mesurer l'IoU
ni les budgets. Le rendu peut varier selon le navigateur et le GPU. Les
meilleurs résultats de ce petit corpus synthétique ne démontrent pas la
généralisation aux photographies ou aux objets complexes.

Le runtime Copilot est lancé localement avec une liste d'outils vide, des
permissions refusées et sans instructions de dépôt ni contexte Git. Cela ne
constitue pas une sandbox du runtime. Une session temporaire est supprimée en
fin d'analyse ; une interruption brutale peut laisser des fichiers temporaires
locaux. Les engagements du fournisseur distant sur conservation et effacement
restent indépendants de ce nettoyage.
