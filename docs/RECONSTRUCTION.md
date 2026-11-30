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
   rectangles. Le menu « Masque à corriger » permet une gomme commune ou un
   masque indépendant pour chaque objet, y compris si les rectangles se
   chevauchent. Inspecter chaque masque ; la gomme active peut être
   réinitialisée avant l'analyse.
2. Charger le catalogue Copilot : cette opération nécessite une connexion et
   une authentification Copilot, mais ne transmet pas l'image. Choisir un
   modèle annoncé comme acceptant les images. Si la connexion, les droits ou
   le modèle sont indisponibles, le message d'erreur est affiché.
3. Revenir à « Ensemble des objets », vérifier le modèle, son fournisseur
   et l'aperçu masqué, puis donner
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
   mesurée. « Rejeter cette partie » enlève une seule primitive ; le rejet de
   la dernière partie signale explicitement l'objet comme non reconstruit.
   Retirer une sélection supprime aussi sa proposition.
5. Valider et comparer le rendu local avec l'image masquée. Les modifications
   sont conservées lors des relances. Le statut indique quand le rendu affiché
   ne correspond plus aux hypothèses. La référence non carrée est cadrée sans
   déformation dans le carré ; les bandes grises ne sont pas forcément le fond
   de la scène reconstruite. Télécharger le script ou l'ouvrir dans
   l'éditeur existant, puis l'appliquer et enregistrer le projet depuis
   l'application. Le script est construit par un générateur de confiance à
   partir des valeurs validées ; le code libre d'une réponse IA n'est jamais
   exécuté.
6. Facultativement, lancer « Affiner localement contre l'image ». Le moteur
   compare ses rendus aux seuls pixels conservés, sans requête Copilot ni
   accès aux annotations du corpus. Il ajuste couleurs, positions, échelles,
   rugosités, métallicités et intensité lumineuse par recherche bornée.
   Les matériaux exposés sont mis à jour sans reconstruire toute la scène
   lorsqu'aucune géométrie ne change. Limites : 128 évaluations ou 60 secondes
   vérifiées entre deux rendus ; un rendu déjà commencé se termine.
   Le meilleur candidat mesuré est conservé, pas simplement le dernier essai.
   L'arrêt ou une erreur conserve le JSON initial ; le rendu intermédiaire
   reste signalé comme non validé. « Annuler le dernier affinage » restaure
   la proposition initiale. Cette commande est désactivée après une nouvelle
   correction, un changement d'image ou de sélection pour ne pas les écraser.
   Une meilleure image ne prouve pas une meilleure estimation physique :
   rugosité, métal et éclairage peuvent se compenser.

La sélection utilise des rectangles et une gomme manuelle, **pas une
segmentation automatique par objet** : sans gommage précis de chaque masque, elle ne sépare
pas deux objets qui se chevauchent à l'intérieur d'un rectangle. Le modèle
reçoit tous les pixels encore visibles et peut mal identifier un objet. Le
contrôle de sortie interdit les identifiants non sélectionnés et le sol
implicite ; il ne peut pas prouver que la forme proposée correspond bien au
contenu de la sélection. Une nouvelle analyse nécessite de recharger l'image :
elle ne remplace jamais silencieusement les corrections. Le bouton d'arrêt
de comparaison et d'affinage est coopératif : l'opération du moteur en cours
se termine, sans lancer l'étape suivante ni autoriser un script concurrent.
La comparaison peut ensuite être relancée avec les corrections conservées.
L'analyse peut être annulée, sans garantie d'effacement d'une image déjà transmise.
Les parties d'un objet complexe restent des primitives indépendantes : ce
prototype ne crée ni squelette ni animation, et ses matériaux constants ne
reproduisent pas une texture photographique. Une image fixe ne permet pas
d'observer le mouvement. L'estimation de textures et l'articulation ou le
mouvement à partir de vues temporelles relèvent des priorités 37 et 38.

## Backend local TripoSR

Ce parcours est indépendant de Copilot : il ne demande pas de modèle vision
distant et ne transmet pas les images à un fournisseur. Le serveur lance
uniquement l'adaptateur Python du dépôt, avec des arguments fixes et des
chemins d'environnement configurés au démarrage, jamais du code généré.
L'environnement doit être préparé séparément ; les boutons ne téléchargent
ni dépendances ni poids. Il ne s'agit pas d'une sandbox réseau : les variables
hors ligne de Hugging Face et Transformers empêchent leurs téléchargements
automatiques, mais une isolation réseau effective reste une responsabilité
de l'environnement d'exécution.

