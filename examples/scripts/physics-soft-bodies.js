// Rapier : drapeau dans le vent, nappe sur une boule qui roule, gelée et ballon.
const paint = (color, roughness = 0.6) => {
  let surface;
  surface = new StandardSurface();
  surface.base_color = color;
  surface.specular_roughness = roughness;
  return surface;
};

sun = new DistantLight({ rotate: [-50, 30, 0], intensity: 2.5 });
sky = new DomeLight({ intensity: 0.5 });
ground = new Plane({ width: 14, length: 14, material: paint([0.25, 0.27, 0.3]) });
pole = new Cylinder({ radius: 0.05, height: 3.2, translate: [-3.1, 1.6, -1], material: paint([0.05, 0.05, 0.05], 0.3) });
ball = new Sphere({ radius: 0.6, translate: [-0.4, 0.6, 0], material: paint([0.7, 0.4, 0.05], 0.3) });
ball.translateKeyframes = [
  { time: 0, translate: [-0.4, 0.6, 0] },
  { time: 36, translate: [-0.4, 0.6, 0] },
  { time: 72, translate: [1.0, 0.6, 0.6] },
];
jelly = new Cube({ size: 0.9, translate: [1.9, 1.4, 0.8], rotate: [20, 30, 15], material: paint([0.03, 0.4, 0.15], 0.15) });
balloon = new Sphere({ radius: 0.45, translate: [3.1, 3.0, -0.4], material: paint([0.6, 0.02, 0.02], 0.2) });

animated = await physics({
  duration: 3,
  wind: [6, 0, 2],
  colliders: [ball],
  bodies: [
    { type: "cloth", size: [2, 1.2], segments: 24, position: [-2.05, 2.5, -1], vertical: true, pin: "side", mass: 0.3 },
    { type: "cloth", size: 2, segments: 30, position: [-0.4, 1.7, 0], mass: 0.5 },
    { type: "soft", object: jelly, stiffness: 0.35 },
    { type: "balloon", object: balloon, stiffness: 0.8, pressure: 1.2 },
  ],
});
animated[0].material = paint([0.02, 0.09, 0.4]);
animated[1].material = paint([0.75, 0.7, 0.62], 0.8);

render.resolution = "1280x720";
setCamera({ eye: [0, 3.4, 8.4], target: [-0.3, 1.2, 0], fov: 40 });
await setTime(48);
await render(32);
// await save("physics-soft-bodies.png");
