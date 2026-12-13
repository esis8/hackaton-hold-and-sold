import { resolve } from "node:path";

const width = 960;
const ink = "#0b2440";
const muted = "#526b80";
const fontfile = resolve("frontend/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2");

function ada(amount) {
  const whole = (amount / 1_000_000n).toLocaleString("en-US");
  const fraction = String(amount % 1_000_000n).padStart(6, "0").replace(/0+$/, "");
  return whole + (fraction ? "." + fraction : "") + " tADA";
}

export function cardRows(terms, status) {
  if (status !== "available") {
    const state = { sold: "Sold", reserved: "Reserved", expired: "Expired" }[status];
    return [["Status", state ?? "Check availability"]];
  }
  return [
    ["Price", ada(terms.principalLovelace)],
    ["Seller fee", ada(terms.feeLovelace)],
    ["Seller receives", ada(terms.principalLovelace - terms.feeLovelace)],
    ["Reservation period", terms.reserveDurationMs / 60_000 + " min"],
  ];
}

async function label(sharp, value, size, color, bold, maxWidth, x, y, right = false) {
  const text = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const input = await sharp({ text: {
    text: '<span foreground="' + color + '">' + text + '</span>',
    fontfile, font: "Inter Variable, Inter, Segoe UI, Arial, DejaVu Sans, sans-serif " + (bold ? "Bold " : "") + size, rgba: true,
  } }).resize({ width: maxWidth, height: size + 8, fit: "inside", withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true });
  return { input: input.data, top: y - Math.round(input.info.height / 2), left: right ? x - input.info.width : x };
}

export async function drawCard(sharp, photo, terms, status) {
  const rows = cardRows(terms, status);
  const top = 960 - 48 - 32 - rows.length * 82;
  const height = top - 126;
  const background = Buffer.from(`<svg width="960" height="960" xmlns="http://www.w3.org/2000/svg">
    <rect width="960" height="960" fill="white"/>
    <rect x="44" y="${top}" width="872" height="${rows.length * 82 + 32}" rx="30" fill="#f6f9fb"/>
    ${rows.slice(1).map((_,i) => '<rect x="84" y="' + (top + 16 + (i + 1) * 82) +
      '" width="792" height="2" fill="#d5e0e9"/>').join("")}
  </svg>`);
  const picture = await sharp(photo, { limitInputPixels: 1280 * 1280 })
    .resize(width, height, { fit: "contain", background: "#eef6ff" }).png().toBuffer();
  const title = Array.from(terms.title);
  const layers = [
    { input: picture, top: 0, left: 0 },
    await label(sharp, title.length > 34 ? title.slice(0, 33).join("") + "…" : terms.title,
      50, ink, true, 872, 44, height + 64),
  ];
  for (const [i, [name, value]] of rows.entries()) {
    const y = top + 57 + i * 82;
    layers.push(await label(sharp, name, 34, i === 2 ? ink : muted, i === 2, 388, 84, y));
    layers.push(await label(sharp, value, 35, i === 2 ? "#006bd1" : ink, true, 390, 876, y, true));
  }
  const jpeg = await sharp(background).composite(layers).jpeg({ quality: 82 }).toBuffer();
  return jpeg.length < 580_000 ? jpeg : sharp(jpeg).jpeg({ quality: 58 }).toBuffer();
}
