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
}

export interface ScoreRenderOptions {
  excerptSeconds?: number;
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
  for (const element of elementChildren(measure)) {
    if (element.localName === 'attributes') {
      const value = Number(firstChild(element, 'divisions')?.textContent);
      if (Number.isFinite(value) && value > 0) divisions.value = value;
      continue;
    }
    if (element.localName === 'direction') {
      const offset = Number(firstChild(element, 'offset')?.textContent ?? 0);
      if (!Number.isFinite(offset)) throw new Error('MusicXML excerpt : décalage de direction invalide.');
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
  return { quarters: furthest / divisions.value, tempoEvents };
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

function validateAnimationXml(xml: string, excerpt: boolean): void {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror') || document.documentElement.localName !== 'score-partwise') {
    throw new Error('MusicXML : document score-partwise invalide.');
  }
  const unsupported = document.querySelector(
    'repeat, ending, grace, unpitched, transpose, measure-repeat, multiple-rest, ' +
    'fermata, arpeggiate, ornaments, segno, coda, sound[dacapo], sound[dalsegno], sound[segno], sound[coda], sound[tocoda], sound[fine]' +
    (excerpt ? '' : ', tie, tied, time-modification, tuplet, note[print-object="no"]'),
  );
  if (unsupported) throw new Error(`MusicXML animation : <${unsupported.localName}> n'est pas encore pris en charge.`);
  const tempoMarks = [...document.querySelectorAll('sound[tempo], metronome')];
  const directions = new Set(tempoMarks.map(mark => mark.closest('direction') ?? mark));
  if (!excerpt && directions.size > 1) throw new Error('MusicXML animation : les changements de tempo ne sont pas encore pris en charge.');
  for (const mark of tempoMarks) {
    const measure = mark.closest('measure');
    const part = mark.closest('part');
    const direction = mark.closest('direction');
    if (!measure || !part || (!excerpt && (part.querySelector('measure') !== measure || direction?.querySelector('offset')))) {
      throw new Error('MusicXML animation : le tempo doit être indiqué au début de la partition.');
    }
    const precedingNotes = [...measure.querySelectorAll('note')].some(note =>
      Boolean(note.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (!excerpt && precedingNotes) throw new Error('MusicXML animation : le tempo doit précéder les notes.');
    if (mark.localName === 'sound') {
      const tempo = Number(mark.getAttribute('tempo'));
      if (!Number.isFinite(tempo) || tempo <= 0) throw new Error('MusicXML animation : tempo invalide.');
    }
  }
}

/** Render MusicXML to a browser-local PNG usable as a MaterialX image. */
export async function renderScoreImage(
  xml: string,
  withAnimation = false,
  options: ScoreRenderOptions = {},
): Promise<ScoreImage> {
  if (options.excerptSeconds !== undefined) {
    if (!withAnimation) throw new Error('MusicXML excerpt : animation: true est requis.');
    xml = excerptMusicXml(xml, options.excerptSeconds);
  }
  if (withAnimation) validateAnimationXml(xml, options.excerptSeconds !== undefined);
  const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
  const container = document.createElement('div');
  Object.assign(container.style, {
    position: 'fixed', left: '-10000px', top: '0', width: '1024px',
    pointerEvents: 'none',
  });
  document.body.append(container);
  let score: InstanceType<typeof OpenSheetMusicDisplay> | undefined;
  try {
    score = new OpenSheetMusicDisplay(container, {
      backend: 'canvas', autoResize: false, keepWarm: false, disableCursor: true,
      pageBackgroundColor: withAnimation ? '#070b13' : '#ffffff',
      defaultColorMusic: withAnimation ? '#cbd8e8' : '#000000',
      renderSingleHorizontalStaffline: withAnimation,
    });
    await score.load(xml);
    const errors = [...score.Sheet.SheetErrors.Errors, ...Object.values(score.Sheet.SheetErrors.measureErrors).flat()];
    if (errors.length) throw new Error(`MusicXML : ${errors.join('; ')}`);
    score.render();
    const canvases = container.querySelectorAll('canvas');
    if (canvases.length !== 1) throw new Error('MusicXML : une seule page est prise en charge.');
    const canvas = canvases[0]!;
    if (!canvas.width || !canvas.height) throw new Error('MusicXML : la partition rendue est vide.');
    if (!withAnimation) return { image: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
    if (canvas.width > 8192 || canvas.height > 8192) {
      throw new Error('MusicXML animation : la partition dépasse 8192 pixels ; découper la partition.');
    }
    const tempo = !score.Sheet.HasBPMInfo ? 120 : score.Sheet.DefaultStartTempoInBpm;
    if (!Number.isFinite(tempo) || tempo <= 0) throw new Error('MusicXML animation : tempo initial invalide.');
    const musicDocument = new DOMParser().parseFromString(xml, 'application/xml');
    const parts = [...musicDocument.getElementsByTagName('*')].filter(element => element.localName === 'part');
    const tempoMap = tempoMapForExcerpt(parts, tempo);
    const initialTempo = tempoMap[0]!.bpm;
    const hasInitialTempo = tempoMap[0]!.explicit === true;
    const staffLines = findStaffLines(canvas);
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) throw new Error('MusicXML animation : dimensions de partition invalides.');
    const notes: ScoreAnimation['notes'] = [];
    for (const measures of score.GraphicSheet.MeasureList) {
      for (const measure of measures) {
        if (!measure) continue;
        for (const entry of measure.staffEntries) {
          for (const voice of entry.graphicalVoiceEntries) {
            for (const note of voice.notes) {
              const source = note.sourceNote;
              if (source.isRest()) continue;
              const ties = source.NoteTies as readonly { StartNote: typeof source; Duration: { RealValue: number } }[];
              if (ties.some(tie => tie.StartNote !== source)) continue;
              const tie = ties.find(candidate => candidate.StartNote === source);
              const point = note.PositionAndShape.AbsolutePosition;
              const frequency = source.Pitch.Frequency;
              const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
              const x = point.x * 10 / bounds.width;
              const y = point.y * 10 / bounds.height;
              const startQuarter = source.getAbsoluteTimestamp().RealValue * 4;
              const durationQuarters = (tie?.Duration.RealValue ?? source.Length.RealValue) * 4;
              const time = secondsAtQuarter(startQuarter, tempoMap);
              const noteDuration = secondsAtQuarter(startQuarter + durationQuarters, tempoMap) - time;
              if (options.excerptSeconds !== undefined && time >= options.excerptSeconds) continue;
              const duration = Math.min(noteDuration, (options.excerptSeconds ?? Infinity) - time);
              if (![x, y, time, duration, midi].every(Number.isFinite)
                  || x < 0 || x > 1 || y < 0 || y > 1 || duration <= 0 || midi < 0 || midi > 127) {
                throw new Error('MusicXML animation : note ou position invalide.');
              }
              notes.push({ x, y, time, duration, midi, part: source.ParentVoiceEntry.ParentVoice.Parent.IdString,
                voice: source.ParentVoiceEntry.ParentVoice.VoiceId });
            }
          }
        }
      }
    }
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
      } };
  } finally {
    try {
      score?.destroy();
    } finally {
      container.remove();
    }
  }
}
