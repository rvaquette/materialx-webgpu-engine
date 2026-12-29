# Scripts de matériaux MaterialX

Le viewer permet de créer un matériau MaterialX avec un script JavaScript
minimal. Ouvrir l'éditeur avec la touche **F2** ou depuis le graphe de scène.
Sur ordinateur comme sur téléphone, une seule icône **Scene / Project** ouvre
directement le panneau de scène, sans menu déroulant. Par défaut, un seul panneau
est visible à la fois. Le bouton **Split workspace** active un espace partagé :
le rendu reste à gauche et le script à droite. Depuis le rendu, sélectionner un
objet puis ouvrir **Material graph** affiche son graphe à côté du rendu ; les
onglets permettent de revenir au script. Les séparateurs redimensionnent les
panneaux, dont les onglets peuvent être déplacés ou détachés. Un second clic sur
**Split workspace** revient à l'affichage d'un seul panneau.
Les fonctions complémentaires se trouvent dans les écrans concernés ;
**View → Settings** propose trois sous-onglets : **Render** (rendu local),
**Camera** (caméra et vues) et **Remote** (connexion et grille).
Les onglets sont accessibles au clavier avec les flèches, Home et End, et
le dernier onglet consulté est conservé pendant la session.
**F3** ouvre le panneau de rendu complet.
**Scene / Project** réunit le choix et l'import d'une scène ainsi que
**Open or save a project**, pour ouvrir ou enregistrer un projet.
La liste **Scene creation scripts** propose les scripts de création de scène :
en choisir un charge son code dans l'éditeur, le lance immédiatement et
affiche la vue du rendu (sans fermer l'éditeur en mode partagé). La liste reste accessible pendant l'exécution :
choisir un autre script arrête le précédent avant de lancer le nouveau.
Pause et Stop restent accessibles depuis le panneau Script ou les tâches.
La vue du rendu propose **Scene script**, toujours visible et activé, même
sans objet sélectionné ou pendant une opération. Il rejoint le script courant
sans le remplacer par celui du matériau sélectionné.
Cette liste n'apparaît plus dans le panneau Script.
Choisir une scène, confirmer son rechargement ou importer des fichiers glTF
bascule également sur le rendu. L'ouverture réussie d'un projet ferme sa
boîte de dialogue et affiche le rendu ; une erreur laisse le diagnostic visible.
**Reload scene from source** recharge entièrement la scène sélectionnée après
confirmation : les modifications locales des objets, matériaux et lumières sont
abandonnées, la caméra est réinitialisée et aucun objet n'est sélectionné.
Une scène scriptée repart du dernier stage généré, sans réexécuter le script.
L'icône en forme d'œil, en haut à droite, affiche un aperçu actualisé de
128 × 128 pixels ; **Open render view** rejoint la vue complète.
L'icône **Tools**, à côté de l'œil et accessible depuis tous les écrans, donne
accès à **Nodes Library**, **Script Functions** et **Materials Library**.
Un clic hors de Tools ou la touche Échap le ferme.
Ces bibliothèques s'ouvrent en popup au-dessus du panneau courant, sans
le remplacer. Fermer la popup ou appuyer sur Échap retrouve ce panneau ;
la recherche, la documentation et les exemples des nœuds restent disponibles.
**Script Functions** regroupe les commandes utiles aux scripts de scène et de
matériau. Une scène peut aussi utiliser les fonctions de matériau. La liste
alphabétique et la recherche permettent de sélectionner une fonction et de
consulter son exemple sans modifier ni exécuter le script courant. Les chemins
et noms utilisés dans ces exemples sont à adapter à la scène.
Le panneau **Script** propose un bouton **Debug info** dans sa barre d'outils,
à la place des trois raccourcis **Code**, **Parameters** et **Console**.
Il ouvre une popup **Script results** avec les onglets **Console**,
**Variables**, **Parameters** et **XML**, sans remplacer le panneau courant.
La popup se ferme par **Close**, Échap ou un clic extérieur.
Les boutons **→ XML**, **XML →**, **Material** et l'export **.mtlx** sont
réservés au script de matériau. Ils sont masqués dans le script de scène,
y compris dans la popup ; les onglets de diagnostic restent disponibles.
Dans le script de matériau, **Apply** applique le script courant à l'objet
sélectionné (également accessible par Ctrl+Entrée). **Run**, **Debug**,
**Pause**, **Step**, **Stop** et **Debug info** sont réservés au script de scène.
Dans le script de matériau, **XML** ouvre le texte MaterialX sans exécuter le
script ni écraser le texte déjà présent. **→ XML** génère ce texte depuis le
script courant ; **XML →** convertit le texte en script. L'onglet XML permet
le copier-coller habituel et propose **Copy**, **Paste**, **Import XML**
(`.mtlx` ou `.xml`) et **Export XML**. L'import et l'export du texte brut ne
requièrent aucune conversion : commentaires et modifications manuelles sont
conservés. L'export **.mtlx** de la barre du script reste, lui, généré depuis
le script courant. Les erreurs de presse-papiers ou de lecture sont affichées.
Le graphe du matériau de l'objet sélectionné s'ouvre depuis **View**.
Ses entrées affichent leur `uiname` MaterialX lorsqu'il est défini sur l'entrée
ou son NodeDef ; sinon, elles affichent leur nom technique. Les connexions et
les modifications continuent d'utiliser ce nom technique. Lorsqu'un `uifolder`
est défini, les entrées sont regroupées sous son nom ; les autres apparaissent
dans « Autres ».
**Tools / Materials Library** reste accessible sans sélection pour parcourir
les matériaux et calculer leurs vignettes. L'application d'un matériau et
**Restore original material** sont désactivés tant qu'aucun objet n'est sélectionné.
Au chargement d'une scène, aucun objet n'est sélectionné. La vue propose le mode
**Select object** : le désactiver désélectionne l'objet courant. Le raccourci
**Selected material graph** est actif pour l'objet sélectionné, et un autre ouvre
son script lorsqu'il dispose d'un graphe MaterialX. **Scene graph** reste accessible
sans sélection. Pour les primitives d'un script, il ouvre le graphe du script.
Les boutons du panneau View affichent leur libellé sous l'icône ; le bouton
de taille indique **Actual size** ou **Fit view** selon son action.
Pour une scène importée (USD/glTF), il reconstruit **Render**, les objets et un
nœud de matériau par objet, y compris les matériaux par défaut. Les modifications
de visibilité, translation, matrice de transformation, paramètres de matériau et
réglages de rendu s'appliquent immédiatement à la scène chargée, sans exécuter ni
remplacer le script. La matrice est une transformation monde 4 × 4, en ordre
colonne ; changer la translation conserve rotation et échelle. Un double-clic
sur un matériau ouvre son graphe MaterialX lorsqu'il est disponible.
Les graphes de scène et de matériau sont deux panneaux indépendants.
**Scene graph** rejoint le panneau de scène depuis le matériau.
Dans le panneau de scène, le bouton **Material graph** reste désactivé tant qu'aucun
matériau disposant d'un graphe n'est sélectionné ; sélectionner un objet ou
**Render** ne l'active pas. Il ouvre le graphe du matériau sélectionné.
Relier un autre matériau à un objet copie son état courant ; déconnecter rétablit
le matériau importé. Le graphe se réactualise avec un matériau distinct par objet.
Les objets restent liés à Render : ce mode ne crée ni ne supprime de géométrie.
Les éditions sont conservées dans l'état du viewer et dans les exports/projets
selon leurs possibilités habituelles. **Script → scene** retrouve le graphe du
script courant. Le graphe réserve la zone principale au diagramme :
une barre d'outils à icônes ouvre les options et exports
en superposition, sans réduire la zone du graphe, sur PC comme sur mobile.
Un clic extérieur ou Échap ferme ces commandes. La zone
« Aperçu de la sortie » du nœud sélectionné n'est plus affichée.
Le bouton d'information ouvre la **Référence des nœuds** sur le nœud sélectionné ;
**Retour au graphe du matériau** retrouve le graphe et sa disposition.
Les boutons d'aperçu du matériau et de variantes A/B ne sont plus proposés.
Dans la bibliothèque, chaque matériau dispose d'un bouton de lancement à droite
de son image : il calcule uniquement sa vignette, sans lancer les autres.
Les boutons pause et arrêt ne sont pas proposés.
Le rendu est toujours **raster**, en 64 × 64 pixels, et ne démarre pas
automatiquement. Les demandes sont traitées successivement. Les images déjà
calculées restent affichées pendant un nouveau calcul. Fermer la bibliothèque
arrête tous les calculs.
Les images des sources externes restent affichées jusqu'au calcul demandé
explicitement sur leur matériau.
L'onglet **Camera** de **View → Settings** contient les réglages
de caméra, les vues enregistrées et les commandes de timeline caméra.

L'atelier comprend les écrans **Script** pour le code et les
scripts enregistrés, **Material graph** et **Scene graph** pour les graphes,
**Results** pour la console, les variables, paramètres et XML, et **Remote**
pour le rendu distant et la grille. Ils partagent le même script.
Le bouton **Retour** (flèche vers la gauche) de la barre supérieure retrouve
le panneau précédemment consulté, sur ordinateur et mobile. Il suit l'historique
des panneaux de la session, sans annuler les éditions, et se désactive lorsqu'il
n'y a plus de panneau précédent.
Les commandes **Run**, **Debug**, **Pause / Resume**, **Step** et **Stop**
sont regroupées dans le panneau **Script**, avec l'état d'exécution. Les autres
panneaux conservent les actions d'édition et de navigation, sans dupliquer ces
commandes. Choisir un exemple charge son code ; le lancer ensuite depuis **Script**.
Les graphes et résultats s'ouvrent depuis leurs écrans contextuels ;
le rendu distant s'ouvre avec **Settings → Remote render and grid**.

Sur téléphone, l'éditeur **Script** conserve les commandes d'exécution
et Save ; **+ Tools** ouvre les options d'édition et **- Tools** les
replie. Ces options donnent accès au nom,
aux scripts enregistrés, aux exemples et aux autres actions. Sur ordinateur
comme sur téléphone, les raccourcis
**Parameters**, **Graph** et **Console** ouvrent les panneaux correspondants ;
**Result** rejoint la vue de rendu. Revenir au code par **Script / Graphs**. Le clavier
du téléphone permet de saisir le code. Le
brouillon est enregistré automatiquement dans ce navigateur ; en cas d'échec,
un message invite à exporter le script.

Dans **View**, les boutons **Scene graph** et **Material graph** ouvrent les
panneaux correspondants, en conservant leur sélection et leur disposition.
Le panneau du graphe du matériau ne duplique pas le bouton **Scene graph**.
Le graphe du matériau n'a pas de bouton de fermeture : utiliser la navigation
globale pour changer de panneau. Le bouton **Material graph** de **View** permet
de le retrouver pour l'objet sélectionné.
L'affichage tient compte de la densité de pixels de l'écran pour conserver le
quadrillage et les liaisons sur toute la zone du graphe, y compris après rotation
du mobile ou passage en plein écran.
Les vignettes se mettent à jour sans reconstruire les nœuds ni interrompre leur
déplacement. Le dessin des graphes masqués est suspendu jusqu'à leur réouverture.
Le graphe de scène propose **Add object** (primitives du moteur), **Import OBJ**,
**Add light**, **Import light .mtlx** et **Delete**. La suppression nécessite
un objet ou une lumière sélectionné ; un matériau ou Render ne l'active pas.
Les OBJ sont importés comme géométrie indépendante, avec un matériau éditable
du moteur, sans leurs matériaux MTL. Les scènes scriptées sont modifiées sans
exécution automatique ; lancer ensuite depuis **Script**. Pour une scène USD/glTF
source chargée, ces actions modifient immédiatement les vrais prims, en conservant
les transformations, la visibilité et les graphes de matériau existants.
Les modifications restent dans l'état du viewer, y compris sa restauration GPU ;
recharger explicitement le fichier source repart de ce fichier.
La sauvegarde `.mxproject` est refusée après ces modifications d'une scène
importée : le format ne les incorpore pas encore et ne doit pas les perdre
silencieusement. La sauvegarde des scènes scriptées reste disponible.
Les caches compilés nécessitent de charger la scène source pour changer sa structure.
Une dépendance vers un prototype interdit sa suppression jusqu'au retrait de
cette dépendance, plutôt que de casser les objets qui l'utilisent.

Les lumières ponctuelles, directionnelles, spots, sphères, rectangles, disques,
cylindres et environnements sont représentées par des nœuds reliés à Render.
Les fichiers de référence MaterialX `libraries/lights` (`point_light`,
`directional_light`, `spot_light`) et les exemples `resources/Lights` sont lus
avec leurs entrées constantes ; les angles de spot de cette référence sont des
cosinus, convertis en degrés USD. Les graphes de lumière arbitraires ne sont pas
évalués et sont rejetés explicitement. Le graphe latlong de référence est reconnu
avec son fichier, sa rotation et un multiplicateur constant.
Les formes physiques sont les schémas UsdLux du moteur, pas de nouveaux nodedefs
du standard MaterialX. Leur prise en charge reste celle du backend sélectionné
(voir [lumières](LIGHT_SUPPORT.md)) ; créer un nœud n'étend pas le moteur de rendu.
Un EnvironmentShader actif doit être désactivé avant d'ajouter un environnement
à une scène importée ; un second dôme doit remplacer le premier.
Les actions de déplacement d'instruction ne sont actives que pour une sélection
déplaçable ; l'ajout nécessite un type choisi. Les informations de nœud et son
recentrage sont désactivés sans sélection, mais les exports du matériau et le
recentrage du graphe entier restent disponibles.
Sur petit écran, sélectionner un nœud dans la liste pour
modifier ses entrées ou ses connexions sans déplacer les nœuds ; **Afficher
le graphe** retrouve le canevas. **Plein écran** agrandit le formulaire ou le
canevas à la fenêtre du navigateur ; **Réduire** revient au panneau. Sur le
canevas, les boutons **− / +** permettent de dézoomer ou zoomer. La mini-carte
montre les nœuds et le cadre de la vue ; toucher ou glisser dessus déplace la
vue. **Tout** recentre le graphe et **Nœud** recentre le nœud sélectionné.
Ces commandes sont aussi disponibles dans le graphe MaterialX du matériau.
Le graphe de script ne modifie que les entrées représentables
dans le code ; le graphe de scène conserve les instructions qu'il ne peut pas
éditer. Les scripts plus complexes restent modifiables en code. Les paramètres
exposés ne réécrivent pas le code et sont disponibles après exécution.
L'exemple [p30-atelier-tactile.js](../examples/scripts/p30-atelier-tactile.js)
expose la couleur et la rugosité d'une sphère.

La barre **Interactive render** près de l'image indique le backend, l'état et
les échantillons, ainsi que le temps et une estimation lorsqu'ils sont
disponibles. **Settings** ouvre les réglages de rendu sans quitter la vue,
dont l'onglet **Remote** pour l'URL du serveur, son jeton et la grille ;
Échap ou un clic à l'extérieur ferme la fenêtre. Le bouton superposé en haut
à droite alterne entre l'image ajustée à la vue et sa taille réelle (1 pixel
de rendu par pixel CSS), en conservant ses proportions ; à taille réelle,
la zone de l'image défile si nécessaire, y compris au doigt. Pour manipuler
la caméra au doigt, revenir à l'image ajustée. **Pause / Resume** conserve l'accumulation tant qu'elle n'est
pas invalidée. **Stop render** fige aussi le rendu raster et
conserve l'image affichée ; pour repartir, **Restart render** redessine
la scène en raster, ou efface l'accumulation après confirmation si elle contient des échantillons. Une
modification de caméra, de scène ou de matériau peut la réinitialiser.
Ces boutons n'arrêtent pas le script ni une capture ou vidéo indépendante :
utiliser **Stop** dans l'éditeur pour un script et sa vidéo, ou **Cancel capture**
dans le panneau Render pour une capture turntable. Un script qui
attend le rendu interactif peut rester en attente pendant son arrêt.

