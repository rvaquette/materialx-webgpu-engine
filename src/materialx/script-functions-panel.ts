interface ScriptFunctionReference {
  name: string;
  category: string;
  description: string;
  example: string;
}

export const SCRIPT_FUNCTION_REFERENCES: readonly ScriptFunctionReference[] = [
  { name: 'scene', category: 'Scène', description: 'Charge une scène USD, glTF ou précompilée.', example: 'await scene("./scenes/standard-shader-ball/standard-shader-ball.usda");' },
  { name: 'objects', category: 'Scène', description: 'Liste les chemins des objets de la scène.', example: 'log(objects());' },
  { name: 'importMesh', category: 'Scène', description: 'Importe un maillage USD ou OBJ comme objet scriptable. En option, raffine ses arêtes (maxEdgeLength) près d’une boîte (within), pour un déformeur plus fin que le maillage.', example: 'mesh = await importMesh("objet.obj", "/World/Mesh", { maxEdgeLength: 0.001, within: { min: [-1, 0, -1], max: [1, 0.2, 1] } });' },
  { name: 'scoreImage', category: 'Scène', description: 'Grave une partition MusicXML/MXL ; l’animation peut être limitée à un extrait et utiliser une texture de papier.', example: 'score = await scoreImage("./examples/music/p41-score.musicxml", { animation: true, paperTexture: "./examples/music/paper001-color.jpg" });\ntexture = new Image();\ntexture.file = score.image;' },
  { name: 'soundtrack', category: 'Animation', description: 'Joue un shader de son WGSL (mainSound, notes de partition, instruments) sur la timeline et dans les vidéos.', example: 'sound = new SoundShader();\nsound.notes = score.animation.notes;\nsound.code = `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.6 * scoreInstrument(PIANO, samp)); }`;\nawait soundtrack(sound);' },
  { name: 'soundAnalysis', category: 'Animation', description: 'Analyse un SoundShader : niveau et spectre (0 à 1) à chaque instant, identiques en lecture et en export. En WGSL : propriété sound d’une ImplicitSurface ou d’une Simulation, puis audioLevel(time) et audioSpectrum(time, x).', example: 'analysis = await soundAnalysis(sound);\nlog(analysis.level(2.5), analysis.spectrum(2.5, 0.1), analysis.frequency(0.1));' },
  { name: 'roomAcoustics', category: 'Animation', description: 'Acoustique de la scène par lancer de rayons sonores sur ses maillages et leurs matériaux : temps de réverbération RT60 en trois bandes (250, 1000, 4000 Hz). La propriété room d’un SoundShader fait entendre cette réverbération.', example: 'room = await roomAcoustics({ source: [0, 1.6, 0], rays: 6000 });\nlog(room.rt60, room.escaped);\nsound.room = { source: [0, 1.6, 0] };' },
  { name: 'physics', category: 'Animation', description: 'Simule avec Rapier des tissus mobiles et des corps mous (gelée, ballon) et renvoie un maillage animé par corps. Obstacles : objets de la scène, éventuellement animés.', example: 'const [drap] = await physics({ bodies: [{ type: "cloth", size: 2, position: [0, 2, 0], pin: "topCorners", vertical: true }], wind: [0, 0, 3], duration: 2 });\ndrap.color = "#aa2233";' },
  { name: 'loadVelocityField', category: 'Scène', description: 'Charge une grille vectorielle NanoVDB pour les déformations.', example: 'velocity = await loadVelocityField("champ.nvdb", "vitesse");' },
  { name: 'transform', category: 'Scène', description: 'Construit une matrice de transformation ; rotations en degrés.', example: 'pose = transform({ translate: [1, 0, 0], rotate: [0, 45, 0], scale: 1 });' },
  { name: 'setTransform', category: 'Scène', description: 'Modifie la transformation d’un objet ; sans matrice, restaure sa transformation.', example: 'await setTransform("/World/objet", transform({ translate: [1, 0, 0] }));' },
  { name: 'setVisibility', category: 'Scène', description: 'Masque ou affiche un objet ; sans valeur, restaure sa visibilité.', example: 'await setVisibility("/World/objet", false);' },
  { name: 'variants', category: 'Scène', description: 'Liste les ensembles de variantes et leur sélection.', example: 'log(variants());' },
  { name: 'setVariant', category: 'Scène', description: 'Sélectionne une variante USD.', example: 'await setVariant("/World/objet", "finish", "metal");' },
  { name: 'load', category: 'Matériaux', description: 'Charge un document MaterialX dans le script.', example: 'surface = await load("materiau.mtlx");' },
  { name: 'loadScriptModule', category: 'Matériaux', description: 'Charge une bibliothèque de fonctions de script isolée.', example: 'bibliotheque = await loadScriptModule("./script-modules/onelvxe-textures.js");' },
  { name: 'material', category: 'Matériaux', description: 'Importe le matériau courant d’un objet pour le modifier.', example: 'surface = material("/World/objet");\nawait assign("/World/objet", surface);' },
  { name: 'node', category: 'Matériaux', description: 'Retrouve un nœud du script par son nom.', example: 'surface = node("surface");' },
  { name: 'assign', category: 'Matériaux', description: 'Affecte un matériau à un objet de la scène.', example: 'surface = new StandardSurface();\nsurface.base_color = [0.8, 0.4, 0.2];\nawait assign("/World/objet", surface);' },
  { name: 'expose', category: 'Matériaux', description: 'Expose une entrée littérale dans les paramètres du script exécuté.', example: 'surface = new StandardSurface();\nexpose(surface, "base_color", "Couleur");' },
  { name: 'materialParameters', category: 'Matériaux', description: 'Liste les paramètres exposés du matériau d’un objet.', example: 'log(materialParameters("/World/objet"));' },
  { name: 'setMaterialParameters', category: 'Matériaux', description: 'Modifie des paramètres exposés sans recompilation.', example: 'await setMaterialParameters("/World/objet", { "surface:base_color": [0.8, 0.4, 0.2] });' },
  { name: 'environment', category: 'Shaders', description: 'Active un shader d’environnement.', example: 'sky = new EnvironmentShader();\nsky.model = "sky";\nawait environment(sky.out);' },
  { name: 'postprocess', category: 'Shaders', description: 'Active un shader de post-traitement.', example: 'grade = new ImageShader();\nawait postprocess(grade.out);' },
  { name: 'aov', category: 'Shaders', description: 'Sélectionne une sortie AOV du path tracer.', example: 'output = new AovShader();\nawait aov(output.out);' },
  { name: 'lightFilter', category: 'Shaders', description: 'Applique un filtre à une lumière spot du path tracer.', example: 'filter = new LightFilterShader();\nfilter.lightPath = "/World/Spot";\nawait lightFilter(filter.out);' },
  { name: 'scatter', category: 'Shaders', description: 'Répartit un prototype sur une surface scriptée.', example: 'surface = new Plane();\nprototype = new Sphere({ radius: 0.1 });\nsettings = new ScatterShader();\nsettings.surfacePath = surface.path;\nsettings.prototypePath = prototype.path;\nsettings.density = 2;\nawait scatter(settings.out);' },
  { name: 'render', category: 'Rendu et export', description: 'Configure le rendu et attend une image ou un nombre d’échantillons.', example: 'render.backend = "pathtracing";\nawait render(64);' },
  { name: 'stats', category: 'Rendu et export', description: 'Retourne les statistiques du rendu courant.', example: 'log(stats());' },
  { name: 'converge', category: 'Rendu et export', description: 'Attend la convergence ou le budget de temps du path tracer.', example: 'render.backend = "pathtracing";\nrender.stopOnConvergence = true;\nawait converge(600);' },
  { name: 'save', category: 'Rendu et export', description: 'Exporte une image, un matériau, une scène ou des diagnostics.', example: '// await save("rendu.png");' },
  { name: 'capture', category: 'Rendu et export', description: 'Enregistre un rendu path tracing indépendant de l’accumulation affichée.', example: '// await capture("rendu.png", { samples: 64 });' },
  { name: 'video', category: 'Rendu et export', description: 'Exporte une animation en MP4 ou WebM, avec obturateur pour le flou de mouvement en path tracing.', example: '// await video("animation.mp4", { start: 0, end: 24, fps: 24, samples: 4, shutter: [-4, 0], steps: 4 });' },
  { name: 'timeline', category: 'Animation', description: 'Retourne l’intervalle et la cadence de la scène animée.', example: 'log(timeline());' },
  { name: 'time', category: 'Animation', description: 'Retourne le code temporel courant.', example: 'log(time());' },
  { name: 'setTime', category: 'Animation', description: 'Évalue la scène à un code temporel donné.', example: 'await setTime(12);' },
  { name: 'lights', category: 'Lumières et caméra', description: 'Liste les lumières de la scène.', example: 'log(lights());' },
  { name: 'setLight', category: 'Lumières et caméra', description: 'Modifie une lumière ; sans paramètres, restaure ses valeurs.', example: 'await setLight("/World/Lights/Key", { intensity: 10, color: [1, 0.8, 0.6] });' },
  { name: 'setCamera', category: 'Lumières et caméra', description: 'Place et configure la caméra.', example: 'await setCamera({ eye: [3, 2, 5], target: [0, 0, 0], fov: 40 });' },
  { name: 'sceneCameras', category: 'Lumières et caméra', description: 'Liste les caméras importées de la scène.', example: 'log(sceneCameras());' },
  { name: 'selectSceneCamera', category: 'Lumières et caméra', description: 'Sélectionne une caméra importée.', example: 'await selectSceneCamera("/World/Camera");' },
  { name: 'cameraViews', category: 'Lumières et caméra', description: 'Liste les cadrages mémorisés.', example: 'log(cameraViews());' },
  { name: 'saveCameraView', category: 'Lumières et caméra', description: 'Mémorise le cadrage courant.', example: 'await saveCameraView("Face");' },
  { name: 'goToCameraView', category: 'Lumières et caméra', description: 'Applique un cadrage mémorisé, éventuellement avec transition.', example: 'await goToCameraView("Face", 1);' },
  { name: 'addCameraKeyframe', category: 'Lumières et caméra', description: 'Enregistre une pose caméra à un instant de la timeline.', example: 'await addCameraKeyframe(0);' },
  { name: 'removeCameraKeyframe', category: 'Lumières et caméra', description: 'Supprime une pose caméra existante.', example: 'await removeCameraKeyframe(0);' },
  { name: 'setCameraTime', category: 'Lumières et caméra', description: 'Évalue les poses clés de caméra à un instant donné.', example: 'await setCameraTime(12);' },
  { name: 'cameraPose', category: 'Lumières et caméra', description: 'Retourne la pose caméra courante (eye, target, fov en degrés...).', example: 'log(cameraPose().eye);' },
  { name: 'onFrame', category: 'Interaction', description: 'Appelle la fonction à chaque image après la fin du script, jusqu’à son arrêt ; reçoit { dt, elapsed, keys }.', example: 'onFrame(({ dt }) => { angle += dt; });' },
  { name: 'onKey', category: 'Interaction', description: 'Reçoit les touches de la vue (type, key, code...) ; preventDefault() les retire du mode vol.', example: 'onKey(e => { if (e.code === "KeyR") e.preventDefault(); });' },
  { name: 'onClick', category: 'Interaction', description: 'Reçoit chaque clic sur la vue (sans glisser) : { x, y, button, shift..., ray: { origin, direction } } en espace monde.', example: 'onClick(e => { const t = -e.ray.origin[1] / e.ray.direction[1]; log(t); });' },
  { name: 'addButton', category: 'Interaction', description: 'Ajoute un bouton sur la vue pendant l’exécution ; retourne { label, active, remove() }.', example: 'b = addButton("Suivi", () => { b.active = !b.active; });' },
  { name: 'addChoice', category: 'Interaction', description: 'Ajoute une liste déroulante sur la vue ; la fonction reçoit la valeur choisie. Retourne { label, value, choices, remove() }.', example: 'addChoice("Vue", ["Corps", "Squelette"], v => log(v));' },
  { name: 'addText', category: 'Interaction', description: 'Affiche un texte flottant sur la vue (jusqu’au script suivant) ; retourne { text, remove() }.', example: 'addText("Cliquer au sol pour ajouter un point");' },
  { name: 'args', category: 'Diagnostic', description: 'Arguments de la ligne de commande (npm run script -- --arg nom=valeur) ; vide dans le viewer.', example: 'log(args.textures || "aucun dossier passé");' },
  { name: 'log', category: 'Diagnostic', description: 'Affiche des valeurs dans la console du script.', example: 'log("Objets :", objects());' },
  { name: 'check', category: 'Diagnostic', description: 'Arrête le script si la condition est fausse.', example: 'check(objects().length > 0, "La scène contient des objets");' },
  { name: 'diagnostics', category: 'Diagnostic', description: 'Retourne le journal des diagnostics.', example: 'log(diagnostics());' },
  { name: 'capabilities', category: 'Diagnostic', description: 'Retourne les capacités GPU et les moteurs disponibles.', example: 'log(capabilities());' },
];

