import { strFromU8, unzipSync } from 'fflate';
import { alignMidiNotes, type MidiFile, type MidiPart } from './midi.ts';

export interface ScoreImage {
  image: string;
  width: number;
  height: number;
  animation?: ScoreAnimation;
}

export interface ScoreAnimation {
  tempo: number;
  tempoDefault: boolean;
  staffLines: number[];
  notes: Array<{ x: number; y: number; time: number; duration: number; midi: number; part: string; voice: number; velocity?: number }>;
  diagnostics?: string[];
  /** Vector engraving (option `vector`): filled outlines in the normalized coordinates of `notes`. */
  glyphs?: ScoreGlyph[];
}

/** One engraved element: closed contours `[x0, y0, x1, y1, …]` filled with the even-odd rule. */
export interface ScoreGlyph {
  kind: string;
  contours: number[][];
}

export interface ScoreRenderOptions {
  excerptSeconds?: number;
  /** Keeps the first measures of every part. */
  excerptMeasures?: number;
  /** Engraves to SVG and returns the outlines of every element in `animation.glyphs`. */
  vector?: boolean;
  paperTextureUrl?: string;
  midi?: MidiFile;
}

const MAX_MXL_BYTES = 16 * 1024 * 1024;
const MAX_MXL_XML_BYTES = 8 * 1024 * 1024;
const MAX_MXL_EXTRACTED_BYTES = 16 * 1024 * 1024;

export function decodeMxlMusicXml(archive: Uint8Array): string {
  if (archive.length === 0 || archive.length > MAX_MXL_BYTES) {
    throw new Error('MXL : archive vide ou trop volumineux (limite 16 Mio).');
  }
  let extractedBytes = 0;
  let extractedFiles = 0;
  const files = unzipSync(archive, {
    filter: file => {
      if (file.name !== 'META-INF/container.xml' && !/\.xml$/i.test(file.name)) return false;
      if (file.originalSize > MAX_MXL_XML_BYTES || extractedFiles >= 4
        || extractedBytes + file.originalSize > MAX_MXL_EXTRACTED_BYTES) return false;
      extractedFiles++;
      extractedBytes += file.originalSize;
      return true;
    },
  });
  const containerBytes = files['META-INF/container.xml'];
  if (!containerBytes) throw new Error('MXL : META-INF/container.xml absent ou trop volumineux.');
  const container = new DOMParser().parseFromString(strFromU8(containerBytes), 'application/xml');
  if (container.querySelector('parsererror')) throw new Error('MXL : META-INF/container.xml invalide.');
  const rootfile = [...container.getElementsByTagName('*')].find(element => element.localName === 'rootfile');
  const path = rootfile?.getAttribute('full-path');
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '..')) {
    throw new Error('MXL : chemin de partition invalide dans META-INF/container.xml.');
  }
  const score = files[path];
  if (!score) throw new Error(`MXL : fichier MusicXML ${path} absent ou trop volumineux.`);
  return strFromU8(score);
}

function elementChildren(element: Element): Element[] {
  return [...element.children];
}

function firstChild(element: Element, localName: string): Element | undefined {
  return elementChildren(element).find(child => child.localName === localName);
}

interface TempoEvent {
  quarter: number;
  bpm: number;
  explicit?: boolean;
}

interface MeasureTiming {
  quarters: number;
  tempoEvents: TempoEvent[];
  /** Direction elements with their written position in quarters. */
  directions: { quarter: number; element: Element }[];
}

function tempoFromElement(element: Element): number | undefined {
  if (element.localName === 'sound') {
    const tempo = Number(element.getAttribute('tempo'));
    return Number.isFinite(tempo) && tempo > 0 ? tempo : undefined;
  }
  if (element.localName !== 'metronome') return undefined;
  const beatUnit = firstChild(element, 'beat-unit')?.textContent?.trim();
  const quarterUnits: Record<string, number> = {
    maxima: 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5,
    '16th': 0.25, '32nd': 0.125, '64th': 0.0625, '128th': 0.03125,
  };
  const duration = beatUnit ? quarterUnits[beatUnit] : undefined;
  const perMinute = Number(firstChild(element, 'per-minute')?.textContent);
  if (!duration || !Number.isFinite(perMinute) || perMinute <= 0) return undefined;
  const dots = elementChildren(element).filter(child => child.localName === 'beat-unit-dot').length;
  const dotMultiplier = dots ? 2 - 2 ** -dots : 1;
  return perMinute * duration * dotMultiplier;
}

function measureTiming(
  measure: Element,
  divisions: { value: number },
  startQuarter = 0,
): MeasureTiming {
  let cursor = 0;
  let furthest = 0;
  const tempoEvents: TempoEvent[] = [];
  const directions: MeasureTiming['directions'] = [];
  for (const element of elementChildren(measure)) {
    if (element.localName === 'attributes') {
      const value = Number(firstChild(element, 'divisions')?.textContent);
      if (Number.isFinite(value) && value > 0) divisions.value = value;
      continue;
    }
    if (element.localName === 'direction') {
      const offset = Number(firstChild(element, 'offset')?.textContent ?? 0);
      if (!Number.isFinite(offset)) throw new Error('MusicXML excerpt : décalage de direction invalide.');
      directions.push({ quarter: startQuarter + (cursor + offset) / divisions.value, element });
      for (const mark of [...element.getElementsByTagName('*')]) {
        const bpm = tempoFromElement(mark);
        if (bpm !== undefined) tempoEvents.push({ quarter: startQuarter + (cursor + offset) / divisions.value, bpm, explicit: true });
      }
      continue;
    }
    if (element.localName === 'sound') {
      const bpm = tempoFromElement(element);
      if (bpm !== undefined) tempoEvents.push({ quarter: startQuarter + cursor / divisions.value, bpm, explicit: true });
      continue;
    }
    if (!['note', 'backup', 'forward'].includes(element.localName)) continue;
    const rawDuration = Number(firstChild(element, 'duration')?.textContent);
    if (!Number.isFinite(rawDuration) || rawDuration < 0) {
      if (element.localName === 'note' && firstChild(element, 'grace')) continue;
      throw new Error('MusicXML excerpt : durée de mesure invalide.');
    }
    if (element.localName === 'backup') cursor -= rawDuration;
    else if (element.localName === 'forward') cursor += rawDuration;
    else if (!firstChild(element, 'chord') && !firstChild(element, 'grace')) cursor += rawDuration;
    if (cursor < 0) throw new Error('MusicXML excerpt : position négative dans une mesure.');
    furthest = Math.max(furthest, cursor);
  }
  if (!divisions.value) throw new Error('MusicXML excerpt : divisions MusicXML absentes.');
  return { quarters: furthest / divisions.value, tempoEvents, directions };
}