Le panneau **Render** regroupe le choix du moteur, la résolution et les
préréglages **Draft**, **Balanced** et **Final**. On peut modifier ensuite
la résolution, la qualité raster ou la profondeur de rebonds ; les autres
réglages restent inchangés. Les boutons **Remote render and grid**, **Tasks**
et **Export** ouvrent respectivement le rendu distant, le suivi et l'assistant
d'export. L'éclairage, le débruitage neuronal, l'exposition et le tone mapping
se règlent directement dans ce panneau ou dans la popup de la vue.
**Advanced settings** conserve les réglages complémentaires. Dans la bibliothèque
de matériaux, **Restore original material** rétablit le matériau de l'objet.
Changer les paramètres de rendu peut réinitialiser
l'accumulation.

**Export** ouvre l'assistant d'image, vidéo ou scène. Il indique la
résolution courante, les capacités et restrictions avant le lancement ; les
fichiers sont téléchargés dans la destination configurée dans le navigateur.
La vidéo est encodée en MP4 ou WebM avec WebCodecs et un codec compatible ;
elle fonctionne en raster et en path tracing, pas avec Disney. Les exports de
scène utilisent des matériaux cuits ; l'animation et la fidélité des shaders
ne sont pas garanties, et le GLB ne conserve pas l'environnement. L'exemple
[p31-rendu-export.js](../examples/scripts/p31-rendu-export.js) illustre une
image, une scène et une vidéo de caméra animée.