### Préparer un environnement

Prévoir Python 3.10 ou plus récent dans un environnement dédié, le dépôt
TripoSR propre au commit `107cefdc244c39106fa830359024f6a2f1c78871`,
PyTorch et une extension `torchmcubes` compatible. Sur Windows, la
compilation de cette extension nécessite les outils C++ de Visual Studio.
Ne pas installer dans le Python global ni charger des poids de provenance
inconnue. Exemple CPU avec `uv`, depuis la racine du moteur, en adaptant les
chemins et en vérifiant les droits des dépendances :

```powershell
uv venv --python 3.11 C:\mx-triposr\env
uv pip install --python C:\mx-triposr\env\Scripts\python.exe torch==2.5.1 --index-url https://download.pytorch.org/whl/cpu
uv pip install --python C:\mx-triposr\env\Scripts\python.exe -r tools\triposr-requirements.txt
git clone https://github.com/VAST-AI-Research/TripoSR.git C:\mx-triposr\upstream
git -C C:\mx-triposr\upstream checkout --detach 107cefdc244c39106fa830359024f6a2f1c78871
```

Compiler ensuite `torchmcubes` au commit
`bc36b08c62c5931e1dfc666581b3a8589278647f`, avec le même interpréteur et
PyTorch déjà installé. Dans un terminal développeur x64 Visual Studio :

```powershell
$env:DISTUTILS_USE_SDK = '1'
$env:PYTHONUTF8 = '1'
$env:MAX_JOBS = '2'
uv pip install --python C:\mx-triposr\env\Scripts\python.exe --no-build-isolation 'git+https://github.com/tatsy/torchmcubes.git@bc36b08c62c5931e1dfc666581b3a8589278647f'
```

