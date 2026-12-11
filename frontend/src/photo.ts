import type { OfferImage, OfferImageType } from "hold-and-sold-off-chain";

export function imageSource(image: OfferImage): string {
  return "data:" + image.mime + ";base64," + btoa(String.fromCharCode(...image.bytes));
}

function encode(canvas: HTMLCanvasElement, mime: OfferImageType, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

export async function thumbnail(file: File): Promise<OfferImage> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 15 * 1024 * 1024) {
    throw new Error("Elegí un archivo JPEG, PNG o WebP de hasta 15 MB.");
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("No se pudo abrir la foto. Elegí otra imagen."); });
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  try {
    if (!context) throw new Error("El navegador no pudo preparar la miniatura.");
    for (const max of [400, 320, 240, 180, 128, 96, 64, 48]) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.74, 0.55, 0.38]) {
        const webp = await encode(canvas, "image/webp", quality);
        const blob = webp?.type === "image/webp" ? webp : await encode(canvas, "image/jpeg", quality);
        if (blob && (blob.type === "image/webp" || blob.type === "image/jpeg") && blob.size <= 2048) {
          return { mime: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) };
        }
      }
    }
    throw new Error("La miniatura supera 2 KiB. Recortá la foto o elegí otra con menos detalle.");
  } finally {
    bitmap.close();
  }
}
