import { assertSceneStorageSize, withGpuValidation } from '../gpu/device.ts';

type Vec3 = readonly [number, number, number];

export interface ParticleSimulation {
  count: number;
  seed: number;
  /** Bursts emit at `times` (seconds), each with its share of the slots; without times, once at zero. */
  emission: { kind: 'continuous'; rate: number } | { kind: 'burst'; times?: readonly number[] };
  lifetime: number;
  origin: Vec3;
  positionSpread: Vec3;
  velocity: Vec3;
  velocitySpread: Vec3;
  gravity: Vec3;
  wind: Vec3;
  turbulence: number;
  step: number;
  restitution: number;
  ground?: number;
  sphere?: { center: Vec3; radius: number };
}

export interface ParticleSample {
  /** Current and previous positions, with 1 for a live particle and 0 otherwise.
   * A previous occupant of a reused slot is not the current particle's history. */
  positions: Float32Array;
  previousPositions: Float32Array;
  /** Age of each live particle as a fraction of its lifetime, from 0 at birth to 1. */
  ages: Float32Array;
}

const WORKGROUP_SIZE = 64;
/** Floats per simulated particle in the readback: current, previous and info (age) vectors. */
const SAMPLE_FLOATS = 12;
const MAX_STEPS = 256;
const MAX_PARTICLES = 65536;
const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();

export function validateParticleSimulation(settings: ParticleSimulation): void {
  const vector = (value: readonly number[], label: string) => {
    if (!Array.isArray(value) || value.length !== 3 || !value.every(n => Number.isFinite(n) && Math.abs(n) <= 10000)) {
      throw new RangeError(`${label} must contain three finite numbers in [-10000, 10000].`);
    }
  };
  if (!Number.isInteger(settings.count) || settings.count < 1 || settings.count > MAX_PARTICLES) {
    throw new RangeError(`Particle count must be an integer in [1, ${MAX_PARTICLES}].`);
  }
  if (!Number.isInteger(settings.seed) || settings.seed < 0 || settings.seed > 0xffffffff) throw new RangeError('Particle seed must be a uint32.');
  for (const [label, value] of Object.entries({
    origin: settings.origin, positionSpread: settings.positionSpread, velocity: settings.velocity, velocitySpread: settings.velocitySpread,
    gravity: settings.gravity, wind: settings.wind,
  })) vector(value, label);
  if (settings.velocitySpread.some(n => n < 0) || settings.positionSpread.some(n => n < 0)) throw new RangeError('Particle spread must be non-negative.');
  if (!(Number.isFinite(settings.lifetime) && settings.lifetime >= 0.000001 && settings.lifetime <= 1000)
      || !(Number.isFinite(settings.step) && settings.step >= 0.000001 && settings.step <= 1000)
      || Math.ceil(settings.lifetime / settings.step) > MAX_STEPS) {
    throw new RangeError(`Particle lifetime and step must be positive and require at most ${MAX_STEPS} steps.`);
  }
  if (!(Number.isFinite(settings.turbulence) && settings.turbulence >= 0 && settings.turbulence <= 10000)
      || !(Number.isFinite(settings.restitution) && settings.restitution >= 0 && settings.restitution <= 1)) {
    throw new RangeError('Invalid particle turbulence or restitution.');
  }
  if (settings.emission.kind === 'continuous') {
    if (!(Number.isFinite(settings.emission.rate) && settings.emission.rate >= 0.000001 && settings.emission.rate <= 10000)
        || settings.emission.rate * settings.lifetime > settings.count) {
      throw new RangeError('Continuous emission requires a positive rate and enough slots for the lifetime.');
    }
  } else if (settings.emission.kind !== 'burst') throw new RangeError('Unknown particle emission.');
  else if (settings.emission.times !== undefined) {
    const times = settings.emission.times;
    if (!Array.isArray(times) || times.length > settings.count
        || !times.every(time => typeof time === 'number' && Number.isFinite(time) && Math.abs(time) <= 100000)) {
      throw new RangeError('Particle burst times must be at most count finite seconds in [-100000, 100000].');
    }
  }
  if (settings.ground !== undefined && (!Number.isFinite(settings.ground) || Math.abs(settings.ground) > 10000)) throw new RangeError('Invalid particle ground.');
  if (settings.sphere) {
    vector(settings.sphere.center, 'sphere center');
    if (!(Number.isFinite(settings.sphere.radius) && settings.sphere.radius >= 0.000001 && settings.sphere.radius <= 10000)) throw new RangeError('Invalid particle sphere radius.');
  }
}