/** MIDI velocities (0 to 1) of the standard dynamic marks. */
const DYNAMIC_MARKS: Readonly<Record<string, number>> = {
  pppppp: 0.05, ppppp: 0.08, pppp: 0.12, ppp: 0.2, pp: 0.3, p: 0.42, mp: 0.54, mf: 0.66,
  f: 0.78, ff: 0.88, fff: 0.95, ffff: 1, fffff: 1, ffffff: 1, sf: 0.88, sfz: 0.88, fz: 0.88, rf: 0.78,
};

/**
 * Velocity of a voice of a part at a written position, from the dynamic marks of its staff
 * (`<sound dynamics>` first: percent of the forte velocity 90; marks without `<staff>` apply to
 * every staff) and crescendo/diminuendo wedges, interpolated up to the next mark or by ±0.15
 * without one. Undefined for a part without dynamics.
 */
function dynamicsOf(part: Element): ((voice: number, quarter: number) => number) | undefined {
  type Mark = { quarter: number; velocity: number; staff: number | undefined };
  const marks: Mark[] = [];
  const wedges: { start: number; stop: number; sign: number; staff: number | undefined }[] = [];
  const open = new Map<number | undefined, { start: number; sign: number }>();
  const staffOfVoice = new Map<number, number>();
  const divisions = { value: 0 };
  let startQuarter = 0;
  for (const measure of elementChildren(part).filter(child => child.localName === 'measure')) {
    const timing = measureTiming(measure, divisions, startQuarter);
    for (const { quarter, element } of timing.directions) {
      const staffText = firstChild(element, 'staff')?.textContent;
      const staff = staffText ? Number(staffText) : undefined;
      const soundText = firstChild(element, 'sound')?.getAttribute('dynamics');
      const sound = soundText ? Number(soundText) : NaN;
      const mark = element.querySelector('dynamics > *')?.localName;
      const velocity = Number.isFinite(sound) && sound >= 0 ? Math.min(1, sound * 0.9 / 127) : mark ? DYNAMIC_MARKS[mark] : undefined;
      if (velocity !== undefined) marks.push({ quarter, velocity, staff });
      for (const wedge of element.getElementsByTagName('wedge')) {
        const type = wedge.getAttribute('type');
        if (type === 'crescendo' || type === 'diminuendo') open.set(staff, { start: quarter, sign: type === 'crescendo' ? 1 : -1 });
        else if (type === 'stop' && open.has(staff)) {
          const started = open.get(staff)!;
          wedges.push({ ...started, staff, stop: Math.max(quarter, started.start + 1e-6) });
          open.delete(staff);
        }
      }
    }
    for (const note of elementChildren(measure).filter(child => child.localName === 'note')) {
      const voice = Number(firstChild(note, 'voice')?.textContent ?? 1);
      const staff = Number(firstChild(note, 'staff')?.textContent ?? 1);
      if (!staffOfVoice.has(voice)) staffOfVoice.set(voice, staff);
    }
    startQuarter += timing.quarters;
  }
  if (!marks.length) return undefined;
  marks.sort((a, b) => a.quarter - b.quarter);
  return (voice, quarter) => {
    const staff = staffOfVoice.get(voice) ?? 1;
    const own = marks.filter(mark => mark.staff === undefined || mark.staff === staff);
    if (!own.length) return marks[0]!.velocity;
    const markAt = (at: number): Mark => own.filter(mark => mark.quarter <= at + 1e-9).at(-1) ?? own[0]!;
    const latest = markAt(quarter);
    let velocity = latest.velocity;
    for (const wedge of wedges) {
      if (wedge.staff !== undefined && wedge.staff !== staff) continue;
      // A mark written after the start of the wedge overrides it.
      if (quarter < wedge.start || (latest.quarter <= quarter + 1e-9 && latest.quarter > wedge.start + 1e-9)) continue;
      const from = markAt(wedge.start).velocity;
      const next = own.find(mark => mark.quarter > wedge.start + 1e-9 && mark.quarter <= wedge.stop + 2);
      const to = Math.min(1, Math.max(0.05, next?.velocity ?? from + 0.15 * wedge.sign));
      velocity = quarter <= wedge.stop ? from + (to - from) * (quarter - wedge.start) / (wedge.stop - wedge.start) : to;
    }
    return velocity;
  };
}

function tempoMapForExcerpt(parts: Element[], fallbackTempo: number): TempoEvent[] {
  const events: TempoEvent[] = [];
  const divisions = { value: 0 };
  let startQuarter = 0;
  for (const measure of elementChildren(parts[0]!).filter(child => child.localName === 'measure')) {
    const timing = measureTiming(measure, divisions, startQuarter);
    events.push(...timing.tempoEvents);
    startQuarter += timing.quarters;
  }
  events.sort((a, b) => a.quarter - b.quarter);
  const deduplicated = events.filter((event, index) =>
    index === events.length - 1 || events[index + 1]!.quarter !== event.quarter);
  if (!deduplicated.length || deduplicated[0]!.quarter > 0) deduplicated.unshift({ quarter: 0, bpm: fallbackTempo, explicit: false });
  return deduplicated;
}

function secondsAtQuarter(quarter: number, tempoMap: TempoEvent[]): number {
  let seconds = 0;
  let position = 0;
  let bpm = tempoMap[0]!.bpm;
  for (const event of tempoMap.slice(1)) {
    if (event.quarter >= quarter) break;
    seconds += (event.quarter - position) * 60 / bpm;
    position = event.quarter;
    bpm = event.bpm;
  }
  return seconds + (quarter - position) * 60 / bpm;
}

