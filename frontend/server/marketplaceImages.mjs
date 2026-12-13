import { fingerprint, photoReference, readCapability } from "./marketplaceMessage.mjs";

export const photoRefPattern = /^[a-f0-9]{64}\.(webp|jpg)$/;
export const digestPattern = /^[a-f0-9]{64}$/;
export const storageError = "Photo storage is unavailable. Keep your signed link and try again.";

export function objectPath(key) {
  if (!digestPattern.test(key)) throw new Error("Invalid object key.");
  return "hold-and-sold/v2/" + key;
}

export async function validatePhoto(sharp, bytes, mime, avatar) {
  const limit = avatar ? 384 : 1280;
  const image = sharp(bytes, { failOn: "warning", limitInputPixels: limit * limit });
  const info = await image.metadata();
  if ((mime === "image/webp" ? "webp" : "jpeg") !== info.format ||
    !info.width || !info.height || info.width > limit || info.height > limit ||
    (avatar && info.width !== info.height) || (info.pages ?? 1) !== 1 ||
    info.exif || info.xmp || info.iptc || info.comments?.length || info.orientation) {
    throw new Error("Unsupported image.");
  }
  await image.raw().toBuffer();
}

function photoKey(command) {
  return fingerprint(JSON.stringify(["photo", command.sellerAddress, command.data.photoRef]));
}

function previewKey(command) {
  return fingerprint("offer/" + command.data.accessHash);
}

export async function validateUpload(command, file, config, avatar) {
  const limit = (avatar ? 40 : 200) * 1024;
  if (!file || !["image/webp", "image/jpeg"].includes(file.mime) ||
    typeof file.data !== "string" || file.data.length > Math.ceil(limit / 3) * 4) return;
  const bytes = Buffer.from(file.data, "base64");
  if (!bytes.length || bytes.length > limit || bytes.toString("base64") !== file.data) return;
  if (await photoReference({ bytes, mime: file.mime }) !== command.data.photoRef) return;
  try {
    await config.images.validate(bytes, file.mime, avatar);
  } catch (error) {
    if (error?.code === "MODULE_NOT_FOUND") throw error;
    return;
  }
  return bytes;
}

export async function writePhotos(command, bytes, fragment, images, reuse = false) {
  if (!reuse) await images.put(await photoKey(command), bytes);
  // The portable thumbnail stays in the signed v1 envelope, outside the catalog database.
  if (command.action === "publish" || command.action === "sold" || command.action === "renew" || command.action === "save-link") {
    await images.put(await previewKey(command), Buffer.from(fragment));
  }
}

export async function readFragment(command, images) {
  const key = await previewKey(command);
  const fragment = await images.preview?.(key) ?? (await images.get(key, 6144)).toString("utf8");
  if (await fingerprint(await readCapability(fragment)) !== command.data.accessHash) throw new Error("Invalid stored offer.");
  return fragment;
}

export async function readPhoto(command, images) {
  const { photoRef } = command.data;
  const mime = photoRef.endsWith(".webp") ? "image/webp" : "image/jpeg";
  const bytes = await images.get(await photoKey(command), 200 * 1024);
  if (await photoReference({ bytes, mime }) !== photoRef) throw new Error("Invalid stored photo.");
  return new Response(bytes, { headers: {
    "Content-Type": mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin", "X-Photo-Ref": photoRef,
  } });
}

export function privateBlobImages(env, { sharp, put, get, getVercelOidcTokenSync }) {
  if (env.VERCEL_ENV !== "production") return;
  const storeId = env.BLOB_STORE_ID?.trim();
  let oidcToken;
  if (storeId) {
    try { oidcToken = getVercelOidcTokenSync?.()?.trim(); } catch { /* No runtime identity on this request. */ }
    oidcToken ||= env.VERCEL_OIDC_TOKEN?.trim();
  }
  const token = env.BLOB_READ_WRITE_TOKEN?.trim();
  const credentials = storeId && oidcToken ? { storeId, oidcToken } : token ? { token } : undefined;
  if (!credentials) return;
  return {
    validate: (bytes, mime, avatar) => validatePhoto(sharp, bytes, mime, avatar),
    async put(key, bytes) {
      // Keys are derived from the signed content. An identical retry can only write identical bytes.
      await put(objectPath(key), bytes, {
        access: "private", ...credentials, contentType: "application/octet-stream",
        addRandomSuffix: false, allowOverwrite: true, abortSignal: AbortSignal.timeout(12_000),
      });
    },
    async get(key, limit) {
      const result = await get(objectPath(key), {
        access: "private", ...credentials, useCache: true, abortSignal: AbortSignal.timeout(12_000),
      });
      if (result?.statusCode !== 200 || !result.stream || result.blob.size > limit) throw new Error(storageError);
      const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
      if (bytes.length > limit || !bytes.length) throw new Error(storageError);
      return bytes;
    },
  };
}