/**
 * Particle WGSL: `simulate` integrates one particle life from its birth (seeded by slot and emission
 * cycle) in fixed steps, bouncing on the ground plane and the sphere. The sampling variant evaluates
 * every slot at two times; the contact variant replays every life of every slot up to a time and
 * records the bounces faster than a minimum speed (same steps, so the same instants as the view).
 */
function particleWgsl(contacts: boolean): string {
  const record = (surface: number, speed: string): string => contacts
    ? `if (${speed} >= u.forces.w) { recordContact(birth + elapsed + dt, position, ${speed}, ${surface}.0, id); }`
    : '';
  return `
struct Settings {
  originTime: vec4f,
  velocityPrevious: vec4f,
  gravityLifetime: vec4f,
  windRate: vec4f,
  spreadStep: vec4f,
  sphere: vec4f,
  forces: vec4f,
  config: vec4u,
  positionSpread: vec4f,
}
struct Sample { current: vec4f, previous: vec4f, info: vec4f }
struct State { position: vec4f, birth: f32, age: f32 }
@group(0) @binding(0) var<uniform> u: Settings;
@group(0) @binding(2) var<storage, read> bursts: array<f32>;
${contacts ? `// Contacts: (time, position), (speed, surface: 0 ground or 1 sphere, slot, 0).
@group(0) @binding(1) var<storage, read_write> contactEvents: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> contactCount: atomic<u32>;
fn recordContact(time: f32, position: vec3f, speed: f32, surface: f32, id: u32) {
  let slot = atomicAdd(&contactCount, 1u);
  if (slot < arrayLength(&contactEvents) / 2u) {
    contactEvents[2u * slot] = vec4f(time, position);
    contactEvents[2u * slot + 1u] = vec4f(speed, surface, f32(id), 0.0);
  }
}` : '@group(0) @binding(1) var<storage, read_write> output: array<Sample>;'}

fn hash(value: u32) -> u32 {
  var x = value;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return x ^ (x >> 16u);
}
fn random(value: u32) -> f32 { return f32(hash(value) >> 8u) / 16777216.0; }

// Position of slot id at age seconds of the life born at birth.
fn simulate(id: u32, birth: f32, age: f32) -> vec3f {
  let cycle = u32(max(0.0, floor(birth * u.windRate.w + 0.5)));
  let seed = hash(u.config.x ^ hash(id + 0x9e3779b9u) ^ hash(cycle));
  var position = u.originTime.xyz + u.positionSpread.xyz * (2.0 * vec3f(
    random(seed + 3u), random(seed + 4u), random(seed + 5u)) - vec3f(1.0));
  var velocity = u.velocityPrevious.xyz + u.spreadStep.xyz * (2.0 * vec3f(
    random(seed), random(seed + 1u), random(seed + 2u)) - vec3f(1.0));
  var elapsed = 0.0;
  for (var i = 0u; i < ${MAX_STEPS}u; i++) {
    let dt = min(u.spreadStep.w, age - elapsed);
    if (dt <= 0.0) { break; }
    let phase = position * 1.7 + vec3f(elapsed + f32(id % 101u));
    let noise = vec3f(sin(phase.y + phase.z), sin(phase.z + phase.x), sin(phase.x + phase.y));
    velocity += (u.gravityLifetime.xyz + u.windRate.xyz + u.forces.x * noise) * dt;
    position += velocity * dt;
    if (u.config.w != 0u && position.y < u.forces.z) {
      position.y = u.forces.z;
      if (velocity.y < 0.0) {
        ${record(0, '-velocity.y')}
        velocity.y = -velocity.y * u.forces.y;
      }
    }
    if (u.sphere.w > 0.0) {
      let delta = position - u.sphere.xyz;
      let distance = length(delta);
      if (distance < u.sphere.w) {
        var normal = vec3f(0.0, 1.0, 0.0);
        if (distance > 1e-8) { normal = delta / distance; }
        position = u.sphere.xyz + normal * u.sphere.w;
        let toward = dot(velocity, normal);
        if (toward < 0.0) {
          ${record(1, '-toward')}
          velocity -= (1.0 + u.forces.y) * toward * normal;
        }
      }
    }
    elapsed += dt;
  }
  return position;
}
${contacts ? `
// Every life of slot id born before u.originTime.w, simulated up to that time.
@compute @workgroup_size(${WORKGROUP_SIZE})
fn contacts(@builtin(global_invocation_id) gid: vec3u) {
  let id = gid.x;
  if (id >= u.config.y) { return; }
  let end = u.originTime.w;
  let burstCount = u32(u.positionSpread.w);
  if (u.config.z == 1u) {
    var birth = 0.0;
    if (burstCount > 0u) { birth = bursts[id % burstCount]; }
    if (birth < end) { _ = simulate(id, birth, min(u.gravityLifetime.w, end - birth)); }
    return;
  }
  let first = f32(id) / u.windRate.w;
  let period = f32(u.config.y) / u.windRate.w;
  for (var k = 0u; k < 1000000u; k++) {
    let birth = first + f32(k) * period;
    if (birth >= end) { break; }
    _ = simulate(id, birth, min(u.gravityLifetime.w, end - birth));
  }
}` : `
fn sample(id: u32, time: f32) -> State {
  var birth = 0.0;
  let burstCount = u32(u.positionSpread.w);
  if (u.config.z == 1u && burstCount > 0u) { birth = bursts[id % burstCount]; }
  if (u.config.z == 0u) {
    let first = f32(id) / u.windRate.w;
    if (time < first) { return State(vec4f(0.0), 0.0, 0.0); }
    let period = f32(u.config.y) / u.windRate.w;
    birth = first + floor((time - first) / period) * period;
  }
  let age = time - birth;
  if (age < 0.0 || age >= u.gravityLifetime.w) { return State(vec4f(0.0), birth, 0.0); }
  return State(vec4f(simulate(id, birth, age), 1.0), birth, age / u.gravityLifetime.w);
}
@compute @workgroup_size(${WORKGROUP_SIZE})
fn particles(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.config.y) { return; }
  let current = sample(id.x, u.originTime.w);
  let old = sample(id.x, u.velocityPrevious.w);
  var previous = old.position;
  if (current.position.w != 0.0 && old.position.w != 0.0 && current.birth != old.birth) {
    previous = vec4f(0.0);
  }
  output[id.x] = Sample(current.position, previous, vec4f(current.age, 0.0, 0.0, 0.0));
}`}`;
}