function excerptMusicXml(xml: string, durationSeconds: number): string {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 180) {
    throw new Error('MusicXML excerpt : durée attendue dans (0, 180] secondes.');
  }
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror') || document.documentElement.localName !== 'score-partwise') {
    throw new Error('MusicXML : document score-partwise invalide.');
  }
  const parts = [...document.getElementsByTagName('*')].filter(element => element.localName === 'part');
  if (!parts.length) throw new Error('MusicXML excerpt : aucune partie trouvée.');

  const tempoMap = tempoMapForExcerpt(parts, 120);
  const measuresByPart = parts.map(part => elementChildren(part).filter(child => child.localName === 'measure'));
  const measureCount = Math.min(...measuresByPart.map(measures => measures.length));
  const divisionsByPart = parts.map(() => ({ value: 0 }));
  let elapsedQuarters = 0;
  let keptMeasures = 0;
  while (keptMeasures < measureCount && secondsAtQuarter(elapsedQuarters, tempoMap) < durationSeconds) {
    const lengths = measuresByPart.map((measures, partIndex) =>
      measureTiming(measures[keptMeasures]!, divisionsByPart[partIndex]!).quarters);
    const length = Math.max(...lengths);
    if (length <= 0) throw new Error('MusicXML excerpt : mesure de durée nulle.');
    elapsedQuarters += length;
    keptMeasures++;
  }
  if (secondsAtQuarter(elapsedQuarters, tempoMap) + 1e-6 < durationSeconds) {
    throw new Error('MusicXML excerpt : le document est plus court que la durée demandée.');
  }
  for (const measures of measuresByPart) {
    for (const measure of measures.slice(keptMeasures)) measure.remove();
  }
  return new XMLSerializer().serializeToString(document);
}

function excerptMeasuresXml(xml: string, count: number): string {
  if (!Number.isInteger(count) || count < 1) throw new Error('MusicXML excerpt : nombre de mesures entier positif attendu.');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror') || document.documentElement.localName !== 'score-partwise') {
    throw new Error('MusicXML : document score-partwise invalide.');
  }
  const parts = [...document.getElementsByTagName('*')].filter(element => element.localName === 'part');
  if (!parts.length) throw new Error('MusicXML excerpt : aucune partie trouvée.');
  for (const part of parts) {
    const measures = elementChildren(part).filter(child => child.localName === 'measure');
    if (measures.length < count) throw new Error(`MusicXML excerpt : la partition n'a que ${measures.length} mesures.`);
    for (const measure of measures.slice(count)) measure.remove();
  }
  return new XMLSerializer().serializeToString(document);
}

const GLYPH_KINDS: ReadonlyArray<[string, string]> = [
  ['vf-notehead', 'notehead'], ['vf-stem', 'stem'], ['vf-flag', 'flag'], ['vf-beam', 'beam'], ['vf-ledgers', 'ledger'],
  ['vf-stavebarline', 'barline'], ['vf-stave', 'staff'], ['vf-clef', 'clef'], ['vf-keysignature', 'keysignature'],
  ['vf-timesignature', 'timesignature'], ['vf-stavetie', 'tie'], ['vf-pedalmarking', 'pedal'], ['vf-brace', 'brace'],
  ['vf-connector', 'connector'], ['osmd-wedge', 'wedge'], ['vf-modifiers', 'modifier'],
];

/** Subpaths of an SVG path, flattened to polylines in user units. */
export function flattenSvgPath(d: string, tolerance = 0.25): { points: number[]; closed: boolean }[] {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  const paths: { points: number[]; closed: boolean }[] = [];
  let current: { points: number[]; closed: boolean } | undefined;
  let x = 0, y = 0, startX = 0, startY = 0, command = '';
  let lastControl: [number, number] | undefined;
  let index = 0;
  const number = (): number => {
    const value = Number(tokens[index++]);
    if (!Number.isFinite(value)) throw new Error(`SVG : chemin invalide « ${d.slice(0, 40)} ».`);
    return value;
  };
  const push = (px: number, py: number): void => {
    current ??= { points: [x, y], closed: false };
    const points = current.points;
    if (points[points.length - 2] !== px || points[points.length - 1] !== py) points.push(px, py);
  };
  const steps = (length: number): number => Math.max(1, Math.min(64, Math.ceil(Math.sqrt(length / tolerance))));
  while (index < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[index]!)) command = tokens[index++]!;
    else if (!command) throw new Error('SVG : commande de chemin manquante.');
    const relative = command === command.toLowerCase();
    const ox = relative ? x : 0, oy = relative ? y : 0;
    switch (command.toUpperCase()) {
      case 'M': {
        if (current && current.points.length >= 4) paths.push(current);
        x = ox + number(); y = oy + number();
        startX = x; startY = y;
        current = { points: [x, y], closed: false };
        command = relative ? 'l' : 'L';
        lastControl = undefined;
        break;
      }
      case 'L': { const nx = ox + number(), ny = oy + number(); push(nx, ny); x = nx; y = ny; lastControl = undefined; break; }
      case 'H': { const nx = ox + number(); push(nx, y); x = nx; lastControl = undefined; break; }
      case 'V': { const ny = oy + number(); push(x, ny); y = ny; lastControl = undefined; break; }
      case 'C':
      case 'S': {
        const [x1, y1] = command.toUpperCase() === 'C' ? [ox + number(), oy + number()]
          : lastControl ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
        const x2 = ox + number(), y2 = oy + number(), x3 = ox + number(), y3 = oy + number();
        const n = steps(Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2));
        for (let k = 1; k <= n; k++) {
          const t = k / n, u = 1 - t;
          push(u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
        }
        x = x3; y = y3; lastControl = [x2, y2];
        break;
      }
      case 'Q':
      case 'T': {
        const [x1, y1] = command.toUpperCase() === 'Q' ? [ox + number(), oy + number()]
          : lastControl ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
        const x2 = ox + number(), y2 = oy + number();
        const n = steps(Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1));
        for (let k = 1; k <= n; k++) {
          const t = k / n, u = 1 - t;
          push(u * u * x + 2 * u * t * x1 + t * t * x2, u * u * y + 2 * u * t * y1 + t * t * y2);
        }
        x = x2; y = y2; lastControl = [x1, y1];
        break;
      }
      case 'A': {
        let rx = Math.abs(number()), ry = Math.abs(number());
        const phi = number() * Math.PI / 180, large = number() !== 0, sweep = number() !== 0;
        const nx = ox + number(), ny = oy + number();
        lastControl = undefined;
        if (!rx || !ry) { push(nx, ny); x = nx; y = ny; break; }
        // SVG endpoint to center parameterization (SVG 1.1, appendix F.6.5).
        const cos = Math.cos(phi), sin = Math.sin(phi);
        const dx = (x - nx) / 2, dy = (y - ny) / 2;
        const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
        const lambda = x1p * x1p / (rx * rx) + y1p * y1p / (ry * ry);
        if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
        const numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
        const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
        const cxp = factor * rx * y1p / ry, cyp = -factor * ry * x1p / rx;
        const cx = cos * cxp - sin * cyp + (x + nx) / 2, cy = sin * cxp + cos * cyp + (y + ny) / 2;
        const angle = (ux: number, uy: number, vx: number, vy: number): number =>
          Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        const theta = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
        let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
        if (!sweep && delta > 0) delta -= 2 * Math.PI;
        if (sweep && delta < 0) delta += 2 * Math.PI;
        const n = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 12)));
        for (let k = 1; k <= n; k++) {
          const a = theta + delta * k / n;
          push(cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos);
        }
        x = nx; y = ny;
        break;
      }
      case 'Z': {
        if (current) {
          current.closed = true;
          if (current.points.length >= 4) paths.push(current);
          current = undefined;
        }
        x = startX; y = startY; lastControl = undefined;
        break;
      }
      default:
        throw new Error(`SVG : commande de chemin « ${command} » non prise en charge.`);
    }
  }
  if (current && current.points.length >= 4) paths.push(current);
  return paths;
}

