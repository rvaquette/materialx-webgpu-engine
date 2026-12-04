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
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
    const width = canvas.width * scale, height = canvas.height * scale;
    const x = (event.clientX - rect.left - (rect.width - width) / 2) / width;
    const y = (event.clientY - rect.top - (rect.height - height) / 2) / height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) options.select(x, y);
  };
  canvas.addEventListener('pointerup', finish, { capture: true });
  canvas.addEventListener('pointercancel', finish, { capture: true });
  canvas.addEventListener('lostpointercapture', finish, { capture: true });
}