function pipelineFor(device: GPUDevice): Promise<GPUComputePipeline> {
  let pipeline = pipelines.get(device);
  if (!pipeline) {
    pipeline = (async () => {
      const module = device.createShaderModule({ label: 'particle simulation', code: particleWgsl(false) });
      const info = await module.getCompilationInfo();
      const errors = info.messages.filter(message => message.type === 'error');
      if (errors.length) throw new Error(`Particle compute WGSL: ${errors.map(error => error.message).join('\n')}`);
      return device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'particles' } });
    })();
    pipelines.set(device, pipeline);
    void pipeline.catch(() => { pipelines.delete(device); });
  }
  return pipeline;
}

/** Uniforms (Settings) and burst times of a system; `extra` fills the unused forces.w (contacts: minimum speed). */
function particleUniforms(settings: ParticleSimulation, time: number, previousTime: number, extra = 0): { parameters: Float32Array; burstTimes: Float32Array } {
  const parameters = new Float32Array(36);
  parameters.set([...settings.origin, time], 0);
  parameters.set([...settings.velocity, previousTime], 4);
  parameters.set([...settings.gravity, settings.lifetime], 8);
  parameters.set([...settings.wind, settings.emission.kind === 'continuous' ? settings.emission.rate : 0], 12);
  parameters.set([...settings.velocitySpread, settings.step], 16);
  parameters.set(settings.sphere ? [...settings.sphere.center, settings.sphere.radius] : [0, 0, 0, 0], 20);
  parameters.set([settings.turbulence, settings.restitution, settings.ground ?? 0, extra], 24);
  new Uint32Array(parameters.buffer).set([settings.seed, settings.count, settings.emission.kind === 'burst' ? 1 : 0, settings.ground === undefined ? 0 : 1], 28);
  const times = settings.emission.kind === 'burst' ? settings.emission.times ?? [] : [];
  parameters.set([...settings.positionSpread, times.length], 32);
  const burstTimes = new Float32Array(Math.max(4, times.length));
  burstTimes.set(times);
  return { parameters, burstTimes };
}