Préparer explicitement `config.yaml` et `model.ckpt` depuis
[`stabilityai/TripoSR`, révision `5b521936b01fbe1890f6f9baed0254ab6351c04a`](https://huggingface.co/stabilityai/TripoSR/tree/5b521936b01fbe1890f6f9baed0254ab6351c04a)
dans `C:\mx-triposr\model`. Le checkpoint annoncé par le dépôt pèse
1 677 246 742 octets et son SHA-256 est
`429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee`.
Le worker vérifie l'empreinte configurée avant chargement et utilise
`torch.load(..., weights_only=True, mmap=True)` avec affectation des tenseurs
au modèle, sans seconde copie complète du checkpoint. Il vérifie aussi les classes de la
configuration et conserve son empreinte dans le GLB.

Pendant cette préparation réseau, mettre en cache la seule configuration
`facebook/dino-vitb16/config.json`, requise par le code TripoSR même si tous
les poids utiles sont dans le checkpoint :

```powershell
$env:HF_HOME = 'C:\mx-triposr\hf-cache'
& C:\mx-triposr\env\Scripts\python.exe -c "from huggingface_hub import hf_hub_download; print(hf_hub_download('facebook/dino-vitb16', filename='config.json'))"
```

Ne pas effacer ce cache avant l'inférence. La préparation observée résout la
révision DINO `f205d5d8e640a89a2b8ef0369670dfc37cc07fc2` ; conserver ce
cache avec le protocole de mesure. Cette étape ne télécharge pas les poids
complets de DINO et ne transmet aucune image de reconstruction.

### Lancer et utiliser

Dans le terminal qui démarre le serveur :

```powershell
$env:MX_TRIPOSR_PYTHON = 'C:\mx-triposr\env\Scripts\python.exe'
$env:MX_TRIPOSR_ROOT = 'C:\mx-triposr\upstream'
$env:MX_TRIPOSR_MODEL = 'C:\mx-triposr\model'
$env:MX_TRIPOSR_WEIGHTS_SHA256 = '429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee'
$env:MX_TRIPOSR_DEVICE = 'cpu'
$env:HF_HOME = 'C:\mx-triposr\hf-cache'
npm run reconstruct
```

Le choix `cuda:0` est explicite et exige une installation CUDA/PyTorch
adaptée : le worker ne bascule pas silencieusement vers le CPU. Un diagnostic
positif indique seulement que les chemins, le commit et les dépendances
Python sont présents ; il ne garantit ni l'import effectif de toutes les
extensions, ni OpenGL, ni la capacité mémoire, ni la qualité d'une inférence.
Pour essayer une géométrie plus grossière sur CPU, définir explicitement
`$env:MX_TRIPOSR_MC_RESOLUTION = '64'` avant de lancer le serveur ; les valeurs
autorisées sont 64, 128 (défaut) et 256. Le diagnostic et les métadonnées du
GLB indiquent le choix. Il ne s'agit pas d'une réduction automatique de
qualité après un dépassement : chaque essai garde sa résolution annoncée et
les mêmes critères de validation.

1. Charger l'image et tracer seulement les objets à garder. Inspecter et
   gommer chaque masque, puis confirmer cette inspection avec la case dédiée
   au parcours local, distincte du consentement d'envoi Copilot.
2. Lancer « Reconstruire les maillages localement ». Le navigateur prépare
   pour chaque sélection un PNG RGBA de 512 × 512, sans étirement, avec une
   marge de 15 % sur le plus grand côté. Le fond exclu est transparent ;
   le worker compose ce masque sur gris sans lancer `rembg`.
3. Suivre la phase, le nombre d'objets terminés et le temps écoulé.
   L'annulation arrête le processus de cette tâche ; une erreur ou une
   annulation ne remplace pas un GLB précédent encore disponible.
4. Télécharger le vrai GLB texturé ou l'ouvrir dans le moteur affiché. Le
   serveur vérifie la structure binaire, les identités sélectionnées et la
   présence d'UV et de textures incorporées avant de publier le résultat.
5. Modifier les objets et graphes MaterialX dans les outils existants, puis
   enregistrer un projet. Les GLB locaux et leurs textures sont incorporés
   dans le `.mxproject` v2 ; le script de primitives n'est pas remplacé par
   une prétendue description paramétrique du maillage.

Le mode initial utilise une grille d'extraction de 128, une texture de 512
pixels et des chunks de 2 048. Le JIT Numba est désactivé dans ce seul worker :
TripoSR importe `rembg/pymatting`, mais leur détourage et leurs noyaux Numba
ne sont jamais appelés avec nos masques explicites. Cela évite de compiler
ces noyaux inutilisés au démarrage sans modifier les calculs PyTorch du modèle.
La tâche complète est limitée à 180 s, les
recadrages à 8 Mio cumulés et le GLB à 64 Mio. Les fichiers de travail sont
isolés dans un sous-dossier temporaire propre puis nettoyés ; le résultat
validé reste en mémoire jusqu'à une nouvelle tâche ou l'arrêt du serveur.
Il faut le télécharger ou enregistrer le projet pour le conserver.

**Limites importantes :** ce parcours reconstruit des objets isolés,
présentés côte à côte, pas leur pose, leur échelle métrique ni leur caméra
dans la photographie. La conversion Z-up vers Y-up et la normalisation de
taille sont appliquées à l'import de l'atlas ; l'orientation fine reste à
corriger. La cuisson produit un atlas couleur, pas des propriétés PBR
estimées. Les objets complexes restent des maillages statiques non articulés.
Les seuils du pilote, notamment le budget RAM et la fidélité des matériaux,
ne sont pas validés par la seule réussite technique d'un export GLB.

### Essai technique réalisé

Essai local du 30 novembre 2026, sans soumission d'image à Copilot ni à un
autre service d'inférence : sphère du rendu synthétique P31, recadrée avec
un masque elliptique manuel. Python 3.11.15, PyTorch 2.5.1 CPU, modèle et
code aux révisions indiquées ci-dessus :

| Mesure | Résultat |
| --- | --- |
| Extraction / atlas | 64³ / 512 × 512 |
| Tâche backend complète, contrôle de l'environnement et nettoyage inclus | 140,063 s |
| Working sets du lanceur Node et de ses descendants, pic échantillonné | 2 295,98 Mio, 99 sondages |
| GLB produit | 1 061 324 octets, un maillage identifié `sphere`, UV et PNG incorporé |
| Provenance dans `scenes[0].extras.reconstruction` | code, poids, configuration, empreinte du recadrage, versions et paramètres |
| Import, rendu GPU et projet portable | vérifiés sur le résultat réel, puis réouverture et nouveau rendu dans un contexte navigateur distinct |

La mesure mémoire est une somme de working sets, susceptible de compter
des pages partagées et de manquer des pics entre sondages ; elle exclut le
navigateur. La mémoire GPU n'est pas mesurée : le modèle tourne sur CPU,
mais OpenGL sert au bake. Le temps ci-dessus exclut la sélection dans l'UI,
l'import, le rendu du moteur et la sauvegarde. Ces chiffres **ne valident
donc pas le budget de bout en bout de P35/P36**.

Un essai précédent en 128³ a atteint la cuisson mais dépassé 180 s ; il a été
annulé sans publier de résultat partiel. Le mode 64³ est un essai explicitement
distinct, pas un changement des seuils ni une preuve de qualité équivalente.
Le rendu réel conserve des défauts d'apparence visibles, notamment une couleur
trop claire et des artefacts ; la réussite technique ne vaut pas validation
de fidélité. Ni les IoU annotées, ni les seuils de matériaux, ni la
généralisation à de nouvelles photographies ne sont démontrés par cet essai.

Tests ciblés : contrats Node, préparation et vrai export GLB Python,
conversion glTF/MaterialX, masques chevauchants et annulation dans le navigateur.
Le test GPU couvre un GLB multi-objets synthétique et accepte aussi le chemin
du résultat réel, sans relancer d'inférence :

```powershell
node --test scripts\reconstruction-api.test.mjs scripts\reconstruction-agent.test.mjs scripts\reconstruction-scene.test.mjs scripts\reconstruction-mesh.test.mjs scripts\reconstruction-fit.test.mjs scripts\reconstruction-evaluation.test.mjs
& C:\mx-triposr\env\Scripts\python.exe -B scripts\reconstruction-triposr.test.py
npx playwright test 'reconstruction\.spec\.ts|reconstruction-mesh\.spec\.ts|reconstruction-fit\.spec\.ts' --project=chromium
$env:MX_RUN_RECONSTRUCTION_GPU = '1'
$env:MX_RECONSTRUCTION_GLB = 'C:\chemin\resultat-reel.glb'
npx playwright test 'reconstruction-gpu\.spec\.ts' --project=chromium
```

## Étude : TripoSR et Hunyuan3D-2.1 puis reconnaissance MaterialX

Étude de code initiale au 30 novembre 2026, antérieure au backend local
décrit ci-dessus. Ses observations amont et son protocole restent la base de
comparaison ; l'agent d'estimation MaterialX décrit ci-dessous n'existe pas
encore. Le prototype Copilot actuel propose des valeurs constantes, pas un
graphe inféré. La conversion glTF vers MaterialX du parcours local importe
un matériau texturé : elle n'est pas cette estimation par agent.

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
   rectangle dans l'image d'origine. Les masques manuels par objet sont
   désormais inspectables et corrigeables ; leur précision reste à vérifier
   pour les objets superposés. Préparer pour chaque objet une image carrée centrée,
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

### Préparation locale Hunyuan3D-2.1

Un mode **préparation uniquement** permet de repérer une copie locale de
Hunyuan sans importer son code, lancer son serveur API ni charger ses poids.
Ce n'est pas encore un adaptateur d'inférence Shape/Paint : aucun GLB Hunyuan
n'est produit et aucun résultat de reconstruction n'est revendiqué.
Les conditions d'utilisation citées ci-dessus ne sont pas levées par la
présence d'une copie locale.

Dans `.env.local` à la racine du moteur (ignoré par Git) :

```dotenv
MX_RECONSTRUCTION_MESH_BACKEND=hunyuan3d21
MX_HUNYUAN_ROOT='D:\Hunyuan3D-2.1'
```

Le serveur `npm run reconstruct` charge les variables `MX_` depuis les
fichiers d'environnement Vite de développement ; celles du terminal restent
prioritaires. Redémarrer ce serveur après modification, puis ouvrir sa
nouvelle adresse complète avec jeton. Dans la rubrique « Alternative locale »,
cliquer « Vérifier le backend local ». Ce bouton ne soumet aucune image.

Le diagnostic lit et calcule les empreintes de cinq sources et configurations,
repère les fichiers de licence et le poids RealESRGAN attendu, et interroge
`nvidia-smi`. Il accepte une archive sans métadonnées Git. Facultativement,
`MX_HUNYUAN_PYTHON` peut désigner le chemin absolu d'un Python **déjà installé** :
le diagnostic utilise uniquement la bibliothèque standard pour relever sa
version et repérer les modules, sans les importer. Il n'installe rien et ne
réutilise pas implicitement l'environnement TripoSR.

La réponse distingue sources repérées, modules absents, échecs du diagnostic
et capacité mémoire GPU. Une présence de modules ne prouve ni le fonctionnement
de CUDA ni celui des extensions natives. Les poids Shape/Paint/DINO ne sont
pas vérifiés et les disques ne sont pas parcourus pour les rechercher.
`ready` et `inferenceEnabled` restent explicitement à `false`, même avec un
gros GPU. L'interface désactive la reconstruction après ce diagnostic ;
le serveur refuse également tout démarrage direct, sans tâche ni repli
silencieux vers TripoSR.

Sur l'installation fournie, les sources sont présentes, mais aucun Python
Hunyuan dédié n'est configuré. La T500 de 2 048 Mio reste très inférieure aux
besoins annoncés. Aucun modèle n'a été téléchargé, aucune dépendance installée
et aucune inférence Hunyuan n'a été exécutée.
L'activation future exige un environnement GPU adapté, les poids et versions
vérifiés, les droits applicables, puis un véritable worker hors ligne borné
et annulable et des tests d'export PBR/import/persistance. Le serveur
`api_server.py` local n'est pas lancé : ses garanties d'annulation et d'échec
ne correspondent pas au contrat de l'outil.

Pour retrouver le backend TripoSR existant sans modifier le fichier local :

```powershell
$env:MX_RECONSTRUCTION_MESH_BACKEND = 'triposr'
npm run reconstruct
```

Ses variables `MX_TRIPOSR_*` restent nécessaires. Sans sélection de backend
dans les fichiers d'environnement ni dans le terminal, TripoSR reste le défaut.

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

Un premier essai réel a été effectué avec l'accord explicite de l'utilisateur :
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
annotateur indépendant dans ces essais initiaux ; le temps de bout en bout, le working set et la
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

### Affinage local et qualification séparée

Les dernières propositions enregistrées (P30bis v5, P31 v8, P32 v9) ont
ensuite été affinées localement, sans nouvel envoi d'image. L'algorithme
reçoit uniquement proposition, sélections et pixels ; les valeurs
`truth` sont utilisées après coup par un autre module d'évaluation.
Il n'effectue ni recalage ni recadrage des images de comparaison.
Ces essais restent une **calibration sur le corpus déjà utilisé**, pas une
évaluation indépendante. Les scènes exactes, paramètres de recherche,
empreintes des sources et résultats sont archivés dans
[reconstruction-p36-local.json](reconstruction-p36-local.json).

| Cas | Évaluations | RMSE blocs après affinage / seuil | F1 | IoU indicatives des objets | Écart maximal de rugosité / seuil |
| --- | ---: | --- | ---: | --- | --- |
| P30bis | 62 | 0,0711 / 0,0891 | 1,0 | 0,858 ; 0,834 ; 0,779 | **0,38 / 0,20 : échec** |
| P31 | 65 | 0,0306 / 0,0516 | 1,0 | 0,941 ; 0,834 | **0,75 / 0,20 : échec** |
| P32 | 81 | 0,0395 / 0,0658 | 1,0 | 0,708 ; 0,886 | 0,02 / 0,20 |

Toutes les MAE `base_color` sont inférieures à 0,20 sur ces objets ; cela
ne compense pas les échecs de rugosité. L'affinage a même aggravé certaines
estimations physiques tout en améliorant l'image : la sphère P30bis passe
à 0,63 et le cube P31 à 1,00 de rugosité. Ne pas remplacer ces résultats par
les valeurs connues des scènes sources pour faire réussir le test.

Les rectangles candidats proviennent de rendus raster émissifs : objet
mesuré rouge, autres objets verts, même caméra et géométrie. Le test des
pixels dominants rouges exclut le fond blanc/gris et tient compte des
occlusions entre ces primitives opaques. Les références restent les
rectangles de sélection indicatifs. **Aucune validation humaine n'est
revendiquée** ; le critère de position reste `null` tant que les rectangles
n'ont pas été revus, même si les IoU indicatives dépassent 0,50.

Le parcours local, ouverture de page et rendu final inclus, a pris
96,70 s, 73,63 s et 70,20 s respectivement pendant la validation de
développement. Les analyses distantes historiques ont duré séparément
52,632 s, 37,160 s et 46,479 s. Ce rejeu ne mesure ni une nouvelle analyse
distante ni la sélection, la sauvegarde et le working set complet ;
additionner ces durées **ne valide pas** les budgets de 180 s / 3 072 Mio.
Les rendus de silhouettes et la qualification sont chronométrés séparément.

Pour refaire l'affinage et ses mesures, sans appel IA, puis vérifier le
rapport à partir des fichiers exacts sans régénérer les images à annoter :

```powershell
node scripts\reconstruction-pilot.mjs refine C:\mx-p36-local
node scripts\reconstruction-pilot.mjs report-refined C:\mx-p36-local
```

`refine` écrit les scènes, scripts, images, silhouettes et qualifications.
`qualify` réexécute seulement les rendus et silhouettes à partir des scènes
affinées présentes dans le dossier. `report-refined` est entièrement hors
ligne, vérifie les empreintes des scènes, références et captures puis
recalcule les critères. `snapshot` archive ces résultats vérifiés dans
`docs/reconstruction-p36-local.json`. Le budget temporel peut arrêter la
recherche à un nombre d'évaluations différent selon le poste ; conserver
le JSON produit pour rejouer exactement une scène.

La revue facultative utilise `annotations.json`, version 1, avec un objet
`cases`. Chaque cas revu fournit `reviewed: true`, les empreintes
`referenceSha256` et `renderSha256` du rapport, ainsi que les dictionnaires
`reference` et `rendered` de rectangles normalisés `[x, y, largeur, hauteur]`
par identifiant d'objet. Un objet candidat invisible est `null`.
Seul un annotateur ayant réellement inspecté les images doit confirmer la
revue ; une annotation incomplète ou périmée est refusée.
Utiliser ensuite `report-refined`, qui ne modifie pas les captures.

Une mesure facultative par cas, `<cas>-measurements.json`, doit déclarer
`protocol: "node-descendant-working-sets-v1"`, `liveEndToEnd: true`,
`includesBrowser: true`, `endToEndMs`, `sampledWorkingSetPeakMiB` et `samples`.
Ces valeurs doivent venir du protocole de l'étude, sur la même machine,
avec mémoire GPU mesurée lorsqu'un outil fiable existe et limites annoncées.
Un rejeu ou une mesure backend seule ne doit jamais être déclaré de bout
en bout. L'absence de mesure complète laisse le critère de budget à `null`.

Les tests ciblés couvrent désormais 23 contrats Node, six parcours
navigateur (dont affinage réversible et arrêt/relance) et six parcours GPU
avec le GLB réel préparé. La vérification TypeScript et le rendu de
l'[exemple éditable P36](../examples/scripts/p36-reconstruction-editable.js),
automatiquement proposé dans le menu Scripts, ont réussi :

![Proposition P32 après affinage local, paramètres encore hypothétiques](images/p36/p36-reconstruction-editable.png)

**Décision : P36 reste ouverte.** L'implémentation et les tests fonctionnels
ne suffisent pas à franchir les portes de qualité : matériaux P30bis/P31
en échec, rectangles non revus, budgets complets non mesurés. L'exécution
TRELLIS sur un poste adapté et la qualification sur de nouvelles références
ne sont pas démontrées ; aucune généralisation n'est revendiquée.

Le runtime Copilot est lancé localement avec une liste d'outils vide, des
permissions refusées et sans instructions de dépôt ni contexte Git. Cela ne
constitue pas une sandbox du runtime. Une session temporaire est supprimée en
fin d'analyse ; une interruption brutale peut laisser des fichiers temporaires
locaux. Les engagements du fournisseur distant sur conservation et effacement
restent indépendants de ce nettoyage.