### Suivi des tâches

**Tasks**, dans **Render**, réunit le rendu
interactif, les scripts locaux et distants, leurs rendus et fichiers, les
captures turntable et les exports de l'assistant, des AOV et du graphe de
matériau. L'assistant propose aussi **View tasks** pendant un export.
Chaque carte indique l'état, la progression connue, le résultat et les
commandes réellement disponibles. Le téléchargement est annoncé comme lancé,
pas comme enregistré sur disque.

| Opération | Pause, arrêt et relance |
|---|---|
| Rendu interactif raster | **Stop** fige l'image affichée ; **Restart** reprend avec les réglages courants, sans confirmation. Pause/Resume reste réservé aux moteurs à accumulation. |
| Rendu interactif path tracing ou Disney | Pause/Resume conserve l'accumulation tant que la scène et les réglages ne changent pas. Stop fige le rendu ; **Restart** repart de zéro après confirmation si nécessaire. |
| Script local | La pause suspend le script à la prochaine instruction et l'accumulation interactive, mais pas une capture ou vidéo déjà lancée. L'arrêt attend la fin des opérations non interruptibles ; relancer dans l'éditeur reprend le script depuis le début. |
| Script distant | Pause/Reprendre suspend le rendu interactif et le script à la prochaine instruction, pas une capture ou vidéo déjà lancée. Arrêter annule le script ; fermer la page ou perdre la connexion interrompt le flux et le serveur annule la tâche. Une reconnexion ne permet pas de reprendre : il faut relancer le script. Les fichiers déjà reçus restent téléchargés. |
| Vidéo et turntable | Arrêt possible, sans reprise partielle ; une relance recommence au début. La vidéo d'un script est arrêtée avec le script. |
| Image, AOV, scène, matériau et baking | Les captures et exports ne sont pas interruptibles ; relancer depuis leur interface après la fin ou une erreur. Si le graphe du matériau est fermé ou remplacé avant la fin de son export, le téléchargement est abandonné. |

L'historique est propre à l'onglet et disparaît au rechargement ; à chaque
nouvelle tâche, il est limité à 100 entrées sans supprimer de tâche active. Les aperçus internes,
diagnostics et sauvegardes de projet ne sont pas des tâches de rendu/export
suivies. L'exemple [p32-suivi-taches.js](../examples/scripts/p32-suivi-taches.js)
produit un rendu, une image et une vidéo visibles dans cette vue.

La liste complète des commandes, avec leurs arguments et valeurs de retour, est dans
[SCRIPT_REFERENCE.md](SCRIPT_REFERENCE.md).

## Paramètres déclarés par le script

Après exécution, l'onglet **Paramètres** affiche les seules entrées déclarées :

```js
surface = new StandardSurface();
surface.base_color = [0.12, 0.45, 0.8];
expose(surface, "base_color", "Couleur");
ball = new Sphere({ material: surface });
image = new ImageShader();
expose(image, "exposure", "Exposition de l'image");
await postprocess(image.out);
```

Modifier un contrôle réapplique le shader concerné sans relancer le script.
Les modifications ne réécrivent pas le code. L'exemple complet
[p23-shader-parameters.js](../examples/scripts/p23-shader-parameters.js) est
disponible dans le menu **Scripts**. La référence décrit les types et les
limites et le cycle de vie des contrôles.

## Conversion entre script et graphe de scène

L'onglet **Graphe** reste dédié aux shaders MaterialX. Dans **Scène**,
**Script → scène** analyse le script sans l'exécuter. Le sélecteur permet
d'ajouter des nœuds en indiquant éventuellement leur nom ; certaines commandes
demandent un chemin ou un nom de fichier. Le menu contextuel ou le formulaire
mobile permet de modifier les entrées et connexions des objets et de les supprimer.
Chaque matériau est représenté par un seul nœud en lecture seule ; son réseau
interne et ses affectations restent dans le script et le graphe shader.
Une sortie shader également utilisée directement ailleurs dans la scène reste
visible séparément pour conserver ses connexions.
Sélectionner **Ouvrir le graphe shader** dans le formulaire ou le menu contextuel
(ou double-cliquer sur le nœud) pour ouvrir le graphe shader sur ce nœud et
modifier le matériau. Les liens affectant un matériau à un objet restent modifiables
sur l'objet.
Les réglages `render.*` et appels `render()` apparaissent dans un seul nœud
**Render**. Les entrées répétées sont distinguées par leur ligne et modifient
uniquement l'instruction correspondante ; l'ordre des instructions reste dans
le script. Un groupe de plusieurs instructions ne peut pas être déplacé ni
supprimé d'un bloc depuis le graphe.
Les flèches déplacent l'instruction sélectionnée lorsque ses dépendances et
l'ordre des effets le permettent. Les modifications acceptées sont reportées dans le
script ; elles peuvent ainsi être enregistrées avec **Mes scripts** et le
brouillon. Les identifiants internes et la disposition sont aussi conservés
dans ces sauvegardes et dans les projets `.mxproject`. Un export `.js` ou un
ancien lien de partage ne contient que le code : il ne conserve pas ces informations.
**Générer le script** ne lance pas de rendu.

Les affectations d'initialisation sans ambiguïté apparaissent comme des entrées
de leur objet, avec leurs valeurs ou connexions. Les affectations répétées ou
séparées par des effets restent des instructions distinctes pour préserver
l'ordre et le comportement du script.

Pour relier une entrée à un élément d'un résultat de requête, choisissez
**Connecter un résultat indexé**, le nom du nœud source et un chemin JSON
constant tel que `[0, "path"]`. Un indice ou un résultat optionnel peut ne pas
exister au moment de l'exécution ; le graphe ne charge pas les ressources pour
le vérifier.

Le graphe conserve l'ordre des instructions, les références et les commentaires.
Si le code change après l'import, reconvertissez-le avant de modifier le graphe :
il ne remplacera pas les modifications du code. Les identifiants des instructions
modifiées séparément ne peuvent pas être rapprochés automatiquement. Les expressions calculées,
fonctions, boucles et autres instructions non représentables sont conservées ;
leur présence verrouille le graphe en lecture seule et affiche un diagnostic.
L'édition graphique n'effectue pas toutes les vérifications faites à l'exécution.
L'exemple [p30bis-graphe-scene.js](../examples/scripts/p30bis-graphe-scene.js)
illustre des objets et matériaux partagés. Les limites sont détaillées dans
[SCENE_GRAPH_STUDY.md](SCENE_GRAPH_STUDY.md).

`HairSystem` crée des mèches sous forme d'un maillage triangulé borné. C'est
une extension du moteur, pas un nœud MaterialX ; voir le guide
[poils et cheveux](HAIR_FUR.md) et les exemples P21 dans le menu **Scripts**.

