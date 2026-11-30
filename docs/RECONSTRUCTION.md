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
   de fichier : en dehors des rectangles elle est grise. Les rectangles
   peuvent toutefois contenir d'autres objets. Les noms et les coordonnées
   des sélections ainsi que l'instruction de reconstruction sont également
   transmis à Copilot et au fournisseur du modèle. La conservation et les
   coûts dépendent du fournisseur et de l'abonnement ; vérifier les politiques
   et budgets avant de donner son accord.
4. Examiner le JSON proposé. Les formes disponibles sont sphère, cube,
   cylindre, capsule, tore et plan. Un objet complexe, comme un humain, peut
   être approximé par plusieurs primitives : chacune possède son propre `id`
   et référence l'objet sélectionné par `target`. Un objet qui ne peut être
   représenté doit figurer dans `unsupported`, avec une explication. Modifier position, rotation,
   échelle, caméra, lumière ou matériau dans le JSON ; les paramètres
   `confidence` et `reason` expriment des hypothèses, pas une certitude
   mesurée. Retirer une sélection supprime aussi sa proposition.
5. Valider et comparer le rendu local avec l'image masquée. Les modifications
   sont conservées lors des relances. Le statut indique quand le rendu affiché
   ne correspond plus aux hypothèses. Le rendu est carré : le cadrage d'une
   image non carrée ne lui correspond pas exactement. Télécharger le script ou l'ouvrir dans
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
mémoire GPU n'ont pas été mesurés. La réouverture d'un projet issu des
propositions et les photographies réelles restent également à valider.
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
