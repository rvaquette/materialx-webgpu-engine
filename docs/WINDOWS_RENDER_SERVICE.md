# Serveur de rendu en service Windows

Le serveur peut être enregistré dans le gestionnaire de services Windows (SCM),
en mode rendu distant classique ou worker de grille. Il utilise **WinSW 2.12.0
x64**, sous le compte limité **LocalService**, sans fenêtre ni session
interactive. Le tunnel HTTPS reste un service séparé.

**État de validation :** commandes et configuration testées, calcul WebGPU
testé dans Chrome interactif. L'installation SCM, l'accès matériel en session 0
et le démarrage après redémarrage sans utilisateur connecté doivent encore être
validés sur une machine disposant des droits administrateur. Un test interactif
ne prouve pas cette compatibilité.

La [procédure de test manuel complète](TEST_MANUEL_RENDU_DISTANT_WINDOWS.md)
décrit les essais avec un serveur et un client web, ainsi que les preuves et
résultats à conserver.

## Préparer la machine

- Windows x64, .NET Framework 4.6.1 ou ultérieur, Node.js 20 ou ultérieur,
  Chromium/Chrome et pilote GPU matériel compatible WebGPU.
- Une copie stable du dépôt et de ses dépendances, ou du
  [paquet serveur sans code source](RENDER_GRID.md#paquet-serveur-sans-code-source),
  avec le même `dist/` que les autres
  workers. Utiliser un chemin lisible par LocalService, hors d'un profil
  utilisateur privé ; ne pas élargir les permissions de son dossier personnel.
- Un fichier privé `worker.json`, produit par
  [l'installateur de grille](RENDER_GRID.md), même pour le mode distant classique :

```powershell
node scripts/install-render-grid.mjs --url https://render.example.com/ --out .cache\worker-8787
```

Cette préparation vérifie le GPU de la session interactive, pas celui du service.
Elle génère le jeton et les chemins absolus de Chrome, `dist/`, du port et du GPU.
Les paramètres Azure sont conservés ; le cache du service est ensuite déplacé
dans son propre répertoire privé.
Les champs facultatifs `timeout`, `maxPause` (secondes), `frameInterval`
(millisecondes, minimum 250) et `maxQueue` règlent les limites persistantes du
serveur. Les valeurs sont contrôlées avant installation et au démarrage.

Télécharger **WinSW-x64.exe**, version 2.12.0, depuis
[la publication officielle](https://github.com/winsw/winsw/releases/tag/v2.12.0).
L'installateur vérifie les octets avant de l'utiliser :

```text
SHA-256 : 05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da
```

Ne pas renommer un exécutable Node en service : Node ne fournit pas à lui seul
le protocole SCM nécessaire. WinSW assure ce protocole et la gestion du processus.
Il est distribué sous licence MIT ; aucun binaire tiers n'est inclus dans le dépôt.

## Installer et piloter le service

Ouvrir **PowerShell en administrateur**, puis exécuter depuis le dépôt :

```powershell
npm run render:service -- install --name MaterialXRender8787 --config .cache\worker-8787\worker.json --wrapper C:\Tools\WinSW-x64.exe --mode grid
npm run render:service -- start --name MaterialXRender8787
npm run render:service -- status --name MaterialXRender8787
npm run render:service -- check --name MaterialXRender8787 --render
```

`--mode remote` installe le rendu distant classique sans contributions de
grille ; `grid` active les deux parcours. Aucun droit n'est élevé
automatiquement. Aucune modification du pare-feu, du tunnel ni aucun
redémarrage de Windows n'est effectué.

Le dossier `%ProgramData%\MaterialXRender\MaterialXRender8787` contient :

- le lanceur WinSW et son XML, sans jeton dans la ligne de commande ou le XML ;
- `worker.json`, configuration persistante avec le jeton privé ;
- une copie de Node et du dossier Chrome, pour éviter de dépendre d'un
  navigateur situé dans le profil de l'utilisateur connecté ;
- `temp`, `profile`, `cache` et `logs`, accessibles au service ;
- `validation.json` après vérification, et `validation.webp` après `--render`.

Les ACL limitent ces fichiers à SYSTEM, aux administrateurs et à LocalService.
Les sources du dépôt, les dépendances Node et `dist/` restent référencés :
ne pas déplacer ces dossiers pendant l'exploitation. Le lancement automatique
est différé ; les défaillances entraînent un redémarrage du service après
30 secondes, jamais un redémarrage de la machine.

```powershell
npm run render:service -- stop --name MaterialXRender8787
npm run render:service -- restart --name MaterialXRender8787
npm run render:service -- uninstall --name MaterialXRender8787
```

L'arrêt transmet Ctrl+C au superviseur Node, qui demande au serveur de fermer
Chrome et ses connexions. WinSW attend jusqu'à 45 secondes, puis termine
l'arbre des processus si nécessaire. La désinstallation arrête d'abord un
service encore actif et conserve les fichiers pour diagnostic. Une nouvelle
installation refuse un dossier de service déjà présent : sauvegarder et
déplacer ce dossier explicitement, ou choisir un autre nom.

## Vérifier le GPU et le rendu réels

Au démarrage, le serveur demande un adaptateur WebGPU, exécute un calcul WGSL
et relit son résultat. Un adaptateur de repli logiciel (SwiftShader, WARP,
llvmpipe, etc.) est refusé. Une absence de GPU ou une incompatibilité de session 0
fait échouer le démarrage avec un message dans les journaux, sans substitution
silencieuse par un rendu CPU.

`check` exige simultanément :

- un service SCM actif sous LocalService ;
- un `/status` authentifié portant le bon nom de service et un GPU matériel validé ;
- un processus de rendu en **session 0**, dont le superviseur est bien un enfant
  du processus SCM correspondant.

`check --render` exécute
[l'exemple P40](../examples/scripts/p40-windows-service.js) via l'API distante,
exige un résultat réussi et une image WebP valide, puis conserve l'image et le
rapport de validation. Ces vérifications fonctionnent aussi en mode grille.

Pour valider le scénario d'exploitation, redémarrer manuellement la machine
lors d'une fenêtre de maintenance autorisée, sans ouvrir de session graphique.
Depuis une administration distante autorisée, exécuter `check --render`,
contrôler l'image et la date du rapport, puis tester `stop`, `start` et `restart`.
Ne déclarer la priorité terminée qu'après cette validation et l'ajout du rendu
réel dans son bilan de roadmap.

## Plusieurs GPU, mise à jour et diagnostic

Créer un `worker.json` par serveur avec un port et une préférence GPU distincts,
puis un service par fichier :
`MaterialXRender8787`, `MaterialXRender8788`, etc. Les caches, profils, fichiers
temporaires et journaux sont séparés. Les identifiants `adapterLuid` Windows
sont propres à la session de démarrage : les revérifier après redémarrage,
ne pas supposer qu'un LUID ancien désigne encore le même GPU.

Pour mettre à jour le moteur ou `dist/`, arrêter le service, remplacer le build
et ses dépendances par la version préparée, redémarrer puis refaire
`check --render`. Garder le même pack Azure versionné sur tous les workers.
Changer le navigateur ou Node copié nécessite une réinstallation après
sauvegarde de la configuration ; le service ne télécharge pas d'exécutable
au démarrage.

Consulter les fichiers de `%ProgramData%\MaterialXRender\<nom>\logs` :
rotation par taille, cinq fichiers de 10 Mio par flux. Les causes fréquentes
sont un dépôt illisible par LocalService, un port occupé, un pilote sans accès
GPU en session 0, un LUID périmé ou une ressource Azure indisponible.
Le serveur conserve son écoute sur `127.0.0.1` et son authentification :
voir [REMOTE_RENDER.md](REMOTE_RENDER.md) pour l'exposition HTTPS et le cache.
