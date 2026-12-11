# Camera workflow

The **Camera** panel (in the activity bar or mobile navigation) exposes imported scene cameras, interactive camera
movement, named views, linear camera transitions, keyframes, and a camera
timeline. Camera poses are owned by the viewer and shared by raster,
MaterialX path tracing, and Disney path tracing. A camera edit updates the
common view-projection and eye values before the selected backend renders.

Use the camera selector to switch between imported USD cameras. Drag with the
left mouse button to orbit, the right or middle button to pan, and the wheel to
zoom. The `+` and `−` controls move forward and backward. **Réinitialiser**
restores the scene's initial camera. Selecting **Vue interactive** clears the
imported-camera selection while retaining the current pose. Enter a name and
choose **Enregistrer la vue** to save the current pose; choose a saved view and
**Aller à la vue** to apply it, optionally interpolating over the requested
duration.

In **View**, enable **Select object** (the pointer icon) to select the nearest
visible mesh by clicking or tapping its surface without orbiting the camera.
Clicking the background clears the selection; drags do not select. Disable this
mode to resume camera gestures. Selection works in both fitted and actual-size
views. The overlay names the selected object and provides **Selected material
graph** and **Selected material script** shortcuts when a MaterialX graph is
available. The script shortcut converts the material into the editor's draft;
it does not run it. Picking uses the mesh surface, not texture transparency,
and requires a standard perspective or orthographic camera (not a lens-shader
panorama/fisheye projection).

**Save camera** in View remembers the current framing locally in this browser
and restores it when the same scene is loaded again. **Load camera** restores it
without reloading the scene. Saving again replaces it.
Scene URLs are tracked separately; local glTF scenes are identified by their
main file's contents, and scripted scenes by the exact script text. Editing a
script therefore gives it a separate saved framing. A script's subsequent
camera commands still take precedence over the restored framing. This local
setting is not embedded in exported projects or shared with other browsers.

**Ajouter une clé** stores the current pose at the camera timeline's current
time. The slider evaluates the sorted keys with linear interpolation for
position, target, distance, field of view, and clipping planes; projection
switches at the midpoint. Adding a key at an existing time replaces it; move
the slider to an existing key and choose **Supprimer la clé** to remove it.
**Lire la caméra** plays the key range. Saving and
opening a supported `.mxproject` preserves named views and keyframes.

The camera panel also edits projection, vertical field of view (1–179
degrees), target coordinates, and near/far clipping planes. They are used by
both raster and path-tracing backends.
**Centrer la sélection** frames the currently selected scene object, preserving
the current viewing direction and fitting its world-space bounds.
The aperture and focus-distance controls enable depth of field in the MaterialX
path-tracing backend; they are disabled on raster and Disney, which do not
support depth of field.

Scripts can control the same state:

```js
log(sceneCameras().map(camera => camera.path).join(", "));
await selectSceneCamera("/World/Camera");
await setCamera({
  eye: [0, 1, 5], target: [0, 0, 0],
  fov: 45, projection: "perspective", near: 0.1, far: 1000
});
await saveCameraView("Front");
await goToCameraView("Front", 0.75); // transition duration in seconds
await addCameraKeyframe(0);
await setCameraTime(0);
await removeCameraKeyframe(0);
```

Le script [p26-camera-motion.js](../examples/scripts/p26-camera-motion.js)
illustre deux vues, deux clés et l'export du parcours par `video()`.
L'export évalue ces clés à chaque image entre `start` et `end`, puis restaure
la pose et le temps de départ du viewer. Le rendu produit est
[p26-camera-motion.mp4](images/p26-camera-motion.mp4). Pour le régénérer :
`npm run script -- examples/scripts/p26-camera-motion.js --out docs/images/p26`.

## Current limits

- Camera editing changes the viewer's render pose; it does not author camera
  attributes back into the USD stage. Imported camera selection is supported,
  but edits are not written to the selected source camera.
- Orthographic USD cameras are represented by the viewer's orthographic
  framing model; its framing is not a full USD aperture/offset editor.
- There is no editable curve/tangent UI. Camera interpolation is linear and
  projection changes are discrete.
- Project persistence remains limited to the existing script-authored project
  subset; external scene files and their assets are not packaged.
