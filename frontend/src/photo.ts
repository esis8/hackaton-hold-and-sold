import type { OfferImage, OfferImageType } from "hold-and-sold-off-chain";

export type PreparedPhoto = OfferImage & { width: number; height: number };
export type PhotoKind = "product" | "avatar";

export function imageSource(image: OfferImage): string {
  let data = "";
  for (let offset = 0; offset < image.bytes.length; offset += 8192) {
    data += String.fromCharCode(...image.bytes.subarray(offset, offset + 8192));
  }
  return "data:" + image.mime + ";base64," + btoa(data);
}

export function photoInfo(photo: PreparedPhoto) {
  return photo.width + " × " + photo.height + " px · " +
    (photo.bytes.byteLength / 1024).toLocaleString("en-US", { maximumFractionDigits: 1 }) + " KiB · " +
    (photo.mime === "image/webp" ? "WebP" : "JPEG");
}

function encode(canvas: HTMLCanvasElement, mime: OfferImageType, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

async function validate(file: File) {
  if (!file.size || file.size > 15 * 1024 * 1024) throw new Error("Choose a non-empty photo up to 15 MB.");
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  const valid = file.type === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ||
    file.type === "image/png" && header.startsWith("\x89PNG\r\n\x1a\n") ||
    file.type === "image/webp" && header.startsWith("RIFF") && header.slice(8,12) === "WEBP";
  if (!valid) throw new Error("Choose a JPEG, PNG or WebP image that matches its file type.");
}

async function render(bitmap: ImageBitmap, side: number, limit: number, signal: AbortSignal, square = false): Promise<PreparedPhoto> {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Your browser could not process this photo.");
  const crop = Math.min(bitmap.width, bitmap.height);
  const sourceWidth = square ? crop : bitmap.width;
  const sourceHeight = square ? crop : bitmap.height;
  const largest = Math.max(sourceWidth, sourceHeight);
  const smallest = Math.min(largest, limit === 2048 ? 40 : 160);
  let size = Math.min(side, largest);
  let format: OfferImageType = "image/webp";
  try {
    for (;;) {
      signal.throwIfAborted();
      const width = canvas.width = Math.max(1, Math.round(sourceWidth * size / largest));
      const height = canvas.height = Math.max(1, Math.round(sourceHeight * size / largest));
      context.imageSmoothingQuality = "high";
      context.fillStyle = "white";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, (bitmap.width - sourceWidth) / 2, (bitmap.height - sourceHeight) / 2,
        sourceWidth, sourceHeight, 0, 0, width, height);
      let ratio = 0.8;
      for (const quality of limit === 2048 ? [0.76, 0.55, 0.38] : [0.9, 0.82, 0.72, 0.65]) {
        signal.throwIfAborted();
        let blob = await encode(canvas, format, quality);
        if (format === "image/webp" && blob?.type !== format) {
          format = "image/jpeg";
          blob = await encode(canvas, format, quality);
        }
        if (!blob?.size || blob.type !== format) throw new Error("This browser could not encode the image.");
        if (blob.size <= limit) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          signal.throwIfAborted();
          return { mime: format, bytes, width, height };
        }
        ratio = Math.min(0.9, Math.sqrt(limit / blob.size) * 0.95);
      }
      if (size === smallest) throw new Error("This photo is too complex. Crop it or choose a different image.");
      size = Math.max(smallest, Math.floor(size * ratio));
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function preparePhoto(file: File, kind: "product", signal: AbortSignal): Promise<{ photo: PreparedPhoto; thumbnail: PreparedPhoto }>;
export function preparePhoto(file: File, kind: "avatar", signal: AbortSignal): Promise<{ photo: PreparedPhoto }>;
export async function preparePhoto(file: File, kind: PhotoKind, signal: AbortSignal) {
  signal.throwIfAborted();
  await validate(file);
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
    .catch(() => { throw new Error("Could not decode this photo. Try a different image."); });
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 50_000_000) {
      throw new Error("Choose a photo up to 50 megapixels.");
    }
    // Only rendered pixels enter either encoding. Source metadata stays on the device.
    if (kind === "avatar") return { photo: await render(bitmap, 384, 40 * 1024, signal, true) };
    const photo = await render(bitmap, 1280, 200 * 1024, signal);
    const thumbnail = await render(bitmap, 400, 2048, signal);
    return { photo, thumbnail };
  } finally {
    bitmap.close();
  }
}
