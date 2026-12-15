# Pistes d'évolution du moteur

Le moteur sait déjà charger des scènes USD variées, compiler des graphes
MaterialX multi-matériaux, rendre avec des backends raster et path tracing, et
valider la fidélité des BSDF sur GPU. Les prochaines évolutions doivent donc
prioriser la transformation de ce socle technique en outil de rendu complet,
mesurable, réutilisable et extensible.

Les priorités terminées et leur historique sont regroupés dans
[ROADMAP_DONE.md](ROADMAP_DONE.md). L'alignement sur MaterialX 1.39.6 est
achevé ; son bilan est archivé dans la section de la priorité 28.
Les limites connues sont recensées dans
[INTEGRATION.md](INTEGRATION.md#limites-connues).

Les priorités suivantes visent à passer d'un moteur de rendu MaterialX à un
outil de création : construire des scènes, explorer et documenter les nœuds,
étendre MaterialX à de nouveaux types de shaders, exporter le résultat et
continuer à optimiser le runtime livré au navigateur.

## Priorité 40 : serveur de rendu disponible comme service Windows

Implémentation disponible via `npm run render:service` :
[installation et exploitation](WINDOWS_RENDER_SERVICE.md).
Le wrapper SCM, les configurations privées et le refus du rendu logiciel sont
en place. La validation réelle en session 0 et après redémarrage reste à faire
sur une machine administrable ; cette priorité n'est donc pas encore archivée
parmi les priorités terminées.

Le serveur de rendu distant doit pouvoir être installé et exploité comme un
véritable service Windows, y compris en mode worker de la
[grille de rendu](RENDER_GRID.md), sans terminal ni session utilisateur ouverte.
Le service du tunnel HTTPS ne remplace pas celui du serveur de rendu.

- Fournir les commandes d'installation, désinstallation, démarrage, arrêt et
  redémarrage, avec démarrage automatique au démarrage de Windows et reprise
  après défaillance.
- Définir le compte de service et la configuration persistante : chemins de
  Node.js, Chrome et `dist/`, port, GPU, options de rendu et authentification.
  Protéger les jetons et ne pas les exposer dans les journaux.
- Vérifier réellement l'accès GPU et WebGPU de Chrome depuis un service
  Windows (session 0), après redémarrage et sans utilisateur connecté.
  Signaler explicitement une incompatibilité ; ne pas substituer silencieusement
  un rendu logiciel.
- Assurer un arrêt propre des tâches et des processus Chrome enfants, des
  journaux consultables et un état de santé accessible pour le diagnostic.
- Documenter l'installation, la mise à jour et le dépannage dans
  [REMOTE_RENDER.md](REMOTE_RENDER.md), ainsi que la configuration d'un service
  par GPU dans le guide de grille. Valider un rendu distant de bout en bout
  après redémarrage de Windows, puis les commandes d'arrêt et de reprise.


## Priorité 43 : démonstrations vitrines

Dans la lignée de la [priorité 42](ROADMAP_DONE.md#priorité-42--reproduction-fidèle-de-la-visualisation-de-référence), produire des animations originales et
spectaculaires qui montrent la puissance du moteur local en combinant
plusieurs fonctionnalités dans une même scène. Chaque démonstration fait
l'objet d'un script `examples/scripts/p43-*.js`, d'une image et d'une vidéo
référencées ici. Les manques découverts en chemin (primitives, nœuds, API de
script) sont traités comme des évolutions réutilisables du moteur, pas comme
des contournements propres à la démonstration.

Démonstrations proposées, par ordre de priorité :

1. **Orgue de lumière** : la partition de la priorité 42 pilote des tuyaux
   d'orgue en verre ou en métal ; chaque note déclenche une colonne de feu ou
   d'étincelles ([feu](../examples/scripts/p17-fire.js),
   [étincelles](../examples/scripts/p20-sparks.js)) qui éclaire la scène et
   projette des caustiques sur le sol. *Montre* le son synchronisé, la lumière
   volumétrique émissive, les caustiques et les particules.
4. **Coucher de soleil sur océan procédural** : vagues et terrain déplacés,
   [nuages volumétriques](../examples/scripts/p17-clouds.js) éclairés par un
   soleil qui descend, [cascade](../examples/scripts/p20-waterfall.js) au
   premier plan ; timelapse rendu sur la [grille de rendu](RENDER_GRID.md).
   *Montre* les volumes, le displacement, l'environnement et le rendu
   distribué.
6. **Animal à fourrure sous le vent** : une fourrure qui ondule sous un vent
   animé ([vent](../examples/scripts/p18-animated-wind.js),
   [poils](../examples/scripts/p21-short-fur.js)), en contre-jour pour faire
   ressortir la diffusion dans les poils. *Montre* les poils, la déformation
   animée et l'éclairage physique.
7. **Spectrogramme en paysage** : une musique devient un terrain 3D
   (fréquence → hauteur, temps → profondeur) survolé par la caméra ; les pics
   se transforment en [lave](../examples/scripts/p17-lava.js). *Montre* le plan
   adaptatif (`maxEdgeLength`), le displacement et l'analyse audio.
8. **Bougie et parchemin** : une bougie (feu et fumée) éclaire un
   [parchemin](../examples/scripts/p8-parchemin.js) ; le texte s'y écrit à
   l'encre, puis le parchemin brûle selon un masque procédural qui progresse.
   *Montre* la lumière issue d'un volume et les matériaux animés.
9. **Réaction en chaîne** : une bille tombe, renverse des dominos en verre,
   allume une mèche et déclenche un feu d'artifice d'étincelles, avec un son
   synchronisé sur chaque impact. *Montre* les scènes dynamiques, le graphe de
   scène, les particules et le son.
10. **Traversée de nébuleuse** : la caméra traverse une nébuleuse émissive
    ([champ NanoVDB](../examples/scripts/p18-nanovdb-field.js)) parsemée
    d'étoiles en particules, rendue en haute résolution sur la grille.
    *Montre* les volumes lourds et le rendu distribué.
13. **Vitrail au lever du jour** : le soleil tourne et la lumière colorée d'un
    vitrail se déplace dans une nef chargée de poussière volumétrique.
16. **Corrosion accélérée** : un objet métallique neuf rouille, se patine puis
    se couvre de mousse en timelapse, par mélange progressif de matériaux
    MaterialX.
17. **Piano mécanique en verre** : des marteaux frappent des cordes
    lumineuses qui vibrent (déformation en sinus amorti), avec des caustiques
    sous l'instrument.
18. **Gouttes de pluie musicales** : chaque note fait tomber une goutte qui
    crée des ondes concentriques sur une surface d'eau, avec réfraction et
    reflets superposés.
19. **Figures de Chladni** : du sable en particules sur une plaque vibrante
    dessine des figures de Chladni qui changent selon la note jouée.
20. **Maquette miniature** : une petite ville en profondeur de champ très
    courte (effet maquette) ; le jour devient nuit et les fenêtres s'allument
    une à une.
22. **Écriture lumineuse** : un trait lumineux (le `Tube` de la priorité 42)
    écrit un texte en 3D dans l'espace et laisse retomber des braises.
23. **Plan-séquence** : 30 secondes sans coupe, une seule trajectoire de
    caméra qui traverse feu, eau, nuages, fourrure et verre, puis se termine
    sur un rendu toon.

Recommandations : l'orgue de lumière offre le meilleur impact pour l'effort,
car il réutilise directement la priorité 42 ; le sablier est la démonstration
technique la plus marquante ; la comparaison des trois rendus est la plus
convaincante en présentation. Parmi les pistes suivantes, les gouttes de pluie
musicales prolongent la priorité 42 à moindre coût, la statue de glace est très
démonstrative en path tracing, et le prisme est la plus ambitieuse.

## Vérifications d'exploitation de la grille de rendu

La priorité 39 est implémentée ; son historique et son rendu sont dans
[ROADMAP_DONE.md](ROADMAP_DONE.md). La procédure d'installation et les limites
sont détaillées dans [RENDER_GRID.md](RENDER_GRID.md).

Le scénario demandé de deux GPU locaux comme deux serveurs indépendants est
validé. Restent à vérifier sur un environnement adapté :

- l'installation et le lancement sous Linux ;
- deux machines physiques, leurs connexions réseau et le proxy HTTPS public ;
- le débit sur des rendus substantiels, incluant transferts et assemblage.
  Le petit test bi-GPU ne montre pas d'accélération.

Pour chaque priorité terminée, fournir un script d'exemple dans
`examples/scripts/`, accessible depuis le menu Scripts, et intégrer son rendu
dans la section correspondante de [ROADMAP_DONE.md](ROADMAP_DONE.md).