## Enregistrer et rouvrir un projet

Sur ordinateur comme sur mobile, **Scene / Project > Open or save a project**
ouvre les actions d'enregistrement et d'ouverture. La sauvegarde télécharge un fichier JSON versionné `.mxproject`,
dont le nom est modifiable dans le dialogue. L'ouverture restaure
sans réexécuter le script son texte éditable, la scène et ses matériaux
MaterialX incorporés, leurs modifications de graphe et de paramètres, les
transformations, visibilités et lumières modifiées, le temps, le cadrage
courant, les vues nommées et les poses clés de caméra, la résolution et les
réglages de rendu, y compris environnement et post-traitement procéduraux. Le
moteur et ses bibliothèques MaterialX standard restent nécessaires.

Les projets version 1 existants restent lisibles. En version 2 :

- Une scène de primitives scriptée, ses documents MaterialX et les textures
  simples récupérables sont incorporés. Les glTF/GLB locaux sont incorporés
  avec leurs fichiers utilisés (sélectionner aussi les `.bin` et textures).
- Une scène USD ou glTF chargée par URL reste une **référence externe** : son
  URL et, le cas échéant, la racine des textures sont conservées. Ses couches,
  maillages, volumes et autres dépendances transitives restent sur le serveur ;
  elles ne sont pas toutes inventoriées. L'autre appareil doit pouvoir y
  accéder et leur contenu peut avoir changé. Le dialogue l'indique explicitement.
  Les graphes éditables et leurs textures simples sont néanmoins incorporés.
- Les fichiers manquants, inclusions MaterialX, textures à substitutions
  (UDIM, séquences, jetons), matériaux compilés assignés et sélections de
  variantes USD non pris en charge sont signalés à l'enregistrement. À
  l'ouverture, les textures manquantes sont des erreurs, pas des substituts.
  Les ressources récupérées sont limitées à 256 Mio et le JSON à 360 millions
  de caractères ; l'encodage base64 augmente la taille du fichier.

Le dialogue affiche les fichiers glTF et textures incorporés et les références
externes. Le texte du script est conservé tel quel, sans analyse complète de
ses dépendances : une **réexécution** nécessite les fichiers et services qu'il
utilise, même lorsque la scène affichée est incorporée. En rendu distant, ces
ressources doivent aussi être disponibles dans le `dist/` du serveur ; les
fichiers locaux du projet ne sont pas transférés au serveur. Voir
[Rendu distant](REMOTE_RENDER.md). Vérifier toute URL contenant des paramètres
privés avant de partager un projet.
Les instantanés A/B, captures turntable, historique et échantillons accumulés ne
font pas partie du projet. Une erreur d'ouverture est affichée ; si elle se
produit pendant la reconstruction, recharger la scène précédente manuellement.

## Annuler / rétablir

Dans l'éditeur de script, Ctrl+Z et Ctrl+Shift+Z annulent et rétablissent les
modifications du texte. Les réglages de scène et de rendu n'ont pas de commande
Undo/Redo dans l'interface.

## Éclairage

Dans **Interactive render**, le menu Lighting permet de désactiver l'environnement,
de choisir l'Envmap de la scène ou des environnements HDR procéduraux studio,
extérieur et dégradé ; ces derniers ne sont pas des HDRI photographiques. Un
environnement procédural personnalisé créé par script reste identifiable et
peut être réactivé après désactivation. Le choix d'un préréglage active l'environnement et remplace l'environnement
procédural précédemment activé par script ; les lumières de la scène restent
actives.

## Turntable et capture

Dans **Interactive render**, choisir **Path tracing**, puis ouvrir **Turntable /
capture**. Sélectionner un objet ou une lumière de la scène, l'angle initial,
le nombre d'images et les échantillons par image. « Capturer une image »
télécharge un PNG à l'angle choisi ; « Capturer la séquence » télécharge un ZIP
de PNG numérotés sur un tour complet, sans répéter la première image. La
résolution et le cadrage sont ceux du viewer ; la vue path tracing sélectionnée
est capturée. La rotation s'effectue autour de Y mondial : l'objet tourne autour
de son origine et la lumière autour de l'origine du monde.
Les dômes d'environnement ne sont pas proposés comme lumières turntable.

La progression et les erreurs apparaissent dans le panneau. **Annuler la
capture** interrompt le travail entre lots GPU ; aucune séquence partielle n'est
téléchargée. Les transformations et les réglages de lumière préexistants sont
restaurés même en cas d'erreur ou d'annulation. La lecture de l'animation est
mise en pause ; relancez-la manuellement. La subdivision adaptative reste celle
de la scène avant la capture ; elle est recalculée après restauration.

## Syntaxe

```js
img = new Image();               // créer un nœud : variable = new <Nœud>()
img.file = "textures/wood.jpg";  // valeur d'une entrée
surface = new StandardSurface();
surface.base_color = img.out;    // connexion : entrée = nœud.sortie
surface.specular_roughness = 0.3;
```

- Le nom de la variable devient le nom du nœud MaterialX (`img`, `surface`).
  `const`/`let`/`var` sont acceptés et ignorés (sauf dans l'en-tête d'une
  boucle `for`).
- Les classes sont les catégories MaterialX en PascalCase :
  `standard_surface` → `StandardSurface`, `fractal3d` → `Fractal3d`,
  `surfacematerial` → `Surfacematerial`.
- Valeurs : nombres, booléens, chaînes et tableaux (`[0.8, 0.2, 0.1]`). Un
  nombre affecté à une couleur ou un vecteur est répété sur chaque composante.
- `noeud.out` (ou une autre sortie, ex. `sep.outr`) connecte une sortie ; un
  nœud à sortie unique peut être affecté directement (`m.fg = img`).
- `noeud.colorspace = "srgb_texture"` fixe l'espace colorimétrique du nœud ;
  l'export l'écrit sur ses entrées `filename`. Les espaces pris en charge sont
  `srgb_texture`, `lin_rec709`, `g22_rec709`, `gamma22` (alias de `g22_rec709`), `g18_rec709`, `acescg`,
  `lin_ap1`, `g22_ap1`, `g18_ap1`, `lin_srgb`, `adobergb`, `lin_adobergb`,
  `srgb_displayp3`, `lin_displayp3`, `lin_ap0_scene`, `lin_rec2020_scene`,
  `lin_ciexyzd65_scene`, `srgb_ap1_scene`, `rec709_display` et `data`. Les
  alias Color Interop reconnus sont `none`, `gamma18`, `gamma22`, `gamma24`,
  `g18_rec709_scene`, `g22_rec709_scene`, `g24_rec709_scene`,
  `lin_rec709_scene`, `lin_ap1_scene`, `g22_ap1_scene`, `srgb_rec709_scene`,
  `lin_adobergb_scene`, `g22_adobergb_scene`, `srgb_p3d65_scene` et
  `lin_p3d65_scene`. Les noms OCIO reconnus comprennent `ACES2065-1`,
  `Utility - sRGB - Texture`, `sRGB Encoded Rec.709 (sRGB)`,
  `sRGB Encoded P3-D65`, `CIE XYZ-D65 - Scene-referred`, `Linear P3-D65`,
  `Linear Rec.2020`, `Gamma 2.2 Encoded AdobeRGB` et
  `Gamma 2.4 Encoded Rec.709`. Les valeurs couleur
  utilisent aussi l'espace hérité des éléments ancêtres MaterialX et sont
  converties vers `lin_rec709` ; les textures
  sont converties avant filtrage, avec alpha préservé. `data` reste inchangé.
  Les conversions disponibles sont finies et ne remplacent pas une gestion
  OCIO générale.
- Sans `Surfacematerial`, l'export ajoute un `surfacematerial` nommé
  `material` relié au dernier shader de surface.
- Les NodeDefs `EnvironmentShader` et `ImageShader` sont des terminaux
  MaterialX dédiés ; ils ne sont pas convertis en matériau de surface. Activez-les
  avec `await environment(shader.out)` et `await postprocess(shader.out)`.
