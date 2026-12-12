// Compression des photos sur l'appareil, avant envoi : une photo de fiche pèse quelques dizaines
// de Ko, sa vignette quelques Ko. Tout le catalogue tient ainsi hors-ligne sur le téléphone.

const PHOTO_SIDE = 720;
const PHOTO_TARGET = 45_000;
const THUMB_SIDE = 160;
const THUMB_TARGET = 6_000;
const QUALITIES = [0.72, 0.6, 0.5, 0.4];

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function encode(canvas: HTMLCanvasElement, targetBytes: number): Promise<Blob> {
  // WebP d'abord ; certains navigateurs ne savent pas l'encoder et renvoient autre chose : on passe alors au JPEG.
  for (const type of ['image/webp', 'image/jpeg']) {
    let best: Blob | null = null;
    for (const quality of QUALITIES) {
      const blob = await toBlob(canvas, type, quality);
      if (!blob || blob.type !== type) break;
      best = blob;
      if (blob.size <= targetBytes) break;
    }
    if (best) return best;
  }
  throw new Error('Encodage de l’image impossible');
}

function draw(source: ImageBitmap, width: number, height: number, crop?: { x: number; y: number; size: number }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas indisponible');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  if (crop) context.drawImage(source, crop.x, crop.y, crop.size, crop.size, 0, 0, width, height);
  else context.drawImage(source, 0, 0, width, height);
  return canvas;
}

export async function compressImage(file: Blob): Promise<{ photo: Blob; thumb: Blob }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    const photo = await encode(draw(bitmap, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale)), PHOTO_TARGET);

    // Vignette carrée, recadrée au centre.
    const size = Math.min(bitmap.width, bitmap.height);
    const crop = { x: (bitmap.width - size) / 2, y: (bitmap.height - size) / 2, size };
    const thumb = await encode(draw(bitmap, THUMB_SIDE, THUMB_SIDE, crop), THUMB_TARGET);
    return { photo, thumb };
  } finally {
    bitmap.close();
  }
}