/** Filled outlines of an OSMD/VexFlow SVG page; strokes become one rectangle shape per segment. */
function svgGlyphs(svg: SVGSVGElement, width: number, height: number): ScoreGlyph[] {
  const glyphs: ScoreGlyph[] = [];
  const normalize = (points: readonly number[]): number[] => points.map((value, i) => i % 2 ? value / height : value / width);
  for (const element of svg.querySelectorAll<SVGGeometryElement>('path, rect')) {
    if (element.closest('text')) continue;
    let kind = 'other';
    for (let node: Element | null = element; node && node !== svg && kind === 'other'; node = node.parentElement) {
      const classes = node.classList;
      kind = GLYPH_KINDS.find(([name]) => classes.contains(name))?.[1] ?? 'other';
    }
    const style = getComputedStyle(element);
    const filled = style.fill !== 'none' && style.fillOpacity !== '0';
    const stroked = style.stroke !== 'none' && Number.parseFloat(style.strokeWidth) > 0;
    let subpaths: { points: number[]; closed: boolean }[];
    if (element instanceof SVGRectElement) {
      const x = element.x.baseVal.value, y = element.y.baseVal.value;
      const w = element.width.baseVal.value, h = element.height.baseVal.value;
      subpaths = [{ points: [x, y, x + w, y, x + w, y + h, x, y + h], closed: true }];
    } else {
      subpaths = flattenSvgPath(element.getAttribute('d') ?? '');
    }
    if (filled) {
      const contours = subpaths.filter(path => path.points.length >= 6).map(path => normalize(path.points));
      if (contours.length) glyphs.push({ kind, contours });
    } else if (stroked) {
      const half = Number.parseFloat(style.strokeWidth) / 2;
      for (const path of subpaths) {
        const points = path.closed ? [...path.points, path.points[0]!, path.points[1]!] : path.points;
        for (let i = 2; i < points.length; i += 2) {
          const ax = points[i - 2]!, ay = points[i - 1]!, bx = points[i]!, by = points[i + 1]!;
          const length = Math.hypot(bx - ax, by - ay);
          if (!(length > 0)) continue;
          const nx = -(by - ay) / length * half, ny = (bx - ax) / length * half;
          glyphs.push({ kind, contours: [normalize([ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny])] });
        }
      }
    }
  }
  return glyphs;
}

/** Ordinates of the staff lines drawn in an OSMD/VexFlow SVG page, normalized by its height. */
function svgStaffLines(svg: SVGSVGElement, height: number): number[] {
  const lines = new Set<number>();
  for (const path of svg.querySelectorAll('.vf-stave path')) {
    const match = /^M\s*[-\d.]+\s+([-\d.]+)\s*L\s*[-\d.]+\s+([-\d.]+)\s*$/.exec(path.getAttribute('d') ?? '');
    if (match && match[1] === match[2]) lines.add(Math.round(Number(match[1]) * 100) / 100);
  }
  if (!lines.size) throw new Error('MusicXML animation : lignes de portée introuvables.');
  return [...lines].sort((a, b) => a - b).map(y => y / height);
}

