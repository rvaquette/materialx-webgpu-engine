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

The script selects the 4K textures on desktop and 2K on mobile; change
`textureQuality` in the script to select another provided resolution. The
textures are not included with this repository or static builds.
The reusable `script-modules/onelvxe-textures.js` library accepts the set
directory, its filename prefix, and the resolution; all six DIF, AO, MTL, RGH,
NRM and DSP maps must be present. See the script reference for its usage.
