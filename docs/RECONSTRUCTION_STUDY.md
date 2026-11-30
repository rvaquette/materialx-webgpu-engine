# Étude : scène éditable à partir d'une image (priorité 35)

## Décision et état réel

Un [prototype local de la priorité 36](RECONSTRUCTION.md) est en cours de
validation ; les résultats de cette étude restent son état initial.

L'entrée visée est une image autorisée ; la sortie est une scène **éditable**,
avec formes, transformations, caméra, lumière et graphes MaterialX, et non une
image générée. L'outil d'orchestration et les rendus sont envisagés sur le poste
de développement. Copilot et le modèle peuvent cependant traiter les données à
distance : cela ne constitue **pas** une inférence locale. Cette étude ne crée
ni agent, ni skill, ni reconstruction automatique ; aucune image n'a été
envoyée à un modèle pendant ces mesures.

Une image seule ne permet pas de retrouver de façon unique profondeur, échelle
absolue, parties cachées, BRDF et éclairage. Une proposition sera donc une
hypothèse explicite et modifiable, pas une mesure de la scène réelle. Une
vidéo et les matériaux détaillés restent les priorités 38 et 37 respectivement.

## Corpus de calibration et état initial

Les trois images ci-dessous sont déjà produites par des scripts du dépôt,
sans image photographique ni texture externe. Leur usage ici est une
calibration interne ; l'absence de licence générale explicite du dépôt ne
constitue pas une autorisation de redistribution. Pour de nouvelles images,
conserver provenance, titulaire, autorisation couvrant stockage, analyse,
envoi éventuel au fournisseur et publication éventuelle ; exclure toute image
dont les droits ou le consentement ne sont pas établis. Ne pas publier de
référence utilisateur par défaut.

| Cas | Référence et script source | Objets au premier plan, d'après le script | Rendu |
| --- | --- | --- | --- |
| P30bis | [image](images/p30bis/p30bis-graphe-scene.png), [script](../examples/scripts/p30bis-graphe-scene.js) | sphère, cube, tore ; bleu partagé, or métallique | path tracing, 16 spp |
| P31 | [image](images/p31/p31-rendu-export.png), [script](../examples/scripts/p31-rendu-export.js) | sphère, cube ; bleu partagé | raster |
| P32 | [image](images/p32/p32-suivi-taches.png), [script](../examples/scripts/p32-suivi-taches.js) | sphère, cube ; bleu et orange | raster |

Chaque image est de 256 × 256 pixels ; le plan et la lumière ne sont pas
comptés comme objets de premier plan. Les scripts constituent la vérité
synthétique des classes et paramètres, mais ne permettent pas de vérifier la
généralisation : scènes apparentées, vues uniques, arrière-plans simples et
aucune photographie. L'image P30bis, bruitée et rendue avec un autre backend,
introduit en outre une différence de rendu confondue avec l'erreur de scène.

La référence **aveugle** est toujours la même sphère grise, un plan, une lumière
et une caméra fixes, sans lecture des trois images ni de leurs scripts. Elle est
reproductible avec [p35-reference-aveugle.js](../examples/scripts/p35-reference-aveugle.js)
et constitue un plancher naïf, pas une reconstruction IA.

![Scène aveugle de calibration](images/p35/p35-reference-aveugle.png)

Calculs locaux sur les PNG enregistrés :

| Cas | RMSE RGB | RMSE blocs 8 × 8 | MAE RGB sur 255 | Pixels avec écart > 16/255 | F1 des classes | IoU sphère | MAE couleur sphère | Écart rugosité |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| P30bis | 0,1239 | 0,1114 | 15,03 | 31,19 % | 0,500 | 0,118 | 0,2867 | 0,25 |
| P31 | 0,0764 | 0,0645 | 6,18 | 14,79 % | 0,667 | 0,642 | 0,2767 | 0,25 |
| P32 | 0,0934 | 0,0823 | 8,43 | 15,32 % | 0,667 | 0,359 | 0,2733 | 0,26 |

Les erreurs RGB comparent directement les valeurs PNG encodées, sans
linéarisation ni masque ; l'arrière-plan domine et elles ne suffisent pas à
juger une reconstruction. Le RMSE par blocs compare les moyennes de chaque
bloc et atténue le bruit. Le pourcentage compte un pixel dès qu'un canal
dépasse 16 niveaux. Le F1 vaut `2 × classes appariées / (objets proposés +
objets réels)` : la seule classe appariée est ici la sphère, même si sa
position est incorrecte ; pas de correspondance cube ou tore. Cela évalue
uniquement l'identification des classes, non les instances.

