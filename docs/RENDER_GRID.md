# Grille de rendu

Le viewer coordonne plusieurs serveurs GPU de [rendu distant](REMOTE_RENDER.md).
Chaque serveur calcule une plage indépendante d'échantillons de la même image.
Les contributions flottantes **HDR linéaires**, fond compris, sont pondérées
par leur nombre d'échantillons ; exposition, tone mapping et conversion sRGB
s'appliquent une seule fois après assemblage. Les réessais conservent les mêmes
indices aléatoires et un lot n'est jamais compté deux fois.

## Installer un serveur (Windows ou Linux)

Pour démarrer automatiquement sous Windows sans session utilisateur, utiliser
le [mode service Windows](WINDOWS_RENDER_SERVICE.md) après préparation du worker.
Un service peut être installé par GPU/port ; le service du tunnel est indépendant.

Prérequis : Node.js ≥ 20, npm, pilotes GPU compatibles WebGPU et, au choix, le
[paquet serveur sans code source](#paquet-serveur-sans-code-source) (recommandé)
ou une copie du dépôt. Dans ce second cas, copier sur chaque machine **le même
dossier `dist` complet**, produit par
`npm run build:static` sur la machine de préparation. Ne pas reconstruire
indépendamment les ressources sur chaque serveur : leur empreinte doit être
identique. Le script installe les dépendances Node manquantes et Chromium
si nécessaire ; il n'installe pas les pilotes GPU.
Avec un build utilisant les packs Azure, conserver `dist/scene-assets.json` :
les ressources de ce pack sont téléchargées à la demande et mises en cache
sur chaque machine, sans copier les textures ni les maillages dans `dist/`.

### Paquet serveur sans code source

Chaque déploiement GitHub Pages publie aussi l'artifact `render-server`
(conservé 30 jours), construit par `npm run package:render-server` à partir du
`dist` déployé. Il contient uniquement ce `dist`, les scripts du serveur, du
worker de grille et du service Windows, et un `package.json` dont la seule
dépendance est Playwright. Les sources de l'application et ses dépendances de
développement n'y figurent pas ; les scènes du pack Azure sont téléchargées à la
demande. Tous les serveurs qui prennent l'artifact du même déploiement ont la
même empreinte, identique au viewer publié.

Sur chaque serveur (`gh auth login` préalable ; prendre le même run partout) :

```powershell
$run = (gh run list -R rvaquette/materialx-webgpu-engine --workflow pages.yml -L 1 --json databaseId | ConvertFrom-Json)[0].databaseId
gh run download $run -R rvaquette/materialx-webgpu-engine -n render-server -D materialx-render-server
cd materialx-render-server
node scripts/install-render-grid.mjs --url https://render.example.com/
```

Les commandes suivantes s'exécutent depuis ce dossier, comme depuis le dépôt.
Après un nouveau déploiement, télécharger le nouveau paquet dans un autre
dossier sur tous les serveurs, puis réinstaller les workers.

### Installation

Depuis le dépôt ou le dossier du paquet :

```powershell
node scripts/install-render-grid.mjs --url https://render.example.com/
```

La même commande fonctionne sous Linux. Options facultatives :
`--port 8787`, `--origin https://rvaquette.github.io`, `--dist dist`, `--out dossier`.
`--asset-base-url` (ou `MX_REMOTE_ASSET_BASE_URL` à l'installation) configure
le pack Azure pour un build qui ne le déclare pas déjà ; `--asset-cache dossier`
choisit le cache disque hors de `dist/`. Ces options sont enregistrées dans
`worker.json` et transmises au serveur par le lanceur.
`--gpu high-performance|low-power|default` choisit la préférence GPU.
Sous Windows, `--adapter-luid haut,bas` sélectionne directement un adaptateur
DXGI si Chrome ignore la préférence ; les identifiants LUID sont propres à la
session Windows et doivent être revérifiés après redémarrage. Le mode
`low-power` de la grille exige un adaptateur intégré, sans substitution silencieuse.
Pour un viewer de développement, utiliser `--origin http://localhost:5173`.
Pour tester sur une seule machine, `--url http://localhost:8787/` est accepté.

L'installation crée, hors du dépôt, un dossier privé
`%LOCALAPPDATA%\materialx-render-grid\8787` sous Windows ou
`~/.config/materialx-render-grid/8787` sous Linux :

- `worker.json` : configuration et jeton aléatoire ;
- `start-render-grid.ps1` / `start-render-grid.sh` : lancement du serveur ;
- `connection.json` : connexion à importer dans le viewer, **avec un secret**.

Le dossier est réservé à l'utilisateur courant (ACL Windows, mode 0700 Linux).
Ne pas publier ni committer ces fichiers. Le script vérifie localement
l'authentification, l'adaptateur WebGPU et l'empreinte du build, puis arrête le
serveur de contrôle. Un échec est explicite ; la configuration reste disponible
pour diagnostic et lancement manuel, sans fichier de connexion annoncé comme
validé.

Démarrer ensuite le lanceur correspondant. Sous Windows :

```powershell
& "$env:LOCALAPPDATA\materialx-render-grid\8787\start-render-grid.ps1"
```

Sous Linux :

```sh
~/.config/materialx-render-grid/8787/start-render-grid.sh
```

Si Chromium réclame des bibliothèques système Linux, installer les dépendances
Playwright avec `npx playwright install-deps chromium` selon les droits et les
règles de la machine, puis relancer. Le script n'élève pas automatiquement les
privilèges, n'ouvre pas le pare-feu et n'installe pas de service au démarrage.
Les chemins du dépôt, de Node, de Chromium et de `dist` doivent rester valides.

Le serveur écoute uniquement sur `127.0.0.1`. Configurer séparément un tunnel ou
proxy HTTPS vers ce port, suivant [REMOTE_RENDER.md](REMOTE_RENDER.md).
La vérification de l'installation ne valide pas l'URL publique : le viewer la
teste avec authentification avant de distribuer les lots. Avec Cloudflare
Access, ouvrir l'URL de chaque serveur pour se connecter ; toutes les protections
Access configurées restent exigées en plus du jeton.

Pour une installation manuelle existante :

```powershell
npm run render:remote -- --grid-worker
```

## Worker Android (GPU d'un téléphone)

Un téléphone ne fait pas tourner de serveur Node : le serveur de la grille
s'exécute sur le PC auquel le téléphone est relié en USB, et fait calculer chaque
lot par Chrome sur le téléphone. Il sert le même `dist` à l'appareil par
`adb reverse` et pilote un onglet par le protocole DevTools. Toutes les requêtes
de cet onglet passent par le même routage que celles d'un worker PC : seul le
`dist` local et les ressources du pack Azure configuré (téléchargées et mises en
cache sur le PC) sont accessibles ; toute autre requête est bloquée. Le worker
vérifie le GPU du téléphone (calcul et relecture WebGPU) et annonce la même
empreinte de build que les autres serveurs.

Prérequis : options développeur et débogage USB activés, appareil autorisé
(`adb devices`), Chrome Android avec WebGPU, écran déverrouillé pendant le rendu.
`adb` est cherché dans `MX_ADB` (défaut `D:\platform-tools\adb.exe`).

```powershell
node scripts/install-render-grid.mjs --url https://render-mobile.example/ --port 8788 --android
```

`--device série` choisit l'appareil lorsque plusieurs sont branchés. Pour une
installation manuelle : `npm run render:remote -- --grid-worker --android --port 8788`.
Un worker Android par téléphone et par port ; il s'ajoute à la liste des
connexions comme n'importe quel serveur. `--headed`, `--adapter-luid` et
`--gpu low-power` ne s'appliquent pas.

La taille d'image accepte toute valeur de 1 à 2048 pixels par axe, dans la limite
de texture du GPU (`maxTextureDimension2D`) ; un GPU qui ne peut pas la tenir
refuse le lot explicitement et la grille le réattribue. Le path tracer adapte
la taille de ses soumissions aux GPU mobiles pour éviter les pertes de
périphérique ; une perte de périphérique ou un onglet gelé fait échouer le lot,
qui est lui aussi réattribué.

## Lancer depuis le viewer

1. Ouvrir **Script → Scripts → Priorité 39** pour charger la scène d'exemple.
2. Ouvrir **View → Settings → Remote**, puis cocher **Grille de rendu**.
3. Importer les fichiers `connection.json` des machines, ou saisir la liste :
   `[{"url":"https://render-a.example/","token":"…"},{"url":"https://render-b.example/","token":"…"}]`.
   La liste est conservée dans le stockage local du navigateur, comme les
   connexions de rendu distant ; utiliser un profil de confiance.
4. Choisir résolution (`512x512`), budget (`64` spp) et taille des lots (`16` spp),
   puis ouvrir **Remote render and grid** et lancer avec le bouton nuage dans
   le panneau Remote. Un seul serveur est aussi accepté pour
   comparaison ou dépannage ; les machines indisponibles sont signalées.

Le panneau et la vue Tâches affichent l'état de chaque serveur et le nombre de
spp validés. À la fin, la vue montre l'image assemblée et lance le téléchargement
de `grid-render.png`. Un rendu incomplet n'est jamais déclaré terminé.

**Pause / Reprendre** suspend l'attribution des nouveaux lots et demande aux
serveurs actifs de suspendre le script ou la capture entre soumissions GPU.
Une soumission déjà lancée finit d'abord. Les erreurs de commande sont visibles.
**Arrêter** ferme les flux et annule les travaux actifs.

En cas de panne, le lot non confirmé est réattribué à un autre serveur disponible ;
le serveur défaillant est écarté pour cette exécution. Si tous échouent, corriger
les connexions et relancer avec **Reprendre les lots sauvegardés**.
Les lots confirmés sont conservés dans IndexedDB, sans jetons, et réutilisables
après rechargement du viewer. Garder le même script, build, résolution, budget et
taille des lots ; toute modification crée un autre rendu. Sans la case de
reprise, les lots de cette configuration sont recalculés.
Le stockage doit être disponible et avoir assez d'espace ; son échec arrête
explicitement la grille. Effacer les données du site efface les points de reprise.

## Contrat et limites

- Path tracer MaterialX (`render.backend = "pathtracing"`), vue `beauty`,
  scène statique à un instant fixé. Raster, Disney, vidéo, flou de mouvement
  et shaders image ne sont pas pris en charge par la grille.
- Le script **prépare la scène** ; ne pas appeler `render()`, `capture()`,
  `converge()`, `save()` ou `video()`. Ces opérations sont refusées.
  L'exemple reste exécutable localement : le rendu interactif apparaît après
  construction de la scène.
- Le script est transmis explicitement à chaque serveur sélectionné. Les
  ressources référencées doivent être dans le `dist` identique de chaque
  machine ou dans le même pack Azure explicitement configuré. Le
  [téléchargement avec cache](REMOTE_RENDER.md#ressources-azure-et-cache-local)
  autorise les textures, OBJ, GLB et leurs dépendances sous ce pack uniquement.
  Aucune lecture arbitraire de fichiers locaux, aucun accès réseau général ni
  transfert automatique de projets non pris en charge.
- Le serveur calcule une empreinte SHA-256 du build et de ses ressources au
  démarrage ; ne pas modifier `dist` pendant son exécution. Redémarrer après
  remplacement. La base du pack Azure participe également à l'empreinte :
  utiliser une URL versionnée immuable. Le client exige le protocole 1 et des empreintes identiques.
  Une empreinte de la scène exportée, de la caméra, du temps et des réglages
  détecte également les préparations divergentes avant assemblage.
  Éviter les scripts dépendant de l'heure ou d'un aléatoire non fixé.
- Entre 1 et 16 connexions uniques ; dimensions 1–2048 par axe ;
  budget 1–4096 spp ; lots 1–256 spp. Chaque serveur traite un lot à la fois
  et garde ses limites de file, durée et pause du rendu distant.
- Les contributions RGBA float32 circulent en base64 par SSE. Les lots
  trop petits multiplient chargement, compilation et transferts ; préférer
  plusieurs lots substantiels par serveur. L'assemblage et la conservation
  se font sur le navigateur coordinateur. À 2048², un lot représente 64 Mio
  avant base64, et l'accumulateur RGB float64 96 Mio.
- Le débruitage interactif et l'échantillonnage adaptatif ne sont pas appliqués
  aux contributions ; tous les pixels reçoivent le budget exact. Les différences
  numériques entre GPU restent possibles.

## Validation

Tests unitaires : pondération HDR de lots inégaux, doublons, chevauchements,
données invalides, builds divergents, déconnexion avant confirmation,
réattribution tardive, annulation et reprise des lots persistés.

```powershell
npx vitest run tests/render-grid.test.ts tests/remote-render.test.ts
node --test scripts/render-grid-protocol.test.mjs scripts/remote-render-auth.test.mjs
```

Pour utiliser deux GPU locaux comme deux serveurs indépendants :

```powershell
npm run test:grid -- --size 128 --samples 8 --high-adapter-luid <haut,bas> --low-adapter-luid <haut,bas>
```

Les options LUID sont facultatives lorsque Chrome choisit déjà deux GPU
distincts. Le test vérifie les adaptateurs annoncés **et réellement utilisés**,
compare l'assemblage HDR au même budget sur un GPU (RMSE relative < 2 %), lance
le rendu depuis l'UI, vérifie pause/reprise, annulation sans image finale et
reprise sans nouveaux lots, puis interrompt un serveur et exige la récupération
par l'autre. Il écrit l'image et les
mesures dans `docs/images/p39` (`--out` permet de choisir un autre dossier).
Les temps comprennent chargement, compilation et transfert ; ce petit cas
de contrôle n'est pas un benchmark de débit sur de gros rendus.

Validation effectuée sous Windows avec **NVIDIA T500 et Intel Iris Xe** :
deux processus serveur indépendants ont réellement rendu sur deux GPU distincts.
À 128×128 et 8 spp, l'erreur HDR relative est **0,0100 %** (seuil : 2 %).
Pause/reprise des deux serveurs, annulation, reprise des lots sauvegardés sans
nouveau travail et récupération après arrêt du serveur Intel ont réussi.
Le build statique, 200 tests Vitest ciblés et 7 tests Node ont également réussi ;
l'installation Windows a passé son contrôle authentifié.

Temps mesurés : **37,85 s** distribuées contre **29,66 s** sur NVIDIA seul
(ratio 0,784 ; aucun gain sur ce petit cas), et **44,15 s** depuis l'UI,
avec pause/reprise, assemblage et préparation du téléchargement.
Les [mesures brutes](images/p39/validation.json) sont reproductibles avec la
commande ci-dessus ; ce résultat ne démontre pas une accélération.

![Image assemblée depuis les deux GPU](images/p39/p39-grille-rendu.png)

Validation PC + mobile : un worker NVIDIA T500 (port 8787) et un worker Android
**Samsung Galaxy Z Flip5 (SM-F731B, Qualcomm Adreno 7xx, Chrome 158)** relié en
USB (port 8788) ont rendu chacun 16 des 32 spp de la scène p39 à 256×256. Les
deux GPU ont été vérifiés comme matériels et réellement utilisés, avec la même
empreinte de build et de scène. L'image assemblée diffère de **0,004 %** (erreur
HDR relative) du rendu des mêmes 32 spp sur le PC seul. Temps du lot : 32,7 s
sur le PC (compilation comprise) et 13,4 s sur le téléphone, contre 28,7 s pour
les 32 spp sur le PC seul : sur ce petit cas, la distribution ne fait pas encore
gagner de temps.

![Image assemblée depuis le PC et le téléphone](images/p39/p39-grille-pc-mobile.png)

Deux machines physiques sur réseau, le proxy HTTPS public et l'exécution Linux
n'ont pas été testés dans cet environnement. Ces validations d'exploitation
restent à effectuer ; le test bi-GPU local ne les remplace pas.