const MATERIAL_FUNCTIONS = new Set([
  'load', 'loadScriptModule', 'material', 'node', 'assign', 'expose', 'materialParameters', 'setMaterialParameters',
  'save', 'log', 'check', 'diagnostics', 'capabilities', 'args',
]);

const STYLE = `
.mx-script-functions { display:grid; grid-template-columns:minmax(210px,30%) minmax(0,1fr); height:100%; min-height:0;
  background:#14141b; color:#ddd; font:13px/1.45 system-ui,sans-serif; }
.mx-script-functions * { box-sizing:border-box; }
.mx-script-functions-list { display:flex; flex-direction:column; min-height:0; border-right:1px solid #30303b; }
.mx-script-functions .scope { display:flex; flex-wrap:wrap; gap:6px; margin:10px 10px 0; }
.mx-script-functions .scope button { min-height:36px; padding:6px 10px; color:#eee; background:#20212b;
  border:1px solid #596278; border-radius:5px; cursor:pointer; }
.mx-script-functions .scope button[aria-pressed=true] { background:#263852; border-color:#75bfff; }
.mx-script-functions input { flex:none; min-width:0; margin:10px; padding:7px 9px; color:#eee; background:#20212b;
  border:1px solid #4a4b56; border-radius:6px; font:inherit; }
.mx-script-functions-items { overflow:auto; margin:0; padding:0 6px 10px; list-style:none; }
.mx-script-functions-items button { width:100%; display:flex; flex-direction:column; align-items:flex-start; padding:6px 8px;
  color:#ddd; text-align:left; background:none; border:0; border-radius:5px; cursor:pointer; }
.mx-script-functions-items button:hover,.mx-script-functions-items button[aria-pressed=true] { background:#252b39; color:#fff; }
.mx-script-functions small { color:#9ba1b1; }
.mx-script-functions-page { overflow:auto; min-width:0; padding:18px 22px 28px; }
.mx-script-functions-page h3 { margin:0 0 3px; font-size:19px; }
.mx-script-functions-page h4 { margin:18px 0 6px; font-size:14px; }
.mx-script-functions-page pre { overflow:auto; padding:12px; background:#101116; border:1px solid #343541;
  border-radius:6px; color:#d5d9e3; }
.mx-script-functions-page code { font:12px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace; }
@media(max-width:700px) { .mx-script-functions { grid-template-columns:minmax(110px,34%) minmax(0,1fr); }
  .mx-script-functions-page { padding:12px; } }
`;

