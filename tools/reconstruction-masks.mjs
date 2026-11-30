export function paintObjectMask({ image, width, height, target, exclusions, objectExclusions }) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.max(width, height);
  const context = canvas.getContext('2d');
  const offsetX = (canvas.width - width) / 2;
  const offsetY = (canvas.height - height) / 2;
  const [x, y, w, h] = target.rect;
  context.save();
  context.beginPath();
  context.rect(offsetX + x * width, offsetY + y * height, w * width, h * height);
  context.clip();
  context.drawImage(image, offsetX, offsetY, width, height);
  context.restore();
  context.globalCompositeOperation = 'destination-out';
  context.drawImage(exclusions, 0, 0);
  if (objectExclusions) context.drawImage(objectExclusions, 0, 0);
  return canvas;
}

export function cropObjectMask(canvas, target, width, height) {
  const [x, y, w, h] = target.rect;
  const left = Math.floor((canvas.width - width) / 2 + x * width);
  const top = Math.floor((canvas.height - height) / 2 + y * height);
  const right = Math.ceil((canvas.width - width) / 2 + (x + w) * width);
  const bottom = Math.ceil((canvas.height - height) / 2 + (y + h) * height);
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  const pixels = canvas.getContext('2d').getImageData(left, top, cropWidth, cropHeight).data;
  if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) {
    throw new Error(`Le masque de ${target.label} est vide.`);
  }
  const crop = document.createElement('canvas');
  crop.width = crop.height = 512;
  const scale = 512 * 0.85 / Math.max(cropWidth, cropHeight);
  crop.getContext('2d').drawImage(canvas, left, top, cropWidth, cropHeight,
    (512 - cropWidth * scale) / 2, (512 - cropHeight * scale) / 2, cropWidth * scale, cropHeight * scale);
  return crop;
}