L'IoU compare deux rectangles visibles annotés manuellement, coordonnées pixels
approximatives `(gauche, haut, droite exclusive, bas exclusif)` : candidat
`(88,83,168,162)` ; P30bis `(55,93,106,146)` ; P31 `(72,79,153,161)` ;
P32 `(61,86,131,154)`. Ces rectangles sont indicatifs, non des masques exacts,
et doivent être revus avant une évaluation indépendante. Les erreurs de
matériau utilisent les paramètres des scripts, pas une déduction depuis les
pixels : moyenne des écarts absolus des trois composantes `base_color` et
écart absolu `specular_roughness` sur la sphère appariée. Le candidat a
`[0.5, 0.5, 0.5]` et `0.5`. Aucun matériau ni position n'est évalué pour
les objets manquants ; cela doit rester visible dans les résultats.

Reproduire les valeurs sur les images enregistrées depuis la racine :

```powershell
npm run script -- examples\scripts\p35-reference-aveugle.js --out docs\images\p35
node scripts\study-reconstruction-baseline.mjs
```

Le comparateur utilise les fonctions existantes `imageError` et
`compareGolden`, refuse les dimensions différentes et affiche les empreintes
SHA-256. Les mesures ci-dessus correspondent aux empreintes :

```text
aveugle EB7DCAA4DBC2B6B7D26B957BA62308A15E3FA8FC085587D52DFB0FDF3B2D5A9D
p30bis  B6A58A8A49A2A9A10C71F0E5511D98728F528C92D964C5C44F23962B48B8ECD1
p31     C3AA78DC215E481134823FF48F1B48678D43304EE3B2AA241C2B2DADD7AC2499
p32     6B53C3EC4C595C98F5BD03ABBFA201B81FDD3FFA91B662436FD321C35C6DCEA2
```

