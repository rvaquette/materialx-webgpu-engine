/** Selection consumes primary-pointer gestures without changing the orbit camera. */
export function bindViewSelection(canvas: HTMLCanvasElement, options: {
  enabled(): boolean;
  select(x: number, y: number): void;
}): void {
  let gesture: { id: number; x: number; y: number; moved: boolean } | undefined;
  const pointers = new Set<number>();
  const consume = (event: PointerEvent): void => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  canvas.addEventListener('pointerdown', event => {
    if (!options.enabled() || (event.pointerType !== 'touch' && event.button !== 0)) return;
    consume(event);
    pointers.add(event.pointerId);
    if (pointers.size === 1) gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    else gesture = undefined;
    canvas.setPointerCapture(event.pointerId);
  }, { capture: true });
  canvas.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    consume(event);
    if (gesture && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 5) gesture.moved = true;
  }, { capture: true });
  const finish = (event: PointerEvent): void => {
    if (!pointers.delete(event.pointerId)) return;
    consume(event);
    const click = gesture;
    gesture = undefined;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (event.type !== 'pointerup' || !options.enabled() || !click || click.moved || click.id !== event.pointerId) return;
    const at = imageCoordinates(canvas, event);
    if (at) options.select(at.x, at.y);
  };
  canvas.addEventListener('pointerup', finish, { capture: true });
  canvas.addEventListener('pointercancel', finish, { capture: true });
  canvas.addEventListener('lostpointercapture', finish, { capture: true });
}

/** Image-relative coordinates (0 to 1 from the top-left corner) of a pointer event, excluding letterboxing. */
export function imageCoordinates(canvas: HTMLCanvasElement, event: PointerEvent): { x: number; y: number } | undefined {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  const width = canvas.width * scale, height = canvas.height * scale;
  const x = (event.clientX - rect.left - (rect.width - width) / 2) / width;
  const y = (event.clientY - rect.top - (rect.height - height) / 2) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : undefined;
}

/**
 * Clicks over the image (a single pointer pressed and released within 5 px), observed without
 * taking the gesture from the orbit camera: dragging still orbits, a click is reported once released.
 */
export function bindViewClicks(canvas: HTMLCanvasElement, options: {
  enabled(): boolean;
  click(x: number, y: number, event: PointerEvent): void;
}): void {
  const presses = new Map<number, { x: number; y: number; moved: boolean }>();
  canvas.addEventListener('pointerdown', event => {
    if (!options.enabled()) return;
    for (const press of presses.values()) press.moved = true;
    presses.set(event.pointerId, { x: event.clientX, y: event.clientY, moved: presses.size > 0 });
  }, { capture: true });
  canvas.addEventListener('pointermove', event => {
    const press = presses.get(event.pointerId);
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) press.moved = true;
  }, { capture: true });
  canvas.addEventListener('pointerup', event => {
    const press = presses.get(event.pointerId);
    presses.delete(event.pointerId);
    if (!press || press.moved || !options.enabled()) return;
    const at = imageCoordinates(canvas, event);
    if (at) options.click(at.x, at.y, event);
  }, { capture: true });
  canvas.addEventListener('pointercancel', event => { presses.delete(event.pointerId); }, { capture: true });
}
