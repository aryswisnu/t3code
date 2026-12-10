import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

const sharp = NodeModule.createRequire(new URL("../../scripts/package.json", import.meta.url))(
  "sharp",
);
const cropPath = NodeURL.fileURLToPath(new URL("thor-agent-source-crop.png", import.meta.url));
const artworkPath = NodeURL.fileURLToPath(new URL("thor-agent-artwork.png", import.meta.url));
const iconPath = new URL("thor-agent-macos-1024.png", import.meta.url);
const releaseDir = new URL("../../release/", import.meta.url);

const source = process.argv[2];
if (source) {
  await sharp(source)
    .extract({ left: 282, top: 19, width: 570, height: 570 })
    .png()
    .toFile(cropPath);
}

const canvasSize = 1024;
const bodySize = 824;
const inset = (canvasSize - bodySize) / 2;
const squircle = `M184 0H640C771 0 824 53 824 184V640C824 771 771 824 640 824
  H184C53 824 0 771 0 640V184C0 53 53 0 184 0Z`;

const svg = (width, height, content) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    ${content}
  </svg>`);

const artwork = await sharp(artworkPath)
  .resize(bodySize, bodySize)
  .composite([{ input: svg(bodySize, bodySize, `<path d="${squircle}"/>`), blend: "dest-in" }])
  .png()
  .toBuffer();

const shadow = await sharp(
  svg(
    canvasSize,
    canvasSize,
    `<path d="${squircle}" transform="translate(${inset} ${inset + 14})" fill-opacity="0.38"/>`,
  ),
)
  .blur(17)
  .png()
  .toBuffer();

const rim = svg(
  canvasSize,
  canvasSize,
  `<defs><linearGradient id="gold" x2="0" y2="1">
    <stop stop-color="#fce4ab"/>
    <stop offset="0.6" stop-color="#d9ac68"/>
    <stop offset="1" stop-color="#a57540"/>
  </linearGradient></defs>
  <path d="${squircle}" transform="translate(${inset} ${inset})" fill="none"
    stroke="url(#gold)" stroke-width="2.5" stroke-opacity="0.6"/>`,
);

const icon = await sharp(shadow)
  .composite([{ input: artwork, left: inset, top: inset }, { input: rim }])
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
  { background: "#f3f1ed", text: "#48433d" },
  { background: "#201e1d", text: "#d5ccc3" },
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
