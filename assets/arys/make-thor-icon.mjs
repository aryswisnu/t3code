import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

const sharp = NodeModule.createRequire(new URL("../../scripts/package.json", import.meta.url))(
  "sharp",
);
const iconPath = new URL("thor-agent-macos-1024.png", import.meta.url);
const releaseDir = new URL("../../release/", import.meta.url);

const artworkPath = NodeURL.fileURLToPath(new URL("thor-agent-artwork.png", import.meta.url));
const contrast = 1.2;

const svg = (width, height, content) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    ${content}
  </svg>`);

// Stretch RGB around mid-grey and keep the artwork's own alpha (shape, rim and shadow).
const { data, info } = await sharp(artworkPath)
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });
for (let index = 0; index < data.length; index += 4) {
  for (let channel = 0; channel < 3; channel += 1) {
    const value = (data[index + channel] - 128) * contrast + 128;
    data[index + channel] = Math.min(255, Math.max(0, Math.round(value)));
  }
}
const icon = await sharp(data, { raw: info })
  .png({ compressionLevel: 9, adaptiveFiltering: true })
  .toBuffer();

await NodeFSP.mkdir(releaseDir, { recursive: true });
await NodeFSP.writeFile(iconPath, icon);
await NodeFSP.writeFile(new URL("thor-agent-icon-preview.png", releaseDir), icon);

const sizes = [16, 32, 64, 128, 256];
const rowHeight = 304;
const columns = sizes.map((size) => Math.max(72, size) + 24);
const sheetWidth = columns.reduce((total, width) => total + width, 0);
const icons = await Promise.all(sizes.map((size) => sharp(icon).resize(size).png().toBuffer()));
const backgrounds = [
  { background: "#f3f3f3", text: "#484848" },
  { background: "#202020", text: "#d5d5d5" },
];
const tiles = [];
const labels = [];

for (const [row, colors] of backgrounds.entries()) {
  const top = row * rowHeight;
  labels.push(`<rect y="${top}" width="100%" height="${rowHeight}" fill="${colors.background}"/>`);
  let left = 0;
  for (const [column, size] of sizes.entries()) {
    const center = left + columns[column] / 2;
    tiles.push({ input: icons[column], left: center - size / 2, top: top + 16 + (256 - size) / 2 });
    labels.push(`<text x="${center}" y="${top + 283}" fill="${colors.text}"
      font-family="sans-serif" font-size="12" text-anchor="middle">${size} px</text>`);
    left += columns[column];
  }
}

await sharp(svg(sheetWidth, rowHeight * backgrounds.length, labels.join("")))
  .composite(tiles)
  .png()
  .toFile(NodeURL.fileURLToPath(new URL("thor-agent-icon-sizes.png", releaseDir)));