- Le reste du langage JavaScript reste disponible (boucles, fonctions, `await`).

## Nœuds résolus à l'instanciation

Aucun nœud n'est codé en dur : `new Image()` cherche, au moment de son
exécution, les `<nodedef>` de catégorie `image` dans les bibliothèques
MaterialX servies sous `/materialx/libraries` (stdlib, pbrlib, cmlib, bxdf).
Les entrées (type, valeur par défaut, `enum`, bornes UI) et les sorties
viennent du NodeDef choisi ; l'héritage (`inherit`) et la version par défaut
sont pris en compte.

Pour un nœud polymorphe, la variante par défaut est la sortie `color3`, puis
`float`, `vector3`... avec le nom de NodeDef le plus simple. Un argument
choisit une autre variante :

```js
noise = new Fractal3d("float");             // type de sortie
blend = new Mix("ND_mix_color3_color3");    // nom de NodeDef
```

Chaque affectation est vérifiée : entrée inconnue, type de valeur incorrect ou
connexion entre types différents produisent une erreur avec la ligne fautive.

## Expressions mathématiques

Les opérateurs et les fonctions `Math` appliqués à une sortie de nœud
construisent les nœuds MaterialX correspondants ; sur des nombres ou des
tableaux, ils calculent normalement (composante par composante pour les
tableaux).

```js
n = new Fractal3d("float");
rough = Math.abs(n.out) * 0.4 + 0.1;   // absval, multiply, add
tint = [1, 0.5, 0] * n.out;            // multiply color3 × float (ND_multiply_color3FA)
wave = Math.sin(n.out * 10);           // multiply, sin
```

| Script | Nœud |
|---|---|
| `+ - * / % **` | `add`, `subtract`, `multiply`, `divide`, `modulo`, `power` |
| `-x` | `multiply` par -1 |
| `Math.sin cos tan asin acos atan2` | `sin`, `cos`, `tan`, `asin`, `acos`, `atan2` |
| `Math.abs floor ceil round sqrt exp log sign` | `absval`, `floor`, `ceil`, `round`, `sqrt`, `exp`, `ln`, `sign` |
| `Math.pow min max` | `power`, `min`, `max` |

La variante est choisie d'après les types : une couleur multipliée par un
`float` utilise la variante `…FA` ; à défaut, l'ordre des opérandes est échangé
pour les opérations commutatives, ou un nœud `convert` est inséré. Le nœud
prend le nom de la variable qui reçoit le résultat (`rough`).

## Conditions

MaterialX n'a ni boucle ni branchement : un graphe calcule une valeur par
pixel. Les boucles et `if` du script s'exécutent donc **à la construction** du
graphe (une boucle peut créer plusieurs nœuds). Une condition sur une sortie de
nœud, évaluée par pixel, s'écrit avec `? :` et devient un nœud de sélection :

```js
veins = n.out > 0.05 ? [0.92, 0.88, 0.82] : [0.18, 0.12, 0.1];  // ifgreater
band = n.out > 0.3 && !(n.out > 0.8) ? 1 : 0;                   // ifgreater, not, and, ifequal
```

- `a > b ? x : y` → `ifgreater(value1=a, value2=b, in1=x, in2=y)` ; `<` échange
  `value1`/`value2` ; `>=`/`<=` → `ifgreatereq` ; `==` → `ifequal` ; `!=`
  échange les branches.
- `&&`, `||`, `!` sur des comparaisons → nœuds booléens `and`, `or`, `not` ;
  une condition booléenne sélectionne via `ifequal` (variante `…B`).
- Sans sortie de nœud, `? :`, `&&` et `||` gardent leur comportement JavaScript
  (une seule branche évaluée).
- `if (n.out > 0.5)` est refusé : la valeur n'est connue qu'au rendu.

## Piloter le viewer

Un script peut charger une scène, régler le rendu, affecter des matériaux et
lancer le rendu. Ces opérations s'exécutent avec **Appliquer** ; la validation
en direct les vérifie sans les exécuter.

```js
await scene("./scenes/standard-shader-ball/standard-shader-ball.usda");
render.backend = "pathtracing";
render.depth = 6;

surface = new StandardSurface();
surface.base_color = [0.8, 0.1, 0.1];
for (const object of objects()) await assign(object, surface);

wood = await load("./scenes/mtlx-library/…/wood.mtlx");   // matériau chargé, modifiable
await assign("/World/Floor", wood);
await render(64);                                          // attend 64 échantillons
```

Lorsque `VITE_SCENE_ASSET_BASE_URL` est défini à la compilation, les chemins
`scenes/` et `examples/scenes/` des scripts sont résolus vers ce pack versionné :
scènes, matériaux, textures, maillages importés et champs NanoVDB. Les URL
externes restent inchangées. Sans configuration, les chemins restent locaux.
Les anciennes URL `localhost` ou `127.0.0.1` visant ces répertoires sont elles
aussi redirigées vers le pack configuré.
Les scripts générés à partir d'un matériau utilisent des chemins relatifs pour
les textures du pack, afin de suivre la configuration plutôt que de figer sa version.

| Fonction | Effet |
|---|---|
| `await scene(chemin)` | Charge une scène (USD, glTF) |
| `objects()` | Chemins des objets de la scène |
| `render.<paramètre> = valeur` | Paramètres de rendu (tableau suivant) |
| `await assign(objet, matériau)` | Affecte un shader de surface ou un `surfacematerial` du script (avec les nœuds en amont), ou un fichier `.mtlx` |
| `await load(chemin)` | Ajoute au script les nœuds d'un document `.mtlx` et retourne son matériau |
| `await render(n)` | Relance le rendu ; avec `n`, attend `n` échantillons du path tracer (ou son arrêt sur convergence ou budget de temps) |
| `await save("rendu.png")` | Enregistre le rendu affiché en PNG |
| `await save("aov.pfm")` | Enregistre l'AOV path tracing sélectionné (`render.view`) en PFM 32 bits |
| `await save("diagnostics.json")` | Enregistre le journal des diagnostics |
| `await save("materiau.mtlx", matériau)` | Enregistre le document MaterialX d'un matériau du script |
| `await save("scene.usda")` | Enregistre la scène des primitives du script et ses documents MaterialX |
| `log(…)`, `check(condition, "message")` | Message ; vérification qui arrête le script si la condition est fausse |

Les shaders d'extension de la priorité 12 s'emploient dans les deux backends :

```js
sky = new EnvironmentShader();
sky.model = "sky";                 // "gradient", "sky" ou "studio"
sky.animationSpeed = 18;           // rotation en degrés par unité de temps
await environment(sky.out);        // carte HDR + CDF utilisées par le path tracer

grade = new ImageShader();
grade.contrast = 1.08;
grade.saturation = 0.92;
grade.vignette = 0.28;
await postprocess(grade.out);      // après le rendu, aussi pour les AOV
```

Le shader d'image agit après le tone mapping intégré (`render.tonemap`) et ne modifie
pas l'accumulation path tracing. Les paramètres des deux terminaux sont actuellement
des valeurs littérales ; les connexions depuis d'autres nœuds ne sont pas encore évaluées.