/** Rasterizes an SVG page, downscaled to fit the 8192-pixel canvas limit. */
async function rasterizeSvg(svg: SVGSVGElement, width: number, height: number, background: string): Promise<HTMLCanvasElement> {
  const scale = Math.min(1, 8192 / width, 8192 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('MusicXML : contexte 2D indisponible.');
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
  return canvas;
}

function findStaffLines(canvas: HTMLCanvasElement): number[] {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('MusicXML animation : contexte 2D indisponible.');
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const candidates: Array<{ y: number; coverage: number }> = [];
  for (let y = 0; y < canvas.height; y++) {
    let coverage = 0;
    for (let x = 0; x < canvas.width; x++) {
      const offset = (y * canvas.width + x) * 4;
      if (data[offset]! + data[offset + 1]! + data[offset + 2]! > 240) coverage++;
    }
    if (coverage > canvas.width * 0.3) candidates.push({ y, coverage });
  }
  const lines: number[] = [];
  for (let start = 0; start < candidates.length;) {
    let end = start + 1;
    while (end < candidates.length && candidates[end]!.y === candidates[end - 1]!.y + 1) end++;
    const row = candidates.slice(start, end).reduce((best, candidate) =>
      candidate.coverage > best.coverage ? candidate : best);
    lines.push((row.y + 0.5) / canvas.height);
    start = end;
  }
  if (lines.length === 0) throw new Error('MusicXML animation : lignes de portée introuvables.');
  return lines;
}

async function compositePaperTexture(
  image: string,
  textureUrl: string,
  width: number,
  height: number,
  staffLines: number[],
): Promise<string> {
  const textureResponse = await fetch(textureUrl);
  if (!textureResponse.ok) throw new Error(`Texture papier HTTP ${textureResponse.status} : ${textureUrl}`);
  const texture = new Image();
  texture.src = URL.createObjectURL(await textureResponse.blob());
  try {
    await texture.decode();
    const score = new Image();
    score.src = image;
    await score.decode();
    const scoreCanvas = document.createElement('canvas');
    scoreCanvas.width = width;
    scoreCanvas.height = height;
    const scoreContext = scoreCanvas.getContext('2d');
    if (!scoreContext) throw new Error('Texture papier : contexte 2D indisponible.');
    scoreContext.drawImage(score, 0, 0, width, height);
    for (const line of staffLines) {
      scoreContext.clearRect(0, Math.round(line * height) - 1, width, 2);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Texture papier : contexte 2D indisponible.');
    context.fillStyle = '#070b13';
    context.fillRect(0, 0, width, height);
    context.globalAlpha = 0.16;
    context.drawImage(texture, 0, 0, width, height);
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'lighten';
    context.drawImage(scoreCanvas, 0, 0);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(texture.src);
  }
}

function validateAnimationXml(xml: string): void {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror') || document.documentElement.localName !== 'score-partwise') {
    throw new Error('MusicXML : document score-partwise invalide.');
  }
  for (const mark of document.querySelectorAll('sound[tempo], metronome')) {
    if (!mark.closest('measure') || !mark.closest('part')) {
      throw new Error('MusicXML animation : indication de tempo hors d\'une mesure.');
    }
    if (mark.localName === 'sound') {
      const tempo = Number(mark.getAttribute('tempo'));
      if (!Number.isFinite(tempo) || tempo <= 0) throw new Error('MusicXML animation : tempo invalide.');
    }
  }
}

type Osmd = import('opensheetmusicdisplay').OpenSheetMusicDisplay;
type ScoreNote = ScoreAnimation['notes'][number];

const FERMATAS = new Set([10, 11]);
const ARPEGGIO_DOWN = new Set([1, 3, 5]);
const LETTER_STEPS = [0, 2, 4, 5, 7, 9, 11];
const ACCIDENTAL_MARKS: Readonly<Record<string, number>> = {
  sharp: 1, natural: 0, flat: -1, 'double-sharp': 2, 'sharp-sharp': 2, 'flat-flat': -2,
};

/** Diatonic neighbor of a written note (natural, or with the ornament's accidental mark). */
function neighbor(midi: number, direction: 1 | -1, mark: string | undefined): number {
  const pitchClass = ((midi % 12) + 12) % 12;
  const letter = LETTER_STEPS.reduce((best, step, index) => step <= pitchClass ? index : best, 0);
  const natural = midi - pitchClass + LETTER_STEPS[letter]!;
  const target = letter + direction;
  const step = target === 7 ? 12 : target === -1 ? LETTER_STEPS[6]! - 12 : LETTER_STEPS[target]!;
  return natural - LETTER_STEPS[letter]! + step + (mark === undefined ? 0 : ACCIDENTAL_MARKS[mark] ?? 0);
}

/** Written-to-sounding transposition per part and measure, from MusicXML <transpose>. */
function transpositions(document: Document): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const part of [...document.getElementsByTagName('*')].filter(element => element.localName === 'part')) {
    let current = 0;
    const measures = elementChildren(part).filter(child => child.localName === 'measure');
    result.set(part.getAttribute('id') ?? '', measures.map(measure => {
      const transpose = [...measure.getElementsByTagName('*')].find(element => element.localName === 'transpose');
      if (transpose) {
        current = Number(firstChild(transpose, 'chromatic')?.textContent ?? 0)
          + 12 * Number(firstChild(transpose, 'octave-change')?.textContent ?? 0);
        if (!Number.isFinite(current)) throw new Error('MusicXML animation : transposition invalide.');
      }
      return current;
    }));
  }
  return result;
}

/** For each part, the measures written as measure repeats and the measure each one replays. */
function measureRepeats(document: Document): Map<string, Map<number, number>> {
  const result = new Map<string, Map<number, number>>();
  for (const part of [...document.getElementsByTagName('*')].filter(element => element.localName === 'part')) {
    const repeats = new Map<number, number>();
    let start = -1;
    let span = 1;
    elementChildren(part).filter(child => child.localName === 'measure').forEach((measure, index) => {
      const mark = [...measure.getElementsByTagName('*')].find(element => element.localName === 'measure-repeat');
      if (mark?.getAttribute('type') === 'stop') start = -1;
      if (mark?.getAttribute('type') === 'start') {
        start = index;
        span = Math.max(1, Number(mark.textContent?.trim() || 1));
      }
      if (start >= 0 && start - span >= 0) repeats.set(index, start - span + (index - start) % span);
    });
    result.set(part.getAttribute('id') ?? '', repeats);
  }
  return result;
}

/**
 * Notes as performed: follows OSMD's playback iterator through repeats, endings, D.C./D.S., coda
 * and fine, then interprets fermatas, rolled chords, grace notes, ornaments, ties, transposition and
 * measure repeats. Every note keeps the engraved position of the symbol that produces it.
 */