La régénération peut varier selon navigateur, pilote et GPU ; comparer
d'abord les empreintes. Sur Windows, Node 25.2.1, Chrome headless
158.0.8127.37, machine NVIDIA T500 et Intel Iris Xe, le lanceur demandant le
GPU haute performance a affiché 40,0 s pour l'exécution mesurée et 53,4 s
de bout en bout avec le démarrage du processus. La somme maximale observée des
working sets du processus Node et de ses descendants était 1 639,5 MiB
(43 sondages espacés d'au moins 0,5 s). Cette somme peut compter des pages
partagées plusieurs fois et manquer un pic ; elle inclut navigateur et
outillage, pas seulement le moteur. La mémoire GPU, le choix effectif de
l'adaptateur et la consommation d'un modèle n'ont pas été mesurés. Un 404 a
été signalé dans la console navigateur, sans empêcher le rendu ni la sauvegarde.
Ces chiffres ne prédisent ni le temps ni la mémoire d'une reconstruction IA.

## Critères fixés après la mesure, avant le choix du modèle

Ces seuils sont des **portes expérimentales** pour le futur prototype, pas une
garantie de qualité commerciale. Ils s'appliquent aux trois images ci-dessus
avec les mêmes dimensions et la même référence aveugle enregistrée ; ne pas
ajuster caméra ou recadrage des images de comparaison a posteriori.

1. Sur chaque cas, F1 des classes au moins 0,80, appariement un à un par classe
   ; signaler les faux positifs et les objets non reconstruits.
2. Sur chaque objet apparié, IoU de rectangle visible au moins 0,50 ; une
   classe absente échoue au critère de position au lieu d'être omise. Faire
   valider les rectangles par un annotateur avant la comparaison finale.
3. Sur chaque cas, RMSE de blocs au plus 80 % de l'état aveugle calculé sur
   ses fichiers exacts : respectivement 0,0891, 0,0516 et 0,0658 environ.
   Comparer également les images côte à côte : un fond correct ou une image
   floue ne suffit pas à valider les formes.
4. Sur chaque objet apparié de ce corpus synthétique, MAE `base_color` au plus
   0,20 et écart de rugosité au plus 0,20 ; le matériau manquant échoue.
   Évaluer aussi l'aspect visuel avec lumière contrôlée ; ces paramètres ne
   sont pas une vérité accessible pour une photographie.
5. Budget pilote : 180 s maximum de bout en bout et 3 072 MiB maximum de somme
   de working sets échantillonnée selon le même protocole, sur la même machine ;
   annoncer les appels distants et leur temps séparément, mesurer aussi la
   mémoire GPU lorsqu'un outil fiable est disponible. Pas de valeur GPU
   inventée ni de succès en cas de dépassement ou mesure indisponible.
6. La scène doit se rouvrir, conserver les objets et graphes éditables et
   rendre à nouveau ; vérifier refus des entrées invalides, annulation et
   absence d'envoi sans consentement. Signaler les limites et incertitudes.

Avant toute affirmation de généralisation, réserver au moins six **nouvelles**
références autorisées, dont trois photographies avec annotation humaine et
trois scènes synthétiques distinctes : formes, éclairages, matériaux et
occlusions variés. Les garder hors réglage des prompts, seuils et paramètres.
Les seuils numériques de matériaux ci-dessus ne s'appliquent qu'aux scènes
synthétiques dont la vérité est connue. Évaluer les photographies séparément
par annotation de classes/rectangles et revue humaine de l'apparence ; ne pas
assimiler leurs propriétés invisibles à une vérité terrain. Le petit corpus
actuel ne suffit pas à estimer une précision ou une latence de production.

## Choix pour le pilote, sous réserve de disponibilité

Après les critères ci-dessus, retenir un **orchestrateur local** avec des
étapes spécialisées, plutôt que plusieurs agents autonomes se donnant des
droits d'exécution. Un agent dédié apporte rôle, instructions et sélection
d'outils ; les skills regroupent instructions et ressources réutilisables,
chargées selon le contexte. Elles ne sont ni des modèles entraînés ni des
frontières de sécurité. Le pilote devrait commencer par une orchestration
explicite et une seule chaîne de skills versionnées ; ajouter des sous-agents
uniquement si une comparaison instrumentée démontre un bénéfice.

Le SDK Copilot est une possibilité côté poste, pas une dépendance ajoutée par
cette étude. Ses modes et permissions dépendent de la version et du harness ;
le runtime natif en processus n'est pas une sandbox. Avant utilisation,
vérifier installation, authentification, autorisation d'usage, compatibilité
du SDK et des pièces jointes image, disponibilité effective du modèle et de
ses capacités vision sur la surface et l'abonnement concernés. Ne pas supposer
de prise en charge vidéo. Aucun modèle n'est sélectionné faute d'essai
multimodal autorisé ; mesurer qualité, coût et latence sur le corpus avant de
choisir. En cas d'indisponibilité, arrêter avec diagnostic plutôt que
prétendre avoir analysé l'image. Une solution entièrement hors ligne exigerait
un modèle local distinct, non évalué ici.

La documentation GitHub actuelle indique une facturation dépendant notamment
du modèle, des jetons d'entrée, de sortie et du cache ; selon le plan, une
allocation est incluse et l'usage supplémentaire dépend du budget. Les prix,
quotas et politiques évoluent : vérifier le compte et la grille courante avant
chaque essai, afficher une estimation si disponible, fixer un plafond et
rapporter la consommation effective. Aucun coût d'inférence n'a été mesuré.

## Contrats proposés

Les objets ci-dessous sont des **contrats de conception**, à réaliser et
tester en priorité 36, pas des API existantes. Chaque sortie versionnée
contient un identifiant de travail, les entrées utilisées, diagnostics,
incertitudes et références vers l'étape précédente ; erreurs, refus et
annulation sont des états distincts, jamais des scènes vides présentées comme
un succès.

| Étape / skill | Entrée | Sortie structurée et responsabilité |
| --- | --- | --- |
| Composition / caméra | dimensions, image autorisée et métadonnées fournies | cadrage, rectangles visibles, hypothèses de projection, focale et lumière ; distinguer observation et supposition |
| Formes | rectangles et observations | identifiants stables, classe parmi primitives autorisées ou `unsupported`, dimensions et transformations candidates, relations et ambiguïtés |
| Matériaux | observations par objet, liste blanche MaterialX et limites du moteur | graphe typé proposé et valeurs bornées, affectations, paramètres indéterminés ; ne pas inventer de textures ou de fichiers |
| Assemblage | caméra, objets et matériaux validés | scène déclarative typée, références cohérentes et rapports de validation ; conversion déterministe par code de confiance vers les outils existants |
| Comparaison / amélioration | référence, rendu, scène précédente, corrections verrouillées | métriques, différences, diagnostics et propositions limitées ; conserver les modifications utilisateur, refuser une itération invalide |

Un champ estimé devrait contenir par exemple
`{ "value": 0.5, "status": "hypothesis", "confidence": "low", "reason": "vue unique", "alternatives": [0.3, 0.8], "locked": false }`.
`unknown` signifie absence de valeur ; `observed` décrit une observation
vérifiable, `hypothesis` une estimation. La confiance est qualitative, non
une probabilité calibrée. Les propriétés verrouillées par l'utilisateur ne
peuvent pas être remplacées par une itération. Préciser unités, coordonnées,
convention de caméra, espace couleur et association entre IDs dans le schéma.

Pour le premier essai, limiter la sortie aux sphères, cubes et plans, à une
caméra perspective, une lumière et `StandardSurface` constant ; rapporter
explicitement le tore P30bis comme non pris en charge. **Cette restriction ne
permet donc pas de franchir toutes les portes ci-dessus** : elle sert à
vérifier la chaîne et doit être élargie avant validation du prototype. Les
formes, matériaux et réglages doivent être reconnus par les API existantes
([référence du script](SCRIPT_REFERENCE.md)) et persistés dans les formats
effectivement pris en charge ([projets](SCRIPTING.md#enregistrer-et-rouvrir-un-projet)).
Générer si nécessaire un script déterministe à partir de la représentation
validée, avec littéraux échappés, jamais une réponse libre comme code exécutable.

## Sécurité, consentement et cycle d'outils

Avant toute transmission, afficher destinataire et fournisseur effectifs,
modèle, image ou recadrages exacts, métadonnées, texte de contexte, éventuels
rendements intermédiaires, finalité, coût estimé et politique de conservation
applicable. Demander un accord explicite et spécifique ; un changement de
destinataire, de contenu ou de finalité nécessite un nouvel accord. Sans
accord ou en cas de révocation : aucun appel distant ; annuler les requêtes
possibles et indiquer les données déjà transmises, sans promettre leur
effacement chez le fournisseur. Les droits et politiques de l'organisation
priment. Pas d'envoi silencieux de fichiers voisins, secrets, historique ou
projet entier.

Le contrôleur de confiance, non le prompt, applique une liste blanche
d'opérations : lire la seule image choisie, valider une scène et un graphe,
rendre une scène validée, calculer une comparaison, enregistrer dans un
répertoire de travail dédié. Vérifier types, champs inconnus, nombres finis,
bornes de dimensions et de ressources, IDs uniques, connexions acycliques et
types MaterialX ; refuser URL, chemins absolus, traversées, liens symboliques,
ressources non autorisées et références manquantes. Limiter taille d'image,
nombre de nœuds, temps, mémoire et itérations. Les permissions du SDK doivent
refuser shell, réseau et écriture hors de ces opérations par défaut ; tester
effectivement leur application dans le mode retenu. Isoler le moteur si le
modèle ou un format non fiable peut déclencher de l'exécution ; une
configuration d'agent, un conteneur non configuré ou le SDK en processus ne
garantissent pas cette isolation.

Les sorties structurées sont revalidées à chaque frontière. L'outil de rendu
reçoit seulement des données validées, pas du JavaScript généré arbitrairement ;
le générateur déterministe est le seul à construire éventuellement un script.
Conserver hors de l'arbre de l'utilisateur les propositions temporaires et
ne modifier le projet qu'après acceptation ; présenter un diff, permettre
annulation, correction et reprise avec limites explicites. Les résultats
visibles et les logs ne doivent pas contenir de secrets.

## Sources et vérifications à maintenir

- [Skills Copilot](https://docs.github.com/en/copilot/concepts/customizations/agent-skills),
  [agents personnalisés](https://docs.github.com/en/copilot/concepts/customizations/custom-agents)
  et [agents VS Code](https://code.visualstudio.com/docs/agent-customization/custom-agents).
- [Contexte et images dans VS Code](https://code.visualstudio.com/docs/chat/copilot-chat-context),
  [modèles pris en charge](https://docs.github.com/en/copilot/reference/ai-models/supported-models)
  et [comparaison des modèles](https://docs.github.com/en/copilot/reference/ai-models/model-comparison).
- [Copilot SDK](https://github.com/microsoft/copilot-sdk/blob/main/README.md),
  [permissions Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-best-practices)
  et [tarification actuelle](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing).
