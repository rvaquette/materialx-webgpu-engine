# Studio Disney Shader Ball

The scene uses a locally converted `studio.glb` from `DisneyShader_Beta_v06.blend`.
The ONELVXE license restricts distribution of derivative works, so the geometry
is ignored by Git and the scene appears in the selector only when it is present.

Export the seven mesh objects as separate, unparented objects in Y-up glTF,
preserving their world transforms, current shape-key values and evaluated
modifiers. Name them `Studio_L`, `Base`, `TextBase`, `CoreSolidMaterial`,
`SolidModel`, `SubSurfaceBar` and `TextSubSurfaceBar`. Disable morph targets.

The USDA retains the camera and the three lights from the Blender scene, with
their intensities increased fourfold for the engine. It has no dome light; the
converted-scene marker also disables the viewer's default ambient environment.
USD light conversion and the simple preview materials are approximations; in
particular, the ONELVXE shader is not exported.

The `green-painted-metal.js` example also uses separately licensed ONELVXE
textures. They must not be redistributed. To make all texture sets available
to the development server on Windows, create the ignored junction below,
adjusting the target to your own installation:

```powershell
New-Item -ItemType Directory -Force -Path ".cache\local-textures"
New-Item -ItemType Junction -Path ".cache\local-textures\ONELVXE" -Target "D:\DisneyShader_Beta_v06"
```

`green-painted-metal.js` and `studio-textures.js` select their textures in this
order:

1. the `textures` command-line argument;
2. the set last chosen with the **Dossier de textures…** button, copied into the
   browser's private storage (one copy per script);
3. the junction above.

Desktop defaults to 4K for `green-painted-metal.js` and 2K for
`studio-textures.js`; mobile uses one step lower. The **Résolution** list applies
to the next folder selection.

`studio-textures.js` accepts any set. Fabric and leather sets (recognised by
their name) show the draped cloth `/World/Geometry/Cloth`, which is stored in
`studio.usda` and invisible by default; other sets are applied to the shader
ball. After changing the simulation, rebuild the cloth with
`node scripts/bake-cloth-drape.mjs`.

```powershell
npm run script -- examples/scripts/studio-textures.js --out renders --arg textures=D:\DisneyShader_Beta_v06\Fabric\BlueJeans --arg resolution=2k --arg output=jean.png
```

The textures are not included with this repository or static builds.
The reusable `script-modules/onelvxe-textures.js` library accepts the set
directory, its filename prefix, and the resolution; all six DIF, AO, MTL, RGH,
NRM and DSP maps must be present. See the script reference for its usage.
