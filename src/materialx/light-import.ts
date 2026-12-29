import { SCRIPT_PRIMITIVES, type StageObject } from './script-scene.ts';
import { parseMaterialXXml } from './xml.ts';

const categories: Readonly<Record<string, string>> = {
  point_light: 'PointLight', directional_light: 'DistantLight', spot_light: 'SpotLight',
  sphere_light: 'SphereLight', rect_light: 'RectLight', disk_light: 'DiskLight',
  cylinder_light: 'CylinderLight', dome_light: 'DomeLight',
};

export interface ImportedLight {
  type: string;
  name: string;
  properties: Partial<Pick<StageObject, 'parameters' | 'color' | 'translate' | 'rotate' | 'texture'>>;
}

/** Constant lightshader instances and the MaterialX reference latlong environment graph. */
export function importMaterialXLight(xml: string, preferredType: string, resourceRoot: string): ImportedLight {
  const document = parseMaterialXXml(xml);
  if (document.querySelector('parsererror') || document.documentElement.tagName !== 'materialx') throw new Error('Document MaterialX invalide.');
  const instances = [...document.querySelectorAll('[type="lightshader"]')].filter(node => node.tagName !== 'output');
  const definitions = [...document.querySelectorAll('nodedef')].filter(node => node.querySelector('output[type="lightshader"]'));
  const candidates = instances.length ? instances : definitions;
  if (candidates.length) {
    const category = (element: Element): string => element.tagName === 'nodedef' ? element.getAttribute('node') ?? '' : element.tagName;
    const matching = candidates.filter(element => categories[category(element)] === preferredType);
    const element = matching.length === 1 ? matching[0]! : candidates.length === 1 ? candidates[0]! : undefined;
    if (!element) throw new Error('Plusieurs lumières : choisir leur type avant de charger le fichier.');
    const type = categories[category(element)];
    if (!type) throw new Error(`Lightshader non pris en charge : ${category(element)}.`);
    const values = new Map<string, string>();
    for (const input of [...element.children].filter(child => child.tagName === 'input')) {
      if (['nodename', 'nodegraph', 'interfacename'].some(attribute => input.hasAttribute(attribute))) {
        throw new Error('Les entrées de lumière connectées à un graphe ne sont pas prises en charge.');
      }
      const name = input.getAttribute('name') ?? '';
      if (!['position', 'direction', 'color', 'intensity', 'decay_rate', 'inner_angle', 'outer_angle',
        'radius', 'width', 'height', 'length', 'angle', 'exposure', 'file'].includes(name)) throw new Error(`Entrée de lumière non prise en charge : ${name}.`);
      const value = input.getAttribute('value');
      if (value !== null) values.set(name, value);
    }
    const numbers = (name: string, length: number): number[] | undefined => {
      const text = values.get(name);
      if (text === undefined) return undefined;
      const parts = text.split(',');
      const value = parts.map(part => Number(part.trim()));
      if (parts.some(part => !part.trim()) || value.length !== length || value.some(number => !Number.isFinite(number))) throw new Error(`Valeur invalide : ${name}.`);
      return value;
    };
    const parameters = { ...SCRIPT_PRIMITIVES[type]!.defaults };
    for (const name of ['intensity', 'exposure', 'radius', 'width', 'height', 'length', 'angle'] as const) {
      const value = numbers(name, 1)?.[0];
      if (value !== undefined) {
        if (name !== 'exposure' && value < 0 || ['radius', 'width', 'height', 'length'].includes(name) && value === 0) throw new Error(`Dimension ou intensité invalide : ${name}.`);
        parameters[name] = value;
      }
    }
    const decay = numbers('decay_rate', 1)?.[0];
    if (decay !== undefined) {
      if (decay < 0) throw new Error('decay_rate doit être positif ou nul.');
      parameters.decayRate = decay;
    }
    for (const [input, output] of [['inner_angle', 'innerAngle'], ['outer_angle', 'outerAngle']] as const) {
      const cosine = numbers(input, 1)?.[0];
      if (cosine !== undefined) {
        if (cosine < -1 || cosine > 1) throw new Error(`${input} attend un cosinus entre -1 et 1, comme la référence MaterialX.`);
        parameters[output] = Math.acos(cosine) * 180 / Math.PI;
      }
    }
    if (type === 'SpotLight' && Number(parameters.innerAngle) > Number(parameters.outerAngle)) throw new Error('Cône intérieur plus large que le cône extérieur.');
    const direction = numbers('direction', 3);
    let rotate: number[] | undefined;
    if (direction) {
      const length = Math.hypot(...direction);
      if (!length) throw new Error('Direction de lumière nulle.');
      rotate = [Math.asin(direction[1]! / length) * 180 / Math.PI, Math.atan2(-direction[0]!, -direction[2]!) * 180 / Math.PI, 0];
    }
    const color = numbers('color', 3) ?? [1, 1, 1];
    if (color.some(value => value < 0)) throw new Error('Couleur de lumière négative.');
    const translate = numbers('position', 3);
    const file = values.get('file');
    return { type, name: element.getAttribute('name') ?? 'light',
      properties: { parameters, color, ...(translate ? { translate } : {}), ...(rotate ? { rotate } : {}),
        ...(file ? { texture: new URL(file, resourceRoot).href } : {}) } };
  }
  const image = document.querySelector('latlongimage');
  if (!image || document.querySelectorAll('latlongimage').length !== 1) throw new Error('Aucun lightshader ou environnement latlong reconnu.');
  const graph = image.parentElement;
  if (!graph || graph.tagName !== 'nodegraph'
    || [...graph.children].some(child => !['viewdirection', 'latlongimage', 'multiply', 'output'].includes(child.tagName))
    || graph.querySelectorAll('multiply').length > 1) throw new Error('Graphe d’environnement non pris en charge.');
  const file = image.querySelector('input[name="file"]')?.getAttribute('value');
  if (!file) throw new Error('Le fichier de l’environnement est manquant.');
  if ([...image.children].some(input => input.tagName !== 'input' || !['file', 'rotation', 'viewdir'].includes(input.getAttribute('name') ?? '')
    || input.getAttribute('name') !== 'viewdir' && ['nodename', 'nodegraph', 'interfacename'].some(attribute => input.hasAttribute(attribute)))) {
    throw new Error('Entrée d’environnement non prise en charge.');
  }
  const view = image.querySelector('input[name="viewdir"]')?.getAttribute('nodename');
  if (view && ![...graph.querySelectorAll('viewdirection')].some(node => node.getAttribute('name') === view)) throw new Error('Direction d’environnement non prise en charge.');
  const multiplier = graph.querySelector('multiply');
  if (multiplier && multiplier.querySelector('input[name="in1"]')?.getAttribute('nodename') !== image.getAttribute('name')) {
    throw new Error('Connexion d’environnement non prise en charge.');
  }
  const gain = multiplier?.querySelector('input[name="in2"]');
  if (multiplier && (!gain?.hasAttribute('value') || ['nodename', 'nodegraph', 'interfacename'].some(attribute => gain.hasAttribute(attribute)))) {
    throw new Error('Le multiplicateur d’environnement doit être constant.');
  }
  const outputs = [...graph.children].filter(child => child.tagName === 'output');
  if (outputs.length !== 1 || outputs[0]?.getAttribute('nodename') !== (multiplier ?? image).getAttribute('name')) throw new Error('Sortie d’environnement non prise en charge.');
  const intensity = Number(multiplier?.querySelector('input[name="in2"]')?.getAttribute('value') ?? '1');
  const rotation = Number(image.querySelector('input[name="rotation"]')?.getAttribute('value') ?? '0');
  if (!Number.isFinite(intensity) || intensity < 0 || !Number.isFinite(rotation)) throw new Error('Réglages d’environnement invalides.');
  return { type: 'DomeLight', name: graph.getAttribute('name') ?? 'environment',
    properties: { color: [1, 1, 1], parameters: { intensity, exposure: 0 },
      rotate: [0, rotation, 0], texture: new URL(file, resourceRoot).href } };
}
