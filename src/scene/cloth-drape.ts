/**
 * Drapes a square cloth by simulation: it is dropped flat and falls under gravity on the colliders
 * (position based dynamics: nearly inextensible threads, soft shear and bending, friction, self collision).
 */
export interface ClothDrapeOptions {
  /** Side of the cloth. */
  size?: number;
  /** Cells per side. */
  segments?: number;
  /** Centre of the flat cloth before it is dropped. */
  position?: readonly number[];
  /** Rotation of the cloth around Y, in radians. */
  rotation?: number;
  sphere?: { center: readonly number[]; radius: number };
  /** Vertical cylinder standing on the floor; `height` is the Y of its top. */
  cylinder?: { center?: readonly number[]; radius: number; height: number };
  floor?: number;
  /** Side covered by one texture repetition. */
  textureSize?: number;
  /** 0 (folds freely) to 1 (stiff cloth). */
  bending?: number;
  /** 0 (slides) to 1 (sticks). */
  friction?: number;
  /** Simulated seconds. */
  duration?: number;
}

const GRAVITY = 9.81;
const SUBSTEP = 1 / 480;
const TABLE_SIZE = 1 << 15;

/** Returns the draped cloth as the text of an OBJ mesh with texture coordinates. */
export function drapeClothObj(options: ClothDrapeOptions = {}): string {
  const {
    size = 3, segments = 96, position = [0, 2, 0], rotation = 0, sphere, cylinder, floor = 0,
    textureSize = 1, bending = 0.08, friction = 0.5, duration = 2.5,
  } = options;
  if (!Number.isInteger(segments) || segments < 2 || segments > 200) throw new Error('clothDrape: segments attend un entier de 2 à 200.');
  for (const [name, value] of Object.entries({ size, textureSize, duration })) {
    if (!(value > 0)) throw new Error(`clothDrape: ${name} doit être positif.`);
  }
  if (!(duration <= 10)) throw new Error('clothDrape: duration est limité à 10 secondes.');

  const side = segments + 1;
  const count = side * side;
  const spacing = size / segments;
  const thickness = spacing * 0.85;
  const margin = 0.012;
  const points = new Float64Array(count * 3);
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const x = column * spacing - size / 2, z = row * spacing - size / 2;
      const index = (row * side + column) * 3;
      points[index] = position[0]! + x * cos - z * sin;
      // A slight unevenness breaks the symmetry, so that the folds are irregular.
      points[index + 1] = position[1]! + 0.004 * Math.sin(5.3 * x + 1.7 * z) * Math.sin(3.1 * z - 2.3 * x);
      points[index + 2] = position[2]! + x * sin + z * cos;
    }
  }
  const previous = points.slice();

  const links: number[] = [];
  const restLengths: number[] = [];
  const stiffness: number[] = [];
  const directions: [number, number, number][] = [
    [1, 0, 1], [0, 1, 1], [1, 1, 0.25], [-1, 1, 0.25], [2, 0, bending], [0, 2, bending],
  ];
  for (const [dColumn, dRow, strength] of directions) {
    for (let row = 0; row + dRow < side; row++) {
      for (let column = Math.max(0, -dColumn); column < Math.min(side, side - dColumn); column++) {
        links.push((row * side + column) * 3, ((row + dRow) * side + column + dColumn) * 3);
        restLengths.push(spacing * Math.hypot(dColumn, dRow));
        stiffness.push(strength);
      }
    }
  }

  const ends = Int32Array.from(links);
  const rests = Float64Array.from(restLengths);
  const strengths = Float64Array.from(stiffness);

  const collide = (index: number): void => {
    let x = points[index]!, y = points[index + 1]!, z = points[index + 2]!;
    let touching = false;
    if (sphere) {
      const dx = x - sphere.center[0]!, dy = y - sphere.center[1]!, dz = z - sphere.center[2]!;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const limit = sphere.radius + margin;
      if (distance < limit && distance > 0) {
        x = sphere.center[0]! + dx * limit / distance;
        y = sphere.center[1]! + dy * limit / distance;
        z = sphere.center[2]! + dz * limit / distance;
        touching = true;
      }
    }
    if (cylinder) {
      const cx = cylinder.center?.[0] ?? 0, cz = cylinder.center?.[1] ?? 0;
      const radial = Math.sqrt((x - cx) * (x - cx) + (z - cz) * (z - cz));
      const limit = cylinder.radius + margin;
      if (radial < limit && y < cylinder.height + margin) {
        if (cylinder.height + margin - y <= limit - radial || radial === 0) y = cylinder.height + margin;
        else {
          x = cx + (x - cx) * limit / radial;
          z = cz + (z - cz) * limit / radial;
        }
        touching = true;
      }
    }
    if (y < floor + margin) {
      y = floor + margin;
      touching = true;
    }
    if (!touching) return;
    points[index] = x - (x - previous[index]!) * friction;
    points[index + 1] = y;
    points[index + 2] = z - (z - previous[index + 2]!) * friction;
  };

  const heads = new Int32Array(TABLE_SIZE);
  const nexts = new Int32Array(count);
  const hash = (x: number, y: number, z: number) =>
    (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (TABLE_SIZE - 1);
  const separate = (): void => {
    heads.fill(-1);
    for (let point = 0; point < count; point++) {
      const key = hash(Math.floor(points[point * 3]! / thickness), Math.floor(points[point * 3 + 1]! / thickness),
        Math.floor(points[point * 3 + 2]! / thickness));
      nexts[point] = heads[key]!;
      heads[key] = point;
    }
    for (let point = 0; point < count; point++) {
      const a = point * 3;
      const cellX = Math.floor(points[a]! / thickness), cellY = Math.floor(points[a + 1]! / thickness);
      const cellZ = Math.floor(points[a + 2]! / thickness);
      const row = Math.floor(point / side), column = point % side;
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        for (let other = heads[hash(cellX + ox, cellY + oy, cellZ + oz)]!; other >= 0; other = nexts[other]!) {
          if (other <= point) continue;
          if (Math.abs(Math.floor(other / side) - row) <= 2 && Math.abs(other % side - column) <= 2) continue;
          const b = other * 3;
          const dx = points[b]! - points[a]!, dy = points[b + 1]! - points[a + 1]!, dz = points[b + 2]! - points[a + 2]!;
          const squared = dx * dx + dy * dy + dz * dz;
          if (squared >= thickness * thickness || squared === 0) continue;
          const distance = Math.sqrt(squared);
          const push = 0.5 * (thickness - distance) / distance;
          points[a]! -= dx * push; points[a + 1]! -= dy * push; points[a + 2]! -= dz * push;
          points[b]! += dx * push; points[b + 1]! += dy * push; points[b + 2]! += dz * push;
        }
      }
    }
  };

  const steps = Math.round(duration / SUBSTEP);
  const fall = GRAVITY * SUBSTEP * SUBSTEP;
  for (let step = 0; step < steps; step++) {
    // Air drag, then a stronger damping at the end to bring the cloth to rest.
    const damping = step < steps * 0.8 ? 0.996 : 0.97;
    for (let index = 0; index < count * 3; index++) {
      const current = points[index]!;
      points[index] = current + (current - previous[index]!) * damping - (index % 3 === 1 ? fall : 0);
      previous[index] = current;
    }
    for (let link = 0; link < rests.length; link++) {
      const a = ends[link * 2]!, b = ends[link * 2 + 1]!;
      const dx = points[b]! - points[a]!, dy = points[b + 1]! - points[a + 1]!, dz = points[b + 2]! - points[a + 2]!;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (distance === 0) continue;
      const push = 0.5 * strengths[link]! * (distance - rests[link]!) / distance;
      points[a]! += dx * push; points[a + 1]! += dy * push; points[a + 2]! += dz * push;
      points[b]! -= dx * push; points[b + 1]! -= dy * push; points[b + 2]! -= dz * push;
    }
    if (step % 6 === 0) separate();
    for (let index = 0; index < count * 3; index += 3) collide(index);
  }

  // Compressed areas buckle at the scale of one cell: Taubin smoothing removes it without shrinking the folds.
  for (let pass = 0; pass < 12; pass++) {
    const factor = pass % 2 === 0 ? 0.6 : -0.63;
    const source = points.slice();
    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) {
        // Border points are only smoothed along the border.
        const across = column > 0 && column < segments, along = row > 0 && row < segments;
        const neighbours = [...across ? [-1, 1] : [], ...along ? [-side, side] : []];
        if (!neighbours.length) continue;
        const point = row * side + column;
        for (let axis = 0; axis < 3; axis++) {
          let sum = 0;
          for (const offset of neighbours) sum += source[(point + offset) * 3 + axis]!;
          points[point * 3 + axis]! += factor * (sum / neighbours.length - source[point * 3 + axis]!);
        }
      }
    }
  }
  previous.set(points);
  for (let index = 0; index < count * 3; index += 3) collide(index);

  const lines: string[] = [];
  const round = (value: number) => Math.round(value * 1e5) / 1e5;
  for (let point = 0; point < count; point++) {
    const row = Math.floor(point / side), column = point % side;
    lines.push(`v ${round(points[point * 3]!)} ${round(points[point * 3 + 1]!)} ${round(points[point * 3 + 2]!)}`);
    lines.push(`vt ${round((column * spacing - size / 2) / textureSize)} ${round((size / 2 - row * spacing) / textureSize)}`);
  }
  const face = (...indices: number[]) => lines.push(`f ${indices.map(index => `${index}/${index}`).join(' ')}`);
  for (let row = 0; row < segments; row++) {
    for (let column = 0; column < segments; column++) {
      const first = row * side + column + 1;
      face(first, first + side, first + 1);
      face(first + 1, first + side, first + side + 1);
    }
  }
  return lines.join('\n');
}