/** A bounce of a particle on the ground plane (surface 0) or the sphere (1). */
export interface ParticleContact {
  /** Seconds (end of the step that resolved it). */
  time: number;
  position: [number, number, number];
  /** Speed towards the surface before the bounce. */
  speed: number;
  surface: 0 | 1;
  /** Particle slot. */
  particle: number;
}

/** Contacts recorded at most per call; later ones are dropped. */
export const MAX_PARTICLE_CONTACTS = 65536;
const contactPipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();

/**
 * Bounces of every particle life born before `seconds`, faster than `minSpeed`, sorted by time (then
 * slot). The same steps as the view: a bounce happens at the instant the view shows it.
 */
export async function computeParticleContacts(device: GPUDevice, settings: ParticleSimulation, seconds: number, minSpeed: number):
  Promise<{ contacts: ParticleContact[]; dropped: number }> {
  validateParticleSimulation(settings);
  if (!(Number.isFinite(seconds) && seconds >= 0 && seconds <= 100000) || !(Number.isFinite(minSpeed) && minSpeed >= 0)) {
    throw new RangeError('Particle contacts need a duration in [0, 100000] seconds and a non-negative minimum speed.');
  }
  let pipeline = contactPipelines.get(device);
  if (!pipeline) {
    pipeline = (async () => {
      const module = device.createShaderModule({ label: 'particle contacts', code: particleWgsl(true) });
      const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
      if (errors.length) throw new Error(`Particle contacts WGSL: ${errors.map(error => error.message).join('\n')}`);
      return device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'contacts' } });
    })();
    contactPipelines.set(device, pipeline);
    void pipeline.catch(() => { contactPipelines.delete(device); });
  }
  const compute = await pipeline;
  const { parameters, burstTimes } = particleUniforms(settings, seconds, 0, minSpeed);
  const buffers: GPUBuffer[] = [];
  const make = (size: number, usage: GPUBufferUsageFlags): GPUBuffer => {
    const buffer = device.createBuffer({ size, usage });
    buffers.push(buffer);
    return buffer;
  };
  try {
    const eventBytes = MAX_PARTICLE_CONTACTS * 32;
    let readback!: GPUBuffer;
    await withGpuValidation(device, () => {
      const uniform = make(parameters.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      const bursts = make(burstTimes.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const events = make(eventBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const counter = make(16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
      readback = make(16 + eventBytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(uniform, 0, parameters);
      device.queue.writeBuffer(bursts, 0, burstTimes);
      device.queue.writeBuffer(counter, 0, new Uint32Array(4));
      const encoder = device.createCommandEncoder({ label: 'particle contacts' });
      const pass = encoder.beginComputePass();
      pass.setPipeline(compute);
      pass.setBindGroup(0, device.createBindGroup({ layout: compute.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: events } },
        { binding: 2, resource: { buffer: bursts } }, { binding: 3, resource: { buffer: counter } },
      ] }));
      pass.dispatchWorkgroups(Math.ceil(settings.count / WORKGROUP_SIZE));
      pass.end();
      encoder.copyBufferToBuffer(counter, 0, readback, 0, 16);
      encoder.copyBufferToBuffer(events, 0, readback, 16, eventBytes);
      device.queue.submit([encoder.finish()]);
    });
    await readback.mapAsync(GPUMapMode.READ);
    const mapped = readback.getMappedRange();
    const total = new Uint32Array(mapped, 0, 1)[0]!;
    const data = new Float32Array(mapped, 16, Math.min(total, MAX_PARTICLE_CONTACTS) * 8);
    const contacts: ParticleContact[] = [];
    for (let i = 0; i < data.length; i += 8) {
      contacts.push({ time: data[i]!, position: [data[i + 1]!, data[i + 2]!, data[i + 3]!], speed: data[i + 4]!,
        surface: data[i + 5]! > 0.5 ? 1 : 0, particle: data[i + 6]! });
    }
    readback.unmap();
    // Slots record concurrently: sort for a reproducible order.
    contacts.sort((a, b) => a.time - b.time || a.particle - b.particle || a.surface - b.surface);
    return { contacts, dropped: Math.max(0, total - MAX_PARTICLE_CONTACTS) };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}

/** Re-evaluates both times from emission, so timeline seeking does not depend on frame order. Times are seconds. */
export async function computeParticleSamples(
  device: GPUDevice, settings: ParticleSimulation, time: number, previousTime: number,
): Promise<ParticleSample> {
  return (await computeParticleSamplesBatch(device, [{ settings, time, previousTime }]))[0]!;
}

/**
 * Simulates several systems in one submission with a single readback: waiting for one map per
 * system serialized many small GPU round trips per frame.
 */
export async function computeParticleSamplesBatch(
  device: GPUDevice, requests: readonly { settings: ParticleSimulation; time: number; previousTime: number }[],
): Promise<ParticleSample[]> {
  if (!requests.length) return [];
  const prepared = requests.map(({ settings, time, previousTime }) => {
    validateParticleSimulation(settings);
    if (![time, previousTime].every(value => Number.isFinite(value) && Math.abs(value) <= 100000)) {
      throw new RangeError('Particle times must be finite seconds in [-100000, 100000].');
    }
    const bytes = settings.count * SAMPLE_FLOATS * 4;
    assertSceneStorageSize(device, bytes, 'particle samples');
    const groups = Math.ceil(settings.count / WORKGROUP_SIZE);
    if (groups > device.limits.maxComputeWorkgroupsPerDimension) throw new RangeError('Particle compute exceeds maxComputeWorkgroupsPerDimension.');
    return { count: settings.count, bytes, groups, ...particleUniforms(settings, time, previousTime) };
  });
  const offsets: number[] = [];
  let total = 0;
  for (const item of prepared) {
    offsets.push(total);
    total += item.bytes;
  }
  assertSceneStorageSize(device, total, 'particle samples');
  const pipeline = await pipelineFor(device);
  const buffers: GPUBuffer[] = [];
  try {
    let readback!: GPUBuffer;
    await withGpuValidation(device, () => {
      const make = (size: number, usage: GPUBufferUsageFlags) => {
        const buffer = device.createBuffer({ size, usage });
        buffers.push(buffer);
        return buffer;
      };
      readback = make(total, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      const encoder = device.createCommandEncoder();
      prepared.forEach((item, index) => {
        const uniform = make(item.parameters.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
        const output = make(item.bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
        const burstBuffer = make(item.burstTimes.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
        device.queue.writeBuffer(burstBuffer, 0, item.burstTimes);
        device.queue.writeBuffer(uniform, 0, item.parameters);
        const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: output } },
          { binding: 2, resource: { buffer: burstBuffer } },
        ] });
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(item.groups);
        pass.end();
        encoder.copyBufferToBuffer(output, 0, readback, offsets[index]!, item.bytes);
      });
      device.queue.submit([encoder.finish()]);
    });
    await readback.mapAsync(GPUMapMode.READ);
    const all = new Float32Array(readback.getMappedRange());
    const samples = prepared.map((item, index) => {
      const data = all.subarray(offsets[index]! / 4, (offsets[index]! + item.bytes) / 4);
      const positions = new Float32Array(item.count * 4);
      const previousPositions = new Float32Array(item.count * 4);
      const ages = new Float32Array(item.count);
      for (let i = 0; i < item.count; i++) {
        const base = i * SAMPLE_FLOATS;
        positions.set(data.subarray(base, base + 4), i * 4);
        previousPositions.set(data.subarray(base + 4, base + 8), i * 4);
        ages[i] = data[base + 8]!;
      }
      if (!positions.every(Number.isFinite) || !previousPositions.every(Number.isFinite)) throw new Error('Particle compute produced non-finite positions.');
      return { positions, previousPositions, ages };
    });
    readback.unmap();
    return samples;
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}