export function createScriptFunctionsPanel(): HTMLElement {
  if (!document.getElementById('mx-script-functions-style')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'mx-script-functions-style', textContent: STYLE }));
  }
  const panel = document.createElement('section');
  panel.className = 'mx-script-functions';
  panel.setAttribute('aria-label', 'Référence des fonctions de script');
  const sidebar = document.createElement('div');
  sidebar.className = 'mx-script-functions-list';
  const scope = document.createElement('div');
  scope.className = 'scope';
  scope.setAttribute('role', 'group');
  scope.setAttribute('aria-label', 'Type de script');
  let selectedScope: 'scene' | 'material' = 'scene';
  const sceneButton = document.createElement('button');
  sceneButton.type = 'button';
  sceneButton.textContent = 'Scène';
  const materialButton = document.createElement('button');
  materialButton.type = 'button';
  materialButton.textContent = 'Matériau';
  scope.append(sceneButton, materialButton);
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Rechercher une fonction…';
  search.setAttribute('aria-label', 'Rechercher une fonction de script');
  const results = document.createElement('ul');
  results.className = 'mx-script-functions-items';
  results.setAttribute('aria-label', 'Liste des fonctions');
  const page = document.createElement('article');
  page.className = 'mx-script-functions-page';
  let selected: ScriptFunctionReference | undefined;
  const collator = new Intl.Collator('en', { sensitivity: 'base' });
  const renderPage = (): void => {
    page.replaceChildren();
    if (!selected) return;
    const title = document.createElement('h3');
    title.textContent = `${selected.name}()`;
    const category = document.createElement('small');
    category.textContent = selected.category;
    const description = document.createElement('p');
    description.textContent = selected.description;
    const heading = document.createElement('h4');
    heading.textContent = 'Exemple';
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = selected.example;
    pre.append(code);
    const note = document.createElement('p');
    note.textContent = 'Les fonctions de matériau sont aussi utilisables dans une scène. Adaptez les chemins et noms à votre scène. Les exports sont commentés.';
    page.append(title, category, description, heading, pre, note);
    page.scrollTop = 0;
  };
  const render = (): void => {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = SCRIPT_FUNCTION_REFERENCES.filter(entry =>
      (selectedScope === 'scene' || MATERIAL_FUNCTIONS.has(entry.name)) &&
      [entry.name, entry.category, entry.description, entry.example].some(value => value.toLocaleLowerCase().includes(query)))
      .sort((a, b) => collator.compare(a.name, b.name));
    sceneButton.setAttribute('aria-pressed', String(selectedScope === 'scene'));
    materialButton.setAttribute('aria-pressed', String(selectedScope === 'material'));
    if (!selected || !matches.includes(selected)) selected = matches[0];
    const fragment = document.createDocumentFragment();
    for (const entry of matches) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(entry === selected));
      const name = document.createElement('span');
      name.textContent = `${entry.name}()`;
      const category = document.createElement('small');
      category.textContent = entry.category;
      button.append(name, category);
      button.addEventListener('click', () => {
        selected = entry;
        for (const other of results.querySelectorAll<HTMLButtonElement>('button')) {
          other.setAttribute('aria-pressed', String(other === button));
        }
        renderPage();
      });
      item.append(button);
      fragment.append(item);
    }
    if (!matches.length) {
      const empty = document.createElement('li');
      empty.textContent = 'Aucune fonction correspondante.';
      fragment.append(empty);
    }
    results.replaceChildren(fragment);
    renderPage();
  };
  sceneButton.addEventListener('click', () => { selectedScope = 'scene'; render(); });
  materialButton.addEventListener('click', () => { selectedScope = 'material'; render(); });
  search.addEventListener('input', render);
  sidebar.append(scope, search, results);
  panel.append(sidebar, page);
  render();
  return panel;
}
