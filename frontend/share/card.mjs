// Keep the complete photo visible in square previews, including portrait and landscape shots.
export async function previewPhoto(sharp, photo) {
  const image = sharp(photo, { limitInputPixels: 1280 * 1280 })
    .resize(960, 960, { fit: "contain", background: "#eef6ff" })
    .flatten({ background: "#eef6ff" });
  const jpeg = await image.clone().jpeg({ quality: 85 }).toBuffer();
  return jpeg.length < 580_000 ? jpeg : image.jpeg({ quality: 58 }).toBuffer();
}