function performedNotes(
  score: Osmd, bounds: { width: number; height: number }, document: Document,
  tempoMap: TempoEvent[], excerptSeconds: number | undefined,
): ScoreNote[] {
  type SourceNote = { Pitch?: { Frequency: number }; Length: { RealValue: number }; isRest(): boolean;
    NoteTies: readonly { StartNote: unknown; Duration: { RealValue: number } }[]; displayStepUnpitched?: number;
    displayOctaveUnpitched?: number };
  type Entry = { Notes: SourceNote[]; IsGrace: boolean; GraceAfterMainNote: boolean;
    ParentVoice: { VoiceId: number; Parent: { IdString: string } };
    Articulations?: readonly { articulationEnum: number }[]; Arpeggio?: { notes: readonly SourceNote[]; type: number };
    OrnamentContainer?: { GetOrnament: number; AccidentalAboveXml?: string; AccidentalBelowXml?: string } };
  const positions = new Map<SourceNote, { x: number; y: number }>();
  /** Grace entries before a beat, by part, voice and written quarter; the playback iterator skips them. */
  const graceEntries = new Map<string, Entry[]>();
  const measureX: number[] = [];
  score.GraphicSheet.MeasureList.forEach((measures, index) => {
    for (const measure of measures) {
      if (!measure) continue;
      const x = measure.PositionAndShape.AbsolutePosition.x * 10 / bounds.width;
      measureX[index] = Math.min(measureX[index] ?? Infinity, x);
      for (const entry of measure.staffEntries) {
        for (const voice of entry.graphicalVoiceEntries) {
          for (const note of voice.notes) {
            const point = note.PositionAndShape.AbsolutePosition;
            const source = note.sourceNote as unknown as SourceNote & { ParentVoiceEntry: Entry; getAbsoluteTimestamp(): { RealValue: number } };
            positions.set(source, { x: point.x * 10 / bounds.width, y: point.y * 10 / bounds.height });
            const owner = source.ParentVoiceEntry;
            if (owner.IsGrace && !owner.GraceAfterMainNote) {
              const key = `${owner.ParentVoice.Parent.IdString}:${owner.ParentVoice.VoiceId}:${(source.getAbsoluteTimestamp().RealValue * 4).toFixed(6)}`;
              const list = graceEntries.get(key) ?? [];
              if (!list.includes(owner)) list.push(owner);
              graceEntries.set(key, list);
            }
          }
        }
      }
    }
  });
  const transposed = transpositions(document);
  const repeats = measureRepeats(document);
  const bpmAt = (quarter: number): number => tempoMap.filter(event => event.quarter <= quarter + 1e-9).at(-1)?.bpm ?? tempoMap[0]!.bpm;
  const midiOf = (note: SourceNote, part: string, measure: number): number => {
    const written = note.Pitch
      ? Math.round(69 + 12 * Math.log2(note.Pitch.Frequency / 440))
      : 12 * ((note.displayOctaveUnpitched ?? 4) + 1) + (note.displayStepUnpitched ?? 0);
    return written + (transposed.get(part)?.[measure] ?? 0);
  };

  // Playback steps: enrolled (performed) and written positions in quarters, and their entries.
  const steps: { enrolled: number; written: number; measure: number; measureStart: number; entries: Entry[] }[] = [];
  const iterator = score.Sheet.MusicPartManager.getIterator();
  for (let guard = 0; !iterator.EndReached; guard++) {
    if (guard > 1_000_000) throw new Error('MusicXML animation : lecture des reprises interrompue (boucle).');
    const enrolled = iterator.CurrentEnrolledTimestamp.RealValue * 4;
    steps.push({
      enrolled, written: iterator.CurrentSourceTimestamp.RealValue * 4, measure: iterator.CurrentMeasureIndex,
      measureStart: enrolled - iterator.CurrentRelativeInMeasureTimestamp.RealValue * 4,
      // The iterator reuses its entry array: keep a copy.
      entries: [...iterator.CurrentVoiceEntries] as unknown as Entry[],
    });
    iterator.moveToNext();
  }
  // Performed seconds: the written tempo map inside contiguous passages, the tempo of the jump
  // origin across a repeat or jump.
  const breakpoints: { enrolled: number; written: number; seconds: number; contiguous: boolean }[] = [];
  steps.forEach((step, index) => {
    const previous = breakpoints[index - 1];
    if (!previous) {
      breakpoints.push({ enrolled: step.enrolled, written: step.written, seconds: secondsAtQuarter(step.written, tempoMap), contiguous: true });
      return;
    }
    const contiguous = Math.abs((step.enrolled - previous.enrolled) - (step.written - previous.written)) < 1e-9;
    const seconds = previous.seconds + (contiguous
      ? secondsAtQuarter(step.written, tempoMap) - secondsAtQuarter(previous.written, tempoMap)
      : (step.enrolled - previous.enrolled) * 60 / bpmAt(previous.written));
    breakpoints.push({ enrolled: step.enrolled, written: step.written, seconds, contiguous });
  });
  const holds: { enrolled: number; seconds: number }[] = [];
  const baseSeconds = (enrolled: number): number => {
    let low = 0;
    for (let high = breakpoints.length - 1; low < high;) {
      const middle = (low + high + 1) >> 1;
      if (breakpoints[middle]!.enrolled <= enrolled + 1e-9) low = middle; else high = middle - 1;
    }
    const at = breakpoints[low]!;
    return at.seconds + secondsAtQuarter(at.written + enrolled - at.enrolled, tempoMap) - secondsAtQuarter(at.written, tempoMap);
  };
  const secondsAt = (enrolled: number): number =>
    baseSeconds(enrolled) + holds.reduce((sum, hold) => hold.enrolled <= enrolled + 1e-9 ? sum + hold.seconds : sum, 0);

  for (const step of steps) {
    for (const entry of step.entries) {
      if (!(entry.Articulations ?? []).some(articulation => FERMATAS.has(articulation.articulationEnum))) continue;
      // A fermata doubles its note or rest, capped at three seconds.
      const end = step.enrolled + Math.max(...entry.Notes.map(note => note.Length.RealValue * 4));
      const seconds = Math.min(3, baseSeconds(end) - baseSeconds(step.enrolled));
      const existing = holds.find(hold => Math.abs(hold.enrolled - end) < 1e-9);
      if (existing) existing.seconds = Math.max(existing.seconds, seconds);
      else holds.push({ enrolled: end, seconds });
    }
  }

  type Event = Omit<ScoreNote, 'time' | 'duration'> & { start: number; end: number };
  const events: Event[] = [];
  const played = new Map<string, { offset: number; length: number; x: number; y: number; midi: number; voice: number }[]>();
  /** Measure repeats replay the first performed pass of their source measure. */
  const firstPass = new Map<string, number>();
  const lastPosition = new Map<string, { x: number; y: number }>();
  const replayed = new Set<string>();
  const dynamics = new Map([...document.getElementsByTagName('part')].map(part => [part.getAttribute('id') ?? '', dynamicsOf(part)]));
  /** Events of the current entry receive the velocity of its written position. */
  let tagged = 0;
  let velocity: number | undefined;
  const tag = (): void => {
    for (; tagged < events.length; tagged++) if (velocity !== undefined) events[tagged]!.velocity = velocity;
  };
  for (const step of steps) {
    for (const entry of step.entries) {
      const part = entry.ParentVoice.Parent.IdString;
      tag();
      velocity = dynamics.get(part)?.(entry.ParentVoice.VoiceId, step.written);
      const voice = entry.ParentVoice.VoiceId;
      const repeatOf = repeats.get(part)?.get(step.measure);
      if (repeatOf !== undefined) {
        // Measure repeat: replays the source measure's notes, moved onto this measure.
        const key = `${part}:${step.measure}:${step.measureStart}`;
        if (replayed.has(key)) continue;
        replayed.add(key);
        const shift = (measureX[step.measure] ?? 0) - (measureX[repeatOf] ?? 0);
        for (const note of played.get(`${part}:${repeatOf}`) ?? []) {
          const start = secondsAt(step.measureStart + note.offset);
          events.push({ x: note.x + shift, y: note.y, midi: note.midi, part, voice: note.voice, start,
            end: secondsAt(step.measureStart + note.offset + note.length) });
        }
        continue;
      }
      if (entry.IsGrace) continue;
      const graces = graceEntries.get(`${part}:${voice}:${step.written.toFixed(6)}`) ?? [];
      const start = secondsAt(step.enrolled);
      const sounding = entry.Notes.filter(note => !note.isRest() && !note.NoteTies.some(tie => tie.StartNote !== note));
      if (!sounding.length) continue;
      const lengthQuarters = Math.max(...sounding.map(note =>
        (note.NoteTies.find(tie => tie.StartNote === note)?.Duration.RealValue ?? note.Length.RealValue) * 4));
      const end = secondsAt(step.enrolled + lengthQuarters);
      const voiceKey = `${part}:${voice}`;
      const place = (note: SourceNote): { x: number; y: number } | undefined => {
        const position = positions.get(note) ?? lastPosition.get(voiceKey);
        if (position) lastPosition.set(voiceKey, position);
        return position;
      };
      // Grace notes before the beat: short notes just ahead of the main note.
      graces.forEach((grace, index) => {
        const graceLength = Math.min(0.07, (end - start) / 4);
        for (const note of grace.Notes) {
          const position = place(note);
          if (!position || note.isRest()) continue;
          const graceStart = Math.max(0, start - (graces.length - index) * graceLength);
          events.push({ ...position, midi: midiOf(note, part, step.measure), part, voice, start: graceStart, end: graceStart + graceLength });
        }
      });
      const ornament = entry.OrnamentContainer;
      const pitches = sounding.map(note => note.Pitch?.Frequency ?? 0).sort((a, b) => a - b);
      for (const note of sounding) {
        const position = place(note);
        if (!position) continue;
        const midi = midiOf(note, part, step.measure);
        const noteEnd = secondsAt(step.enrolled + (note.NoteTies.find(tie => tie.StartNote === note)?.Duration.RealValue
          ?? note.Length.RealValue) * 4);
        let noteStart = start;
        const arpeggio = entry.Arpeggio;
        if (arpeggio && arpeggio.notes.length > 1 && arpeggio.notes.includes(note)) {
          // Rolled chord: notes enter one after another over at most half of the chord.
          const below = pitches.filter(other => other < (note.Pitch?.Frequency ?? 0)).length;
          const rank = ARPEGGIO_DOWN.has(arpeggio.type) ? pitches.length - 1 - below : below;
          noteStart += rank * Math.min(0.06, (noteEnd - start) / (2 * pitches.length));
        }
        const melodic = ornament && note === sounding[sounding.length - 1] ? ornament : undefined;
        if (!melodic) {
          events.push({ ...position, midi, part, voice, start: noteStart, end: noteEnd });
        } else {
          const upper = neighbor(midi, 1, melodic.AccidentalAboveXml);
          const lower = neighbor(midi, -1, melodic.AccidentalBelowXml);
          const length = noteEnd - noteStart;
          const quick = Math.min(0.08, length / 4);
          // Trill (0), turns (1–4) and mordents (5, 6), as sequences of pitches and relative lengths.
          let figure: { midi: number; length: number }[];
          switch (melodic.GetOrnament) {
            case 0: {
              const count = Math.max(2, Math.floor(length / Math.min(0.11, length / 2)));
              figure = Array.from({ length: count }, (_, index) => ({ midi: index % 2 ? upper : midi, length: length / count }));
              break;
            }
            case 1: case 2: {
              const [first, last] = melodic.GetOrnament === 1 ? [upper, lower] : [lower, upper];
              figure = [{ midi: first, length: quick }, { midi, length: quick }, { midi: last, length: quick }, { midi, length: length - 3 * quick }];
              break;
            }
            case 3: case 4: {
              const [first, last] = melodic.GetOrnament === 3 ? [upper, lower] : [lower, upper];
              const held = length - 4 * quick;
              figure = [{ midi, length: held }, { midi: first, length: quick }, { midi, length: quick },
                { midi: last, length: quick }, { midi, length: quick }];
              break;
            }
            default: {
              const other = melodic.GetOrnament === 5 ? lower : upper;
              figure = [{ midi, length: quick }, { midi: other, length: quick }, { midi, length: length - 2 * quick }];
            }
          }
          let cursor = noteStart;
          for (const segment of figure) {
            if (segment.length <= 0) continue;
            events.push({ ...position, midi: segment.midi, part, voice, start: cursor, end: cursor + segment.length });
            cursor += segment.length;
          }
        }
        const record = `${part}:${step.measure}`;
        if (!firstPass.has(record)) firstPass.set(record, step.measureStart);
        if (firstPass.get(record) === step.measureStart) {
          const list = played.get(record) ?? [];
          played.set(record, list);
          list.push({ offset: step.enrolled - step.measureStart, length: lengthQuarters, ...position, midi, voice });
        }
      }
    }
  }
  tag();
  const notes: ScoreNote[] = [];
  for (const { start, end, ...note } of events) {
    if (excerptSeconds !== undefined && start >= excerptSeconds) continue;
    const duration = Math.min(end, excerptSeconds ?? Infinity) - start;
    if (![note.x, note.y, start, duration, note.midi].every(Number.isFinite)
        || note.x < 0 || note.x > 1 || note.y < 0 || note.y > 1 || duration <= 0 || note.midi < 0 || note.midi > 127) {
      throw new Error('MusicXML animation : note ou position invalide.');
    }
    notes.push({ ...note, time: start, duration });
  }
  return notes;
}

