// Recalcule le drap de scenes/disney-studio/studio.usda : node scripts/bake-cloth-drape.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { drapeClothObj } from '../src/scene/cloth-drape.ts';

const scene = new URL('../scenes/disney-studio/studio.usda', import.meta.url);
// Sphère du shader ball (rayon 1, centre à y = 1,24) et son socle ; le léger décentrage rend le tombé asymétrique.
const lines = drapeClothObj({
  size: 3.5, segments: 100, position: [0.06, 2.3, 0.03], rotation: 0.4, bending: 0.3, textureSize: 1.2,
  sphere: { center: [0, 1.24, 0], radius: 1.02 }, cylinder: { radius: 1.22, height: 0.55 },
}).split('\n');
const values = prefix => lines.filter(line => line.startsWith(prefix))
  .map(line => `(${line.slice(prefix.length).split(' ').join(', ')})`).join(', ');
const faces = lines.filter(line => line.startsWith('f '))
  .map(line => line.slice(2).split(' ').map(corner => Number(corner.split('/')[0]) - 1));

const block = `        # Drap calculé par scripts/bake-cloth-drape.mjs ; les scripts l'affichent pour les tissus.
        def Mesh "Cloth"
        {
            token visibility = "invisible"
            uniform token subdivisionScheme = "none"
            point3f[] points = [${values('v ')}]
            texCoord2f[] primvars:st = [${values('vt ')}] (
                interpolation = "vertex"
            )
            int[] faceVertexCounts = [${faces.map(() => 3).join(', ')}]
            int[] faceVertexIndices = [${faces.flat().join(', ')}]
            rel material:binding = </World/Looks/White>
        }
`;

const source = (await readFile(scene, 'utf8')).replaceAll('\r\n', '\n')
  .replace(/ {8}# Drap calculé[^\n]*\n {8}def Mesh "Cloth"\n {8}\{\n[\s\S]*?\n {8}\}\n/, '');
const end = '    }\n\n    def Scope "Lights"';
if (!source.includes(end)) throw new Error('Fin du groupe Geometry introuvable dans studio.usda.');
await writeFile(scene, source.replace(end, () => block + end));
console.log(`Drap enregistré : ${faces.length} triangles.`);
