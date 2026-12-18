import { buildBvh } from './src/geometry/bvh.ts';
import { traceRoom, roomImpulseResponse } from './src/music/room-acoustics.ts';
const x = 6, y = 3, z = 5;
const positions = new Float32Array([0,0,0, x,0,0, x,y,0, 0,y,0, 0,0,z, x,0,z, x,y,z, 0,y,z]);
const indices = new Uint32Array([0,1,2,0,2,3,4,6,5,4,7,6,0,4,5,0,5,1,3,2,6,3,6,7,0,3,7,0,7,4,1,5,6,1,6,2]);
const mesh = { positions, indices, bvh: buildBvh(positions, indices), transform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1], material: { absorption: [0.4,0.4,0.4], scattering: 0.5 } };
const r = traceRoom([mesh], { source: [1, 1.5, 1], listener: [4, 1.5, 3], rays: 3000 });
console.log('rt60', r.rt60, 'delay', r.delay);
const hist = r.histogram[1]; const h10 = []; for (let i = 0; i < 300; i += 25) { let e = 0; for (let k = i; k < i + 25; k++) e += hist[k]; h10.push(Math.round(10 * Math.log10(e / r.direct + 1e-12))); }
console.log('hist 25ms dB', h10.join(' '));
const [l] = roomImpulseResponse(r, 48000); const ms = 48;
const env = []; for (let i = 0; i < 300; i += 25) { let e = 0; for (let k = i * ms; k < (i + 25) * ms; k++) e += (l[k] ?? 0) ** 2; env.push(Math.round(10 * Math.log10(e + 1e-12))); }
console.log('IR   25ms dB', env.join(' '));