/** Render MusicXML to a browser-local PNG usable as a MaterialX image. */
export async function renderScoreImage(
  xml: string,
  withAnimation = false,
  options: ScoreRenderOptions = {},
): Promise<ScoreImage> {
  if (options.excerptSeconds !== undefined) {
    if (!withAnimation) throw new Error('MusicXML excerpt : animation: true est requis.');
    if (options.excerptMeasures !== undefined) throw new Error('MusicXML excerpt : excerptSeconds et excerptMeasures sont exclusifs.');
    xml = excerptMusicXml(xml, options.excerptSeconds);
  }
  if (options.excerptMeasures !== undefined) {
    if (!withAnimation) throw new Error('MusicXML excerpt : animation: true est requis.');
    xml = excerptMeasuresXml(xml, options.excerptMeasures);
  }
  if (options.vector && !withAnimation) throw new Error('MusicXML vector : animation: true est requis.');
  if (withAnimation) validateAnimationXml(xml);
  const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
  const container = document.createElement('div');
  Object.assign(container.style, {
    position: 'fixed', left: '-10000px', top: '0', width: '1024px',
    pointerEvents: 'none',
  });
  document.body.append(container);
  let score: InstanceType<typeof OpenSheetMusicDisplay> | undefined;
  const background = withAnimation ? '#070b13' : '#ffffff';
  try {
    score = new OpenSheetMusicDisplay(container, {
      backend: options.vector ? 'svg' : 'canvas', autoResize: false, keepWarm: false, disableCursor: true,
      ...(options.vector
        ? { drawMeasureNumbers: false, drawMetronomeMarks: false, drawPartNames: false, drawCredits: false }
        : { pageBackgroundColor: background }),
      defaultColorMusic: withAnimation ? '#cbd8e8' : '#000000',
      renderSingleHorizontalStaffline: withAnimation,
    });
    await score.load(xml);
    const errors = [...score.Sheet.SheetErrors.Errors, ...Object.values(score.Sheet.SheetErrors.measureErrors).flat()];
    if (errors.length) throw new Error(`MusicXML : ${errors.join('; ')}`);
    score.render();
    let canvas: HTMLCanvasElement;
    let glyphs: ScoreGlyph[] | undefined;
    let vectorStaffLines: number[] | undefined;
    let bounds: { width: number; height: number };
    if (options.vector) {
      const pages = container.querySelectorAll('svg');
      if (pages.length !== 1) throw new Error('MusicXML : une seule page est prise en charge.');
      const svg = pages[0]!;
      bounds = svg.getBoundingClientRect();
      if (!bounds.width || !bounds.height) throw new Error('MusicXML : la partition rendue est vide.');
      glyphs = svgGlyphs(svg, bounds.width, bounds.height);
      vectorStaffLines = svgStaffLines(svg, bounds.height);
      canvas = await rasterizeSvg(svg, bounds.width, bounds.height, background);
    } else {
      const canvases = container.querySelectorAll('canvas');
      if (canvases.length !== 1) throw new Error('MusicXML : une seule page est prise en charge.');
      canvas = canvases[0]!;
      if (!canvas.width || !canvas.height) throw new Error('MusicXML : la partition rendue est vide.');
      if (!withAnimation) return { image: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
      if (canvas.width > 8192 || canvas.height > 8192) {
        throw new Error('MusicXML animation : la partition dépasse 8192 pixels ; découper la partition.');
      }
      bounds = canvas.getBoundingClientRect();
    }
    // A sheet whose first tempo mark comes after its first notes starts at the 120 default.
    const startTempo = score.Sheet.HasBPMInfo ? score.Sheet.DefaultStartTempoInBpm : 120;
    const tempo = Number.isFinite(startTempo) && startTempo > 0 ? startTempo : 120;
    const musicDocument = new DOMParser().parseFromString(xml, 'application/xml');
    const parts = [...musicDocument.getElementsByTagName('*')].filter(element => element.localName === 'part');
    const tempoMap = tempoMapForExcerpt(parts, tempo);
    const initialTempo = tempoMap[0]!.bpm;
    const hasInitialTempo = tempoMap[0]!.explicit === true;
    const staffLines = vectorStaffLines ?? findStaffLines(canvas);
    if (!bounds.width || !bounds.height) throw new Error('MusicXML animation : dimensions de partition invalides.');
    const notes: ScoreAnimation['notes'] = [];
    notes.push(...performedNotes(score, bounds, musicDocument, tempoMap, options.excerptSeconds));
    if (!notes.length) throw new Error('MusicXML animation : aucune note jouable.');
    notes.sort((a, b) => a.time - b.time || a.part.localeCompare(b.part) || a.voice - b.voice || a.midi - b.midi);
    const musicParts: MidiPart[] = [...musicDocument.getElementsByTagName('*')]
      .filter(element => element.localName === 'score-part')
      .map(element => {
        const name = firstChild(element, 'part-name')?.textContent?.trim();
        return { id: element.getAttribute('id') ?? '', ...(name ? { name } : {}) };
      })
      .filter(part => part.id !== '');
    const aligned = options.midi
      ? alignMidiNotes(notes, options.midi, musicParts, options.excerptSeconds)
      : { notes, diagnostics: [] as string[] };
    const scoreImage = canvas.toDataURL('image/png');
    const image = options.paperTextureUrl
      ? await compositePaperTexture(scoreImage, options.paperTextureUrl, canvas.width, canvas.height, staffLines)
      : scoreImage;
    return { image, width: canvas.width, height: canvas.height,
      animation: {
        tempo: options.midi?.tempo ?? initialTempo,
        tempoDefault: options.midi?.tempoDefault ?? !hasInitialTempo,
        staffLines,
        notes: aligned.notes,
        ...(aligned.diagnostics.length ? { diagnostics: aligned.diagnostics } : {}),
        ...(glyphs ? { glyphs } : {}),
      } };
  } finally {
    try {
      score?.destroy();
    } finally {
      container.remove();
    }
  }
}
