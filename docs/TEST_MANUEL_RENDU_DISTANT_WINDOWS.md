# Test manuel complet : serveur Windows, tunnel ngrok et client web

## Objectif et statut

Valider le rendu distant depuis un navigateur client vers un serveur Windows
fonctionnant comme service, avec un GPU materiel, y compris apres redemarrage
sans ouverture de session graphique.

**Ce document est une procedure et une fiche de recette, pas un compte rendu
de tests deja executes.** Les validations SCM, session 0 et apres redemarrage
restent a effectuer sur la machine cible.

References :

- [Serveur en service Windows](WINDOWS_RENDER_SERVICE.md)
- [Rendu distant, authentification et tunnel HTTPS](REMOTE_RENDER.md)
- [Reference des scripts](SCRIPT_REFERENCE.md)
- [ngrok : configuration de l'agent](https://ngrok.com/docs/gateway/agent/config/v2)
- [ngrok : service Windows](https://ngrok.com/docs/gateway/agent/service)

### Parametrage retenu et etat constate

| Element | Parametrage / constat |
|---|---|
| Application a exposer | Serveur de rendu MaterialX, pas le serveur Vite |
| Cible locale du tunnel | `http://127.0.0.1:8787` |
| Depot | `D:\WebGL2\MaterialX\materialx-webgpu-engine` |
| Viewer actuellement utilise | `http://localhost:5173/` |
| Origine du client local | `http://localhost:5173` |
| Agent installe lors de la preparation | ngrok 3.12.1, accessible par `ngrok` |
| Configuration ngrok utilisateur | `%LOCALAPPDATA%\ngrok\ngrok.yml`, valide et contenant une entree authtoken |
| Chromium | Deja installe pour Playwright |
| Cloudflare Access | Non configure dans l'environnement verifie |
| Serveur 8787 et API ngrok 4040 | Non accessibles lors de la derniere verification |
| Services MaterialXRender8787 et ngrok | Non trouves lors de la derniere verification |
| Droits de la console de preparation | Non administrateur |
| URL publique ngrok | Pas encore obtenue ni verifiee |

Ces constats ne prouvent ni l'acceptation du jeton ngrok par le compte, ni un
tunnel actif. Ne pas refaire l'authentification si elle fonctionne deja.
L'URL `https://VOTRE-DOMAINE.ngrok-free.app/` utilisee ci-dessous est un
**parametre a remplacer**, pas une adresse deja mise en ligne.

## 1. Architecture et precautions

```text
Ordinateur client : navigateur Chrome / Edge
    |
    | HTTPS : https://VOTRE-DOMAINE.ngrok-free.app/
    v
Serveur Windows : agent ngrok demarre comme service
    |
    | HTTP local : http://127.0.0.1:8787
    v
Service MaterialXRender8787 -> Chrome headless -> GPU materiel
```

Le navigateur client peut etre sur un autre ordinateur. Le serveur n'ecoute
que sur `127.0.0.1` : ne pas utiliser `http://IP-DU-SERVEUR:8787` depuis le client.
Un navigateur qui utilise une adresse autre que localhost exige HTTPS.

- Remplacer `https://VOTRE-DOMAINE.ngrok-free.app/` par le domaine attribue
  dans le tableau de bord ngrok, puis verifier l'URL effectivement ouverte.
- Effectuer les essais de panne et de redemarrage pendant une fenetre de
  maintenance autorisee, sans autre rendu important en cours.
- Ne pas ouvrir le port 8787 sur Internet et ne pas desactiver l'authentification.
- Ne jamais publier le jeton, les fichiers de configuration prives ou une
  capture montrant le jeton.
- Le jeton de compte ngrok et le jeton de rendu MaterialX sont deux secrets
  differents. Seul le jeton MaterialX va dans le panneau Remote.
- Les scripts et les images transitent par ngrok : tenir compte de cette
  infrastructure tierce pour les contenus confidentiels.
- Utiliser un nom de service et un port reserves a ce test.

## 2. Preparer le serveur

Prerequis :

- Windows x64, Node.js 20 ou ulterieur et pilote GPU compatible WebGPU.
- Depot, dependances Node et build complet dans `dist`.
- Depot dans un emplacement stable lisible par `LocalService`, hors d'un
  profil utilisateur prive. Ne pas elargir les droits du dossier personnel.
- Port 8787 disponible.
- Droits administrateur pour installer et piloter le service.

Utiliser un build prepare dans l'environnement de compilation habituel ou
copier un build complet deja valide. Une reconstruction n'est pas necessaire
si `dist` contient deja la version a tester. Le depot, ses dependances et ce
build doivent rester en place pendant l'exploitation.

Depuis PowerShell sur le serveur :

```powershell
Set-Location 'D:\WebGL2\MaterialX\materialx-webgpu-engine'

$renderUrl = 'https://VOTRE-DOMAINE.ngrok-free.app/'
$clientOrigin = 'http://localhost:5173'

npm run grid:install -- --url $renderUrl --origin $clientOrigin --port 8787 --out .cache\p40-manual
```

Adapter le chemin du depot si necessaire. Malgre son nom, cette commande prepare
aussi la configuration pour le mode distant classique. Elle genere un jeton,
localise ou installe Chromium, puis verifie le GPU dans la session interactive.
Le processus de verification s'arrete a la fin.

**Attendu :** message `Installed`, sans erreur GPU, et creation de :

- `.cache\p40-manual\worker.json` : configuration privee ;
- `.cache\p40-manual\connection.json` : connexion privee.

Si le dossier est deja configure, reutiliser sa configuration ou choisir un
autre dossier `--out`. Ne pas ecraser un jeton existant par inadvertance.

L'origine est celle du site client, sans chemin ni barre finale :

| Site client | Valeur de `--origin` |
|---|---|
| Viewer publie sur GitHub Pages | `https://rvaquette.github.io` |
| Viewer de developpement local | `http://localhost:5173` |

Le parametrage ci-dessus correspond au viewer local actuellement utilise.
Pour utiliser le viewer publie depuis un autre ordinateur, choisir
`$clientOrigin = 'https://rvaquette.github.io'` avant la preparation.
`localhost` designe toujours l'ordinateur du navigateur : sur un second poste,
le viewer local doit donc y etre lance, sinon utiliser le viewer publie.

Ne pas remplacer l'origine du client par le domaine ngrok : ce domaine est
l'adresse du serveur de rendu. Si une configuration existe deja, verifier
ses champs `url` et `origin` avant de la reutiliser. Ne pas afficher ni copier
le fichier complet dans un compte rendu, car il contient le jeton.

Cette verification interactive **ne prouve pas** l'acces au GPU en service.

## 3. Installer et verifier le service

### Essai en console, sans installation de service

Pour un premier essai sans droits administrateur, le lanceur genere a
l'etape 2 peut demarrer le serveur dans une console :

```powershell
& '.\.cache\p40-manual\start-render-grid.ps1'
```

Il active aussi les fonctions de grille, mais accepte le rendu distant simple.
Laisser cette console ouverte et passer a l'etape 4.1 dans une autre console.
Ce mode ne valide ni LocalService, ni la session 0, ni le demarrage sans
connexion Windows. Les etapes 7 a 9 necessitent l'installation ci-dessous.
Arreter ce lanceur par Ctrl+C avant de demarrer le service sur le meme port.

### Installation pour la recette complete

Telecharger `WinSW-x64.exe`, version **2.12.0**, depuis la
[publication officielle](https://github.com/winsw/winsw/releases/tag/v2.12.0)
et le placer, par exemple, dans `C:\Tools`.
L'installateur controle son empreinte SHA-256.

Ouvrir **PowerShell en administrateur**, puis :

```powershell
Set-Location 'D:\WebGL2\MaterialX\materialx-webgpu-engine'

npm run render:service -- install --name MaterialXRender8787 --config .cache\p40-manual\worker.json --wrapper C:\Tools\WinSW-x64.exe --mode remote

npm run render:service -- start --name MaterialXRender8787

npm run render:service -- status --name MaterialXRender8787

npm run render:service -- check --name MaterialXRender8787 --render
```

`--mode remote` suffit pour un serveur et un client ; la grille n'est pas
necessaire. Ne pas laisser tourner un autre serveur sur le meme port.

**Attendu :**

- service SCM actif sous `NT AUTHORITY\LocalService` ;
- calcul WebGPU et relecture valides sur un GPU materiel ;
- processus de rendu appartenant au service et en **session 0** ;
- rendu distant reussi.

Afficher l'image et le rapport :

```powershell
Start-Process "$env:ProgramData\MaterialXRender\MaterialXRender8787\validation.webp"
Get-Content "$env:ProgramData\MaterialXRender\MaterialXRender8787\validation.json"
```

L'image doit montrer la sphere bleue de l'exemple P40. Le rapport doit indiquer
`sessionId: 0`, `renderChecked: true` et une date correspondant au test.

**En cas d'echec, ne pas poursuivre comme si le service etait valide.**
Consulter les fichiers de :

```text
%ProgramData%\MaterialXRender\MaterialXRender8787\logs
```

Un GPU disponible dans une session utilisateur peut etre inaccessible en
session 0. Le service refuse le remplacement silencieux par un GPU logiciel.

## 4. Configurer le tunnel ngrok

### 4.1. Verifier d'abord le serveur local

Le tunnel transmet les requetes a un serveur deja demarre ; il ne lance pas
MaterialX. Avant de lancer ngrok, executer :

```powershell
curl.exe --max-time 10 -i http://127.0.0.1:8787/status
```

Sans jeton, une reponse **HTTP 401** du serveur MaterialX est attendue :
l'authentification protege bien l'API. Une connexion refusee indique que le
serveur n'est pas lance. Ne pas confondre cela avec une erreur du tunnel.

### 4.2. Ouvrir le tunnel pour le premier essai

L'agent et sa configuration utilisateur existent deja. Verifier :

```powershell
ngrok version
ngrok config check
```

Si l'authentification est refusee, suivre les instructions du
[tableau de bord ngrok](https://dashboard.ngrok.com/get-started/your-authtoken)
pour configurer le jeton **localement**, jamais dans le chat ou le depot.
Une configuration syntaxiquement valide ne prouve pas l'authentification.

Dans une console distincte :

```powershell
ngrok http http://127.0.0.1:8787 --inspect=false
```

Garder cette console ouverte. L'inspection des requetes est desactivee pour
eviter de conserver les scripts et en-tetes d'authentification dans l'inspecteur.

Relever l'adresse **HTTPS** affichee. L'API locale permet aussi de verifier la
cible :

```powershell
(Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 10).tunnels |
    Select-Object public_url, @{Name='upstream';Expression={$_.config.addr}}
```

Verifier que l'URL publique est celle preparee a l'etape 2 et que la cible est
`http://127.0.0.1:8787`. En cas de difference, ne pas utiliser une ancienne URL
dans le client ou dans un fichier de connexion.

Tester depuis le client, en remplacant le domaine :

```powershell
curl.exe --max-time 15 -i https://VOTRE-DOMAINE.ngrok-free.app/status
```

**Attendu :** refus d'authentification HTTP 401 provenant de MaterialX, comme
en local, pas une page d'erreur ngrok. Cela prouve l'acheminement, pas encore
le rendu authentifie : celui-ci est verifie a l'etape 5.

Si ngrok refuse cette ancienne version d'agent, mettre a jour depuis la
[distribution officielle Windows](https://ngrok.com/download/windows), puis
refaire les verifications. Ne pas contourner les controles TLS.

### 4.3. Installer ngrok comme service pour le test apres redemarrage

Ne pas cumuler un agent lance en console et le service sur le meme domaine.
Arreter d'abord l'agent de test par Ctrl+C.

Dans PowerShell **administrateur**, creer un emplacement prive dedie :

```powershell
$ngrokHome = Join-Path $env:ProgramData 'MaterialXNgrok'
New-Item -ItemType Directory -Path $ngrokHome -ErrorAction Stop
icacls.exe $ngrokHome /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'
```

Ces commandes concernent uniquement un **nouveau dossier dedie**. S'il existe
deja, verifier sa configuration et ses droits au lieu de le recreer ou
d'ecraser ses fichiers.

Dans un editeur local ouvert en administrateur, creer
`%ProgramData%\MaterialXNgrok\ngrok.yml` avec le modele suivant :

```yaml
version: "2"
authtoken: REMPLACER_LOCALEMENT_PAR_LE_JETON_NGROK
web_addr: 127.0.0.1:4040
tunnels:
  materialx-render:
    proto: http
    addr: http://127.0.0.1:8787
    domain: VOTRE-DOMAINE.ngrok-free.app
    schemes:
      - https
    inspect: false
```

Remplacer le jeton et le domaine par ceux du compte. Le domaine n'inclut ni
`https://` ni barre finale. Le format v2 est utilise pour la compatibilite
avec l'agent installe ; ne pas melanger les schemas v2 et v3.
Ne pas copier ce fichier secret dans le depot. La configuration du service
est distincte de celle du profil utilisateur et doit contenir son propre
parametrage complet.

Toujours depuis PowerShell administrateur :

```powershell
ngrok config check --config "$ngrokHome\ngrok.yml"
ngrok service install --config "$ngrokHome\ngrok.yml"
ngrok service start

Get-CimInstance Win32_Service -Filter "Name='ngrok'" |
    Select-Object Name, State, StartMode, StartName
```

**Attendu :** service actif et demarrage automatique. Verifier dans
`services.msc` que le service demarre sans session utilisateur et dispose
d'une strategie de reprise apres panne. Le fichier prive doit etre lisible
uniquement par les administrateurs, SYSTEM et, si different, le compte
effectif du service ; adapter ses droits a ce compte sans l'ouvrir a tous.

Ne pas deplacer l'executable ngrok ni le fichier de configuration apres
installation. Le tunnel ngrok et MaterialX sont deux services independants.
Verifier a nouveau l'URL publique et effectuer le rendu de l'etape 5.

Commandes de gestion, depuis PowerShell administrateur :

```powershell
ngrok service stop
ngrok service start
ngrok service restart
```

### 4.4. Particularites du client web

- Conserver le jeton MaterialX et le controle d'origine existants. Ne pas
  ajouter HTTP Basic Auth au tunnel sans adapter le client : il utilise deja
  l'en-tete `Authorization: Bearer ...`.
- Cloudflare Access n'est pas necessaire dans ce parcours ngrok.
- Le plan gratuit peut afficher une page d'avertissement sur les requetes
  navigateur GET. Le rendu utilise `POST /jobs`, mais verifier les appels GET.
  Une page HTML ngrok n'est pas une reponse JSON de MaterialX.
- Le client actuel n'ajoute pas `ngrok-skip-browser-warning`. Ne pas simplement
  ajouter cet en-tete dans le navigateur sans autorisation CORS cote serveur.
- Surveiller les quotas du compte : les images progressives consomment de la
  bande passante. Ne pas assimiler un quota depasse a une panne GPU.

Un tunnel accessible ne prouve pas encore que le flux SSE et le rendu
fonctionnent. Les etapes suivantes restent obligatoires.

## 5. Rendu raster depuis le client web

Sur l'ordinateur client :

1. Ouvrir le viewer local `http://localhost:5173/` dans Chrome ou Edge.
   Pour le [viewer publie](https://rvaquette.github.io/materialx-webgpu-engine/),
   avoir choisi l'origine `https://rvaquette.github.io` a l'etape 2.
2. Ouvrir le panneau **Script** avec F2.
3. Coller le script suivant.

```javascript
surface = new StandardSurface();
surface.base_color = [0.08, 0.4, 0.75];
surface.specular_roughness = 0.25;

ball = new Sphere();
ball.material = surface;

render.backend = "raster";
render.resolution = 512;
setCamera({ eye: [3, 2, 4], target: [0, 0, 0] });

await render(1);
await save("test-service.png");
```

4. Dans la vue, ouvrir **Settings**, puis la section **Remote render**.
5. Saisir l'URL HTTPS reelle fournie par ngrok, par exemple
   `https://VOTRE-DOMAINE.ngrok-free.app/` apres remplacement du domaine.
6. Saisir le champ `token` de la configuration privee preparee sur le serveur.
   Transferer ce secret uniquement par un canal prive.
7. Dans Settings, cliquer sur **Remote render and grid** pour ouvrir le panneau Remote.
   Cliquer sur le bouton **nuage / Remote**, pas sur l'execution locale.
   Le bouton **Settings** de ce panneau permet de retrouver la meme configuration.

**Attendu :**

- affichage du chargement puis de l'execution distante ;
- sphere bleue dans la vue distante ;
- fin sans erreur ;
- telechargement de `test-service.png` sur l'ordinateur client.

Dans **F12 > Network**, verifier que `POST /jobs` cible l'URL HTTPS du serveur
et que la reponse utilise `text/event-stream`.
L'URL du viewer reste locale ou sur GitHub Pages : le tunnel 8787 n'heberge
pas l'interface web, il expose uniquement l'API de rendu.

Si le navigateur bloque le telechargement, relever son avertissement et
autoriser explicitement ce telechargement avant de conclure a un echec serveur.

## 6. Progression, pause, reprise et annulation

Remplacer tout le script par :

```javascript
surface = new StandardSurface();
surface.base_color = [0.08, 0.4, 0.75];
surface.specular_roughness = 0.25;

ball = new Sphere();
ball.material = surface;

render.backend = "pathtracing";
render.resolution = 512;
render.stopOnConvergence = false;
setCamera({ eye: [3, 2, 4], target: [0, 0, 0] });

await render(4096);
await save("test-service-pt.png");
```

Lancer avec le bouton distant. La premiere compilation du path tracer peut
prendre du temps : attendre le debut effectif de l'accumulation.

| Action | Resultat attendu |
|---|---|
| Observer le rendu | Images et compteur d'echantillons progressent |
| Cliquer Pause | Progression suspendue apres les operations deja engagees |
| Cliquer Reprendre | Progression reprend |
| Cliquer Arreter avant la fin | Tache annulee, sans faux succes |
| Relancer le script raster de l'etape 5 | Nouveau rendu reussi |

Un fichier place apres `await render(...)` n'est pas attendu si le script est
annule avant cette instruction. Pour verifier aussi la fin du path tracing,
relancer et laisser terminer ; `test-service-pt.png` doit alors etre telecharge.

## 7. Arret, demarrage et redemarrage normaux

Depuis PowerShell administrateur sur le serveur :

```powershell
npm run render:service -- stop --name MaterialXRender8787
npm run render:service -- status --name MaterialXRender8787
```

**Attendu :** etat `Stopped`. Une nouvelle execution distante doit afficher
une erreur explicite ; elle ne doit pas basculer silencieusement en rendu local.

Redemarrer :

```powershell
npm run render:service -- start --name MaterialXRender8787
npm run render:service -- check --name MaterialXRender8787 --render
```

Relancer le script raster depuis le client : il doit reussir.

Puis tester :

```powershell
npm run render:service -- restart --name MaterialXRender8787
npm run render:service -- check --name MaterialXRender8787 --render
```

Relancer a nouveau le rendu client.

## 8. Reprise apres panne du processus de rendu

Effectuer ce test uniquement sur l'instance reservee aux essais, sans travail
important en cours. Contrairement a un arret normal, il simule une panne.

Depuis PowerShell administrateur sur le serveur :

```powershell
$config = Get-Content "$env:ProgramData\MaterialXRender\MaterialXRender8787\worker.json" -Raw | ConvertFrom-Json
$headers = @{ Authorization = "Bearer $($config.token)" }
$health = Invoke-RestMethod "http://127.0.0.1:$($config.port)/status" -Headers $headers

if ($health.service -ne 'MaterialXRender8787') {
    throw 'Le serveur interroge ne correspond pas au service de test.'
}

$rendererPid = [int]$health.pid
if ($rendererPid -le 0) {
    throw 'PID de rendu invalide.'
}

Stop-Process -Id $rendererPid -Force
```

Ne pas utiliser une commande qui termine tous les processus Node ou Chrome.

Attendre au moins **30 secondes**, plus le temps de redemarrage du navigateur
et du GPU, puis :

```powershell
npm run render:service -- check --name MaterialXRender8787 --render
```

**Attendu :** service de nouveau disponible, verification reussie et nouveau
rendu client reussi. Une tache interrompue n'est pas automatiquement reprise.

## 9. Test decisif : redemarrage sans connexion graphique

1. Verifier que MaterialX et ngrok sont installes comme services a
   demarrage automatique.
2. Redemarrer manuellement Windows pendant la fenetre autorisee.
3. **Ne pas ouvrir de session graphique locale ou RDP.**
4. Depuis l'autre ordinateur, attendre le demarrage automatique differe.
5. Relancer le script raster dans le client web.
6. Verifier l'image et le telechargement, puis noter l'heure du succes.

Pour completer la preuve, depuis une administration distante autorisee
**non graphique**, executer sur le serveur, depuis le depot :

```powershell
npm run render:service -- check --name MaterialXRender8787 --render
```

Conserver le nouveau rapport et la nouvelle image. Verifier que la date est
posterieure au redemarrage et que le rapport indique toujours la session 0
et un GPU materiel.

Si aucune administration distante non graphique n'est disponible, le succes
web avant connexion constitue le test fonctionnel ; noter que la collecte du
rapport technique avant connexion reste a effectuer. Un test realise apres
connexion graphique ne remplace pas cette verification.

## 10. Controle complementaire des ressources Azure

Cette partie valide les telechargements de ressources, pas seulement la sphere
procedurale qui ne charge aucun OBJ, GLB ou texture externe.

1. Utiliser un pack Azure public versionne conforme a
   [la configuration des packs](DEPLOYMENT_AZURE_SCENE_PACKS.md).
2. Verifier la base du pack dans le build ou la fournir pendant la preparation
   de l'etape 2 avec `--asset-base-url https://COMPTE.blob.core.windows.net/CONTENEUR/versions/VERSION`.
   Elle doit correspondre a celle du build si celui-ci en declare deja une.
   Les URL SAS ne sont pas acceptees.
3. Depuis le client, executer a distance un script connu pour ce pack, avec
   ses vrais chemins et sa camera :
   - un GLB ou un glTF et ses dependances ;
   - un OBJ importe par `importMesh` ;
   - un materiau texture, avec les fichiers MTL/textures necessaires.
4. Verifier le resultat visuel, pas uniquement la reussite HTTP.
5. Verifier les fichiers du cache prive du service :

```powershell
Get-ChildItem "$env:ProgramData\MaterialXRender\MaterialXRender8787\cache" -File -Recurse |
    Select-Object Name, Length, LastWriteTime
```

6. Redemarrer le service et rejouer les memes scripts : le rendu doit rester
   correct et les entrees de cache deja presentes doivent etre conservees.

Le cache utilise des noms derives des URL, pas necessairement les noms des
ressources. Sa seule presence ne prouve pas qu'une scene particuliere a ete
chargee : relever les fichiers nouveaux ou reutilises et verifier les images.
Ne pas supprimer le cache d'un service en cours d'utilisation.

## 11. Diagnostic rapide

| Symptome | Verification |
|---|---|
| Installation refusee | PowerShell administrateur, version et empreinte WinSW |
| Service installe mais GPU refuse | Journaux, pilote et acces GPU en session 0 |
| Fonctionne en console, pas en service | Permissions du depot et compatibilite GPU session 0 |
| Client : 401 | Jeton MaterialX du serveur, pas le jeton du compte ngrok |
| Client : 403 / erreur CORS | Origine exacte du viewer, pas le domaine ngrok |
| Client : serveur injoignable | Service, tunnel, DNS et certificat HTTPS |
| Service valide localement, pas depuis le web | Tunnel, authentification et transport SSE |
| Page ngrok `ERR_NGROK_8012` | Serveur 8787 arrete ou mauvaise cible ; refaire le test local |
| Page d'avertissement ngrok / HTML au lieu de JSON | Avertissement du plan gratuit sur les GET navigateur |
| ngrok refuse la version d'agent | Mettre a jour l'agent officiel, sans modifier l'authentification MaterialX |
| Domaine deja utilise | Agent console et service concurrents ; arreter uniquement l'instance de test concernee |
| Limite ou quota ngrok atteint | Tableau de bord et offre ngrok ; ne pas chercher une panne GPU |
| Echec apres redemarrage uniquement | Services automatiques, tunnel, GPU et eventuel LUID perime |
| Echec d'une scene Azure uniquement | Base du pack, chemins, fichiers publics et journaux |

Ne pas contourner un echec GPU en activant SwiftShader ou un autre rendu logiciel :
cela invaliderait le test du service materiel.

## 12. Fiche de recette a renseigner

Ne pas enregistrer de jeton ou de configuration privee dans ce document.
Utiliser `NON TESTE`, `OK`, `ECHEC` ou `NON APPLICABLE` et expliquer les ecarts.

### Environnement

| Element | Valeur |
|---|---|
| Date et heure | A renseigner |
| Revision / build du moteur | A renseigner |
| Version Windows du serveur | A renseigner |
| GPU et version du pilote | A renseigner |
| Version Node et Chrome serveur | A renseigner |
| Navigateur client et version | A renseigner |
| Mode d'exposition HTTPS | ngrok ; console ou service a preciser |
| Version ngrok effectivement testee | A renseigner |
| Domaine HTTPS ngrok utilise, sans secret | A renseigner |
| Origine du viewer client | `http://localhost:5173` ou valeur retenue |
| Version du pack Azure, si teste | A renseigner |

### Resultats

| Test | Statut | Heure / preuve / observations |
|---|---|---|
| Preparation et GPU interactif | NON TESTE | |
| Service actif sous LocalService | NON TESTE | |
| GPU materiel et session 0 | NON TESTE | |
| Verification locale `check --render` | NON TESTE | |
| Tunnel ngrok vers 127.0.0.1:8787 | NON TESTE | |
| Refus 401 sans jeton via ngrok | NON TESTE | |
| ngrok installe en service automatique | NON TESTE | |
| Raster depuis le client HTTPS | NON TESTE | |
| Telechargement PNG sur le client | NON TESTE | |
| Requete `/jobs` et flux SSE distants | NON TESTE | |
| Progression path tracing | NON TESTE | |
| Pause et reprise | NON TESTE | |
| Annulation puis nouveau rendu | NON TESTE | |
| Fin path tracing et telechargement | NON TESTE | |
| Arret / demarrage normaux | NON TESTE | |
| Redemarrage du service | NON TESTE | |
| Reprise automatique apres panne | NON TESTE | |
| Rendu apres reboot sans connexion graphique | NON TESTE | |
| Rapport session 0 collecte sans connexion graphique apres reboot | NON TESTE | |
| GLB / glTF Azure et dependances | NON TESTE | |
| OBJ / MTL Azure | NON TESTE | |
| Textures Azure et cache persistant | NON TESTE | |

### Preuves a conserver

- Rapports `validation.json` avant et apres redemarrage, copies sous des noms
  distincts : chaque verification remplace le rapport precedent.
- Images `validation.webp`, `test-service.png` et, si termine,
  `test-service-pt.png`.
- Horaires de redemarrage et du premier rendu client reussi sans connexion.
- Captures utiles et extraits de journaux apres retrait de toute donnee sensible.

**Conclusion :** A renseigner. Ne pas declarer la validation Windows complete
tant que les tests obligatoires, notamment session 0 et reboot sans connexion
graphique, ne sont pas reussis. Identifier separement les controles Azure
effectues ou non applicables.