| Paramètre `render.` | Valeurs |
|---|---|
| `backend` | `"raster"`, `"pathtracing"`, `"disney"` |
| `resolution` | 128, 256, 512, 1024, `"1024x768"` |
| `depth` | profondeur du path tracing, 0–64 |
| `quality` | qualité raster : `"interactive"`, `"reference"` |
| `environment`, `denoise` | booléens |
| `exposure`, `tonemap` | EV ; `"none"`, `"reinhard"`, `"acesFilmic"` (sans perte d'échantillons) |
| `view` | `"beauty"`, `"albedo"`, `"normal"`, `"depth"`, `"variance"`, `"emission"`, `"transmission"` |
| `adaptive` | échantillonnage adaptatif |
| `noiseTarget` | cible de bruit relative, 0,005–0,25 |
| `stopOnConvergence`, `timeBudget` | arrêt automatique à la cible ; budget de temps actif en secondes (0 : illimité) |
| `paused`, `compare` | pause ; comparaison brut/débruité (en pause, débruitage actif) |
| `temporalHistory` | échantillons gardés après un changement dynamique (0 : relance) |
| `memoryBudget` | budget mémoire GPU en Mio (0 : sans budget, textures et path tracer rétablis) |

Rendu progressif, scènes dynamiques et exploitation :

| Fonction | Effet |
|---|---|
| `stats()` | `{ backend, drawnBy, fallback, pathTracer, samples, adaptive, paused, elapsed, stopReason, samplesPerSecond, noise, maxNoise, variance, remaining, budgetRemaining, time, warnings, gpuMemory }` |
| `await converge(secondes)` | Attend l'arrêt du path tracer (`stopOnConvergence` ou `timeBudget` requis) |
| `await capture("x.png", { samples, shutter: [ouverture, fermeture], steps })` | Rendu path tracing de `samples` échantillons enregistré ; avec `shutter`, flou de mouvement sur l'intervalle |
| `await video("x.mp4", { start, end, fps, samples, shutter, steps })` | Vidéo MP4 ou WebM d'un intervalle ; `shutter` donne des décalages relatifs à chaque image en path tracing |
| `await importMesh("x.usda", "/World/Mesh")` | Importe la géométrie locale d'un maillage USD ; accepte aussi un OBJ indépendant (géométrie seule) ; voir les limites dans la [référence](SCRIPT_REFERENCE.md#animation-et-transformations) |
| `await loadVelocityField("x.nvdb", "vitesse")` | Charge une grille vectorielle NanoVDB pour un déformeur `Field` ; voir les limites dans la [référence](SCRIPT_REFERENCE.md#déformeurs-spatiaux-première-étape-p18) |
| `timeline()`, `time()`, `await setTime(t)` | Intervalle `{ start, end, fps }` d'une scène animée ; instant courant ; évaluation à un instant |
| `transform({ translate, rotate, scale })` | Matrice 4×4 (rotations X, Y puis Z en degrés) |
| `setTransform(objet, matrice)`, `setVisibility(objet, visible)` | Déplace, masque ou affiche un objet ; sans valeur, rétablit celle de la scène |
| `lights()`, `setLight(lumière, { intensity, exposure, color, transform })` | Lumières ; modification (sans valeur : rétablie) |
| `setCamera({ eye, target, fov, near, far, distance, projection })` | Place la caméra ; `fov` est vertical en degrés, `projection` vaut `"perspective"` ou `"orthographic"` |
| `sceneCameras()`, `await selectSceneCamera(path)` | Caméras importées et sélection d'une caméra de scène |
| `cameraViews()`, `await saveCameraView(name)`, `await goToCameraView(name, duration = 0)` | Liste, enregistre et applique un cadrage nommé, éventuellement avec transition |
| `await addCameraKeyframe(time)`, `await removeCameraKeyframe(time)`, `await setCameraTime(time)` | Ajoute/remplace ou supprime une clé caméra et évalue la timeline à un instant donné |
| `variants()`, `await setVariant(prim, set, variante)` | Variant sets ; sélection (recomposition) |
| `materialParameters(objet)`, `await setMaterialParameters(objet, { id: valeur })` | Paramètres en uniformes, modifiés sans recompilation |
| `capabilities()`, `diagnostics()` | Adaptateur, limites, support par backend et `mobile` (GPU mobile détecté) ; journal `{ level, code, message }` |

Les actions (`setTime`, `setTransform`, `setLight`...) s'exécutent dans l'ordre du script :
`await` est facultatif, mais une erreur non attendue arrête le script à la prochaine
synchronisation. `check` est ignorée par la validation en direct de l'éditeur, qui ne charge
pas les scènes ; les requêtes de scène (`objects()`, `lights()`...) y répondent comme pour une
scène vide après un `scene()`.

Dans le viewer, `save` et `video` téléchargent le fichier. En ligne de commande, ils l'écrivent
dans le dossier `--out` :

```bash
npm run script -- mon-script.js|dossier [autre.js ...] --out sortie [--xml materiau.mtlx] [--timeout ms] [--gpu high-performance|low-power|default] [--headed] [--static dist]
```

Le script s'exécute dans Chrome/Edge avec WebGPU (`MX_CHROME` désigne
l'exécutable) devant un serveur Vite local ; `--xml` écrit aussi le matériau du
script. Avec plusieurs scripts, chacun s'exécute dans une page neuve et écrit
dans `sortie/<nom du script>` ; la commande échoue si l'un d'eux échoue. `--gpu`
choisit l'adaptateur : le GPU dédié par défaut, comme `npm run bench:engine`. Sur la
machine de mesure, le path tracing y est 4,5 à 8 fois plus rapide que sur l'iGPU Intel.
`--static dist` sert l'application compilée (`npm run build:static`) au lieu du serveur
Vite : à préférer pour les longs rendus vidéo, que Vite peut interrompre en réoptimisant
une dépendance chargée à la demande.
Toutes les 10 s, la commande affiche la progression : pendant `video()`, l'image en
cours sur le total, le temps par image, le temps écoulé et le temps restant estimé
(`[progression] p42.mp4 : image 120 / 600 (19.8 %), 2.41 s/image, écoulé 4 min 47 s, reste ~19 min 17 s`).

Un script qui n'utilise aucune de ces fonctions garde le comportement simple :
**Appliquer** affecte son matériau à l'objet sélectionné.

Les paramètres de connexion et de grille se trouvent dans **View → Settings →
Remote**. Le panneau **Remote** conserve le lancement et un raccourci
**Settings** vers ces réglages. Il exécute le script sur un serveur GPU et
affiche son rendu au fil de la progression : voir [REMOTE_RENDER.md](REMOTE_RENDER.md).
Son mode **Grille de rendu** répartit les échantillons d'une scène statique entre
plusieurs serveurs GPU, avec assemblage HDR et reprise des lots ; voir
[RENDER_GRID.md](RENDER_GRID.md). Dans ce mode, le script prépare seulement la
scène : les appels de rendu et d'export sont pilotés par la grille.

## Créer une scène de primitives

Sans fichier USD, un script construit sa scène avec des primitives (`Sphere`, `Cube`,
`Cylinder`, `Cone`, `Capsule`, `Torus`, `Plane`, `Disk`) qu'il modifie comme des nœuds :

```js
paper = new StandardSurface();
paper.base_color = [0.87, 0.76, 0.55];

sheet = new Plane({ width: 2.4, length: 1.5, resolution: 240, material: paper });
// Enroule les extrémités : chaque sommet est déplacé, les normales sont recalculées.
sheet.deform = (p, uv, n) => Math.abs(p[0]) < 0.72 ? p : [Math.sign(p[0]) * 0.72, 0.1, p[2]];
ball = new Sphere();
ball.radius = 0.3;
ball.translate = [0, 0.3, 0];

await render(64);
ball.translate = [0, 0.8, 0];      // déplacé sans recharger la scène
await render(64);
await save("scene.usda");          // couche USD et documents MaterialX
```

Les primitives forment une scène USD en mémoire qui remplace la scène chargée. Elle est
reconstruite quand une forme, un matériau ou une déformation change, et seulement déplacée
quand `translate`, `rotate`, `scale` ou `visible` changent. `save("….usda")` l'écrit avec un
document `.mtlx` par matériau ; le fichier se recharge ensuite avec `scene(...)` comme une scène
ordinaire. La [référence](SCRIPT_REFERENCE.md#primitives-scène-par-script) liste les classes et
leurs propriétés.

![Parchemin : feuille déformée et matériau procédural](images/p8/parchemin.png)

Une première étape de la priorité 18 ajoute les piles de déformeurs spatiaux
partageables : voir [p18-deformers.js](../examples/scripts/p18-deformers.js) et
la [référence](SCRIPT_REFERENCE.md#déformeurs-spatiaux-première-étape-p18).
Le viewer évalue les piles compatibles sur GPU ; les positions sont relues pour
recalculer les normales et tangentes et actualiser les géométries de rendu.
L'export USD conserve aussi des échantillons calculés sur CPU.
L'exemple [p18-animated-wind.js](../examples/scripts/p18-animated-wind.js) anime
un champ de vent 3D et enregistre une [vidéo raster](images/p18/p18-animated-wind.mp4),
une [vidéo path tracing avec flou](images/p18/p18-animated-wind-blur.mp4) et un
[USD](images/p18/p18-animated-wind.usda).
Le [ruban animé](../examples/scripts/p18-animated-ribbon.js) produit aussi une
[vidéo raster](images/p18/p18-animated-ribbon.mp4), une
[vidéo path tracing avec flou](images/p18/p18-animated-ribbon-blur.mp4) et un
[USD](images/p18/p18-animated-ribbon.usda).
L'exemple [p18-imported-lattice.js](../examples/scripts/p18-imported-lattice.js)
anime un maillage importé et enregistre sa [vidéo](images/p18/p18-imported-lattice.mp4)
ainsi qu'une [vidéo path tracing avec flou de mouvement](images/p18/p18-imported-lattice-blur.mp4)
et son [USD](images/p18/p18-imported-lattice.usda).
L'exemple [p18-materialx-field.js](../examples/scripts/p18-materialx-field.js)
anime un champ MaterialX et produit une [vidéo](images/p18/p18-materialx-field.mp4)
et un [USD](images/p18/p18-materialx-field.usda).
L'exemple [p18-nanovdb-field.js](../examples/scripts/p18-nanovdb-field.js)
utilise un champ NanoVDB de vitesses intégré sur plusieurs pas et produit une
[vidéo](images/p18/p18-nanovdb-field.mp4) et un [USD](images/p18/p18-nanovdb-field.usda).
La barre de temps de la vue apparaît pour une scène ou un matériau animé ;
elle permet de lire, arrêter et choisir l'instant.

Les exemples [cascade et embruns](../examples/scripts/p20-waterfall.js) et
[étincelles à traînées](../examples/scripts/p20-sparks.js) utilisent des
systèmes de particules GPU et exportent des vidéos raster et path tracing avec
obturateur. Voir les propriétés et limites dans la
[référence](SCRIPT_REFERENCE.md#systèmes-de-particules).

## Décor égyptien entièrement procédural

[egypte-stele.js](../examples/scripts/egypte-stele.js) construit une stèle de
calcaire brun clair aux bords arrondis et érodés, dans un décor de sable,
colonnes, obélisques et pyramides. Le matériau utilise uniquement des nœuds
MaterialX standard : bruits multi-échelles, rugosité, microrelief et déplacement
négatif pour les gravures. Aucun fichier image ni aucune police ne sont chargés.
L'inscription **MEMORIA**, le disque solaire ailé, l'ankh et l'encadrement sont
des distances analytiques ; les motifs sont décoratifs, pas une traduction
hiéroglyphique.

```bash
npm run script -- examples/scripts/egypte-stele.js --out renders/egypte --timeout 1800000
```

Le script exporte `stele-calcaire.mtlx`, `egypte.usda` et ses matériaux, une vue
raster `egypte.png` (également `egypte-raster.png`) et un gros plan raster
`stele-detail.png`. Il est aussi accessible dans la liste des scripts du viewer.
Les gravures utilisent les **UV** de la face avant du `Cube` : U de gauche à
droite et V de bas en haut, entre 0 et 1. La stèle mesure 2,10 de large,
3 de haut et 0,48 d'épaisseur ; la face gravée regarde +Z, un masque de normale
exclut les autres faces. Les bruits de pierre sont en espace monde.
Pour réutiliser le matériau, conserver cette orientation et ces UV.
Activer le déplacement et subdiviser suffisamment le support pour
résoudre les traits (résolution 256 par face dans l'exemple sur ordinateur).
Les coins réellement usés sont construits par `deform` dans le script :
le matériau seul ne remplace pas cette géométrie.

### Variante centrée sur la stèle

[egypte-stele-gros-plan.js](../examples/scripts/egypte-stele-gros-plan.js)
construit une **autre scène indépendante**, cadrée sur la stèle et son socle.
La pierre beige, mate et poreuse combine des variations minérales, de petites
cavités cellulaires et une érosion multi-échelle. Les creux et l'irrégularité
de surface sont de vrais déplacements du maillage, pas seulement des couleurs.
La photographie de référence n'est ni chargée ni incorporée au matériau.

```bash
npm run script -- examples/scripts/egypte-stele-gros-plan.js --out renders/egypte-gros-plan --timeout 1800000
```

Cette variante exporte `stele-gros-plan.usda`, ses matériaux,
`stele-calcaire-grave.mtlx` et `stele-gros-plan.png` (raster).
Les paramètres `engravingDepth` et `strokeRadius` du script contrôlent les
gravures : profondeur de 0,045 unité, contre 0,012 dans la vue d'ensemble,
et largeur maximale de 0,064 unité, contre 0,036. Les épaules sont inclinées,
les fonds plus larges et les lèvres légèrement ébréchées. Le `Cube` est
subdivisé à 320 par face sur ordinateur (192 sur mobile).
Les UV et l'orientation +Z suivent les mêmes conventions que la vue d'ensemble ;
l'épaisseur locale de cette stèle est de 0,54 unité. Cette variante isole la
face gravée par sa position locale +Z, indépendamment de l'inclinaison des
normales des cavités. L'usure du contour reste limitée à une bande périphérique,
pour ne pas onduler régulièrement toute la face.

## Scripts de validation des priorités

[examples/scripts](../examples/scripts) contient un script par priorité de
[ROADMAP_DONE.md](ROADMAP_DONE.md), sur des scènes exigeantes. Les commandes
`save`, `capture` et `video` des exemples sont commentées par défaut : les
décommenter pour produire les images, vidéos ou autres fichiers mentionnés
dans cette documentation. Les scripts vérifient aussi par `check` les
comportements mesurables (arrêt sur convergence, réduction des textures,
repli raster...) :

| Script | Contenu |
|---|---|
| `p1-progressive-rendering.js` | 17 lumières rectangulaires : convergence uniforme et adaptative à 8 %, budget de temps, six AOV en PNG et PFM, comparaison brut/débruité, exposition et tonemapping |
| `p2-library-api.js` | Shader ball : six matériaux de la bibliothèque × trois backends × deux résolutions, captures déterministes |
| `p3-material-editing.js` | Marbre procédural profond (bruits imbriqués, conditions par pixel), nodegraph importé et retouché, matériau courant → script, paramètres en uniformes |
| `p4-path-tracer-acceleration.js` | Sept scènes du banc : chargement, première image, débit, rechargement par les caches ; guidage des lumières ; HDR |
| `p5-dynamic-scenes.js` | Scène animée : séquences raster et path tracing, variant, overrides, paramètres, historique temporel, flou de mouvement |
| `p6-volumes-effects.js` | Volumes NanoVDB, brouillard, prisme dispersif, subsurface multi-échelle, cheveux, foule instanciée |
| `p7-robustness.js` | Capacités, erreurs prévisibles, scène précompilée figée, budget mémoire jusqu'au repli raster puis retour, journal |
| `p8-primitives.js` | Scène de primitives matérialisées sans fichier USD : raster et path tracing, déplacement sans rechargement, forme et matériau modifiés, export USD, suppression |
| `p8-parchemin.js` | Feuille enroulée par `deform` et matériau procédural de vieux parchemin aux bords abîmés |
| `p17-water.js`, `p17-lava.js`, `p17-fire.js`, `p17-smoke.js`, `p17-clouds.js` | Matériaux procéduraux animés en raster et path tracing ; feu (avec braises émissives) et lave éclairent la scène par `PointLight` en raster, par leur seule émission en path tracing |
| `p17-cloud-profiles.js`, `p17-surface-presets.js` | Profils cumulus/stratus/cirrus et presets glace/boue/sable mouillé |
| `p17-fire-smoke-light.js`, `p17-caustics.js` | Fumée superposée à la flamme et éclairée par son seul volume émissif ; caustiques physiques au fond de l'eau à 256, 1 024 et 4 096 échantillons |

```bash
npm run script -- examples/scripts --out renders/validation --timeout 7200000
```

Dans le viewer, la liste **Scene creation scripts** de **Scene and project**
charge et exécute immédiatement le script sélectionné, puis affiche le rendu ;
ses messages s'affichent
pendant l'exécution et les fichiers enregistrés sont téléchargés.

## Éditeur

- **Colorisation** : nœuds, variables, entrées, sorties, fonctions du viewer ;
  une entrée ou un paramètre de rendu inconnu est souligné en rouge.
- **IntelliSense** (automatique ou Ctrl+Espace) : classes après `new`, variantes
  dans `new Mix("`, entrées et sorties après `variable.` (les sorties en premier
  à droite d'un `=`), paramètres et valeurs après `render.`, fonctions après
  `Math.`, et fonctions du viewer (`scene`, `assign`...).
- **Helpers de valeurs** : sur une ligne `noeud.entree = valeur`, un contrôle
  adapté au type modifie la valeur : sélecteur de couleur, case à cocher,
  curseur et champ numérique (bornes du NodeDef), liste pour les `enum`,
  composantes des vecteurs.
- **Script → XML** / **XML → Script** : conversion dans les deux sens.
- **Material** : convertit le matériau de l'objet sélectionné en script, tel que
  le moteur l'a résolu (valeurs modifiées dans l'interface comprises, textures en
  URL absolues), y compris sur les scènes précompilées. Appliquer ce script
  redonne le même rendu.
- **Run** (Ctrl+Entrée) : exécute le script ; s'il ne pilote pas le
  viewer (voir plus haut), remplace le matériau de l'objet sélectionné.
  Sur une scène source (USD, glTF), la scène est rechargée avec le document.
  Sur une scène précompilée, le document est compilé à la volée dans le
  navigateur sur un quad sonde (comme `npm run compile:scenes` pour la
  bibliothèque, sans écrire de paquet) puis lié à l'objet ; raster et path
  tracer l'utilisent. Les textures relatives sont résolues par rapport à la
  page du viewer.
- **.mtlx** télécharge le document ; Échap ferme l'éditeur.

L'éditeur est construit sur CodeMirror 6 (chargé à la première ouverture) : historique
d'annulation, recherche (Ctrl+F), repliage, appariement des parenthèses. Les boutons de
sa barre d'outils sont des icônes ; leur nom et leur raccourci s'affichent au survol.

- **Info-bulles** : au survol d'une classe, d'une entrée ou d'une sortie, type, valeur
  par défaut, plage, `enum` et NodeDef ; au survol d'une fonction du viewer, de
  `render.<paramètre>` ou de `Math.<fonction>`, leur documentation.
- **Erreurs** soulignées à la ligne fautive, avec un marqueur dans la marge.
- **Exécution** : ▶ (Ctrl+Entrée) exécute ; **Pause / Resume** (F6) suspend le script
  avant sa prochaine instruction **et** l'accumulation du path tracer, y compris pendant un
  `await render(n)` ; **Stop** (Maj+F5) interrompt le script, même pendant une opération du
  viewer. La ligne en cours d'exécution est surlignée.
- **Débogueur** (F5) : un clic dans la marge gauche pose un point d'arrêt. Le script s'y arrête,
  l'onglet **Variables** montre les variables du script, puis **Step** (F10) ou
  **Continuer** (F8). Les fonctions non `async` du script s'exécutent sans pause.
- **Onglets** : **Console** (messages `log` horodatés, erreurs avec lien vers la ligne),
  **Variables**, **Graph**, **XML**.
- **Graphe** (litegraph) : le graphe du script, mis à jour à chaque validation. Les valeurs
  se modifient dans les nœuds, et un lien tiré d'une sortie vers une entrée (ou détaché)
  **réécrit le script** (`noeud.entree = …`, Ctrl+Z pour annuler) ; un lien **lâché dans le
  vide** crée le nœud à son autre extrémité, choisi dans une liste filtrée par type (depuis une
  sortie : un nœud qu'elle alimente ; depuis une entrée : un nœud qui l'alimente) ; clic droit :
  ajouter une entrée ou un nœud en amont ; double-clic : ligne qui crée le nœud. Seuls les nœuds
  affectés à une variable (`x = new …()`) sont modifiables ainsi.
- **My scripts** : scripts nommés enregistrés dans le navigateur (IndexedDB, Ctrl+S),
  import et export de fichiers `.js`. Le script en cours est conservé d'une visite à l'autre.
- **Partage** : l'icône lien copie une adresse `#script=…` (script compressé). Elle ouvre
  l'éditeur avec ce script **sans l'exécuter**.
- **Modèles** : dans le script de matériau, seuls les modèles de matériau sont
  proposés ; dans le script de scène, les modèles de scène restent disponibles.

## Import des documents MaterialX

Un script n'a pas de `nodegraph` : l'import les **aplatit**. Les nœuds des
graphes rejoignent le script (préfixés par le nom du graphe en cas de conflit,
ex. `NG_img`), les sorties de graphe (`nodegraph="NG" output="out"`) se
connectent au nœud qui les produit, et les entrées d'interface (`interfacename`)
sont remplacées par leur valeur ou leur connexion. Les `fileprefix` imbriqués
sont appliqués aux chemins de texture, le `colorspace` des textures est
conservé, et les versions explicites de NodeDef (`nodedef="…_100"`) sont
respectées. Les éléments sans effet sur l'ombrage (`look`, `materialassign`,
`backdrop`...) sont ignorés.

Un nœud dont le NodeDef est **défini dans le document** (`<nodedef>` +
`<nodegraph nodedef="…">`) est remplacé par les nœuds de son implémentation,
préfixés par le nom de l'instance en cas de conflit ; ses entrées, ou à défaut
les valeurs par défaut du NodeDef, alimentent l'interface du graphe. Le script
ne contient ainsi que des nœuds des bibliothèques standard. Une implémentation
en code source ou récursive est refusée avec un message explicite.

Les **`<xi:include>`** sont intégrés avant la conversion (`inlineIncludes`) :
chaque document inclus n'est lu qu'une fois et ses `fileprefix` deviennent
absolus, pour que ses textures restent résolues par rapport à son propre
dossier. Dans l'éditeur, les `href` relatifs d'un XML collé sont résolus par
rapport à la page du viewer.

Le relevé historique de `scenes/mtlx-library` (804 documents convertis sur 869)
ne constitue pas une mesure courante de prise en charge des NodeDefs. La
configuration du moteur charge `nprlib`, et `viewdirection` possède un
abaissement WGSL ; cela ne garantit pas pour autant la prise en charge de tous
les graphes ni des autres backends. Voir l'[inventaire par NodeDef et backend](MATERIALX_COMPATIBILITY.md).

## Code

- [src/materialx/script-api.ts](../src/materialx/script-api.ts) : bibliothèque de
  NodeDefs, exécution des scripts (instrumentation des lignes, arrêt, pauses du
  débogueur), conversions XML ⇄ script.
- [src/materialx/script-editor.ts](../src/materialx/script-editor.ts) : langage
  (colorisation, complétions, info-bulles, réécriture des entrées depuis le graphe)
  et intégration de l'éditeur.
- [src/materialx/script-editor-view.ts](../src/materialx/script-editor-view.ts) :
  éditeur CodeMirror, exécution, débogueur, onglets, rendu distant.
- [src/materialx/script-store.ts](../src/materialx/script-store.ts) : brouillon,
  Mes scripts (IndexedDB), ouverture des anciens liens de partage ;
  [script-templates.ts](../src/materialx/script-templates.ts) : modèles.
- [src/ui/node-graph-view.ts](../src/ui/node-graph-view.ts) : vue litegraph
  (`@comfyorg/litegraph` 0.17.2, version figée : le paquet n'est plus publié),
  partagée avec la boîte de dialogue « Graphe du matériau ».

## Tests

```bash
npx vitest run tests/materialx/script-api.test.ts tests/materialx/script-editor.test.ts
npm run test:playwright        # Chromium headless
npm run test:playwright:demo   # navigateur visible et ralenti
```

L'application du matériau n'est testée que si le navigateur expose WebGPU
(ignorée en headless).
