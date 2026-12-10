import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

const sharp = NodeModule.createRequire(new URL("../../scripts/package.json", import.meta.url))(
  "sharp",
);
const iconPath = new URL("thor-agent-macos-1024.png", import.meta.url);
const releaseDir = new URL("../../release/", import.meta.url);

const canvasSize = 1024;
const bodySize = 824;
const inset = (canvasSize - bodySize) / 2;
const scale = bodySize / 100;
const squircle = `M22.3 0H77.7C93.57 0 100 6.43 100 22.3V77.7C100 93.57 93.57 100 77.7 100
  H22.3C6.43 100 0 93.57 0 77.7V22.3C0 6.43 6.43 0 22.3 0Z`;
const hammer = "M23 22H77L83 28V40L77 46H59V73L50 82L41 73V46H23L17 40V28Z";
const head = "M24 25H76L80 29V39L76 43H24L20 39V29Z";
const handle = "M44 43H56V72L50 78L44 72Z";
const bolt = "M73 52H84L76 63H84L66 83L70 69H63Z";

const svg = (width, height, content) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    ${content}
  </svg>`);

const shadow = await sharp(
  svg(
    canvasSize,
    canvasSize,
    `<path d="${squircle}" transform="translate(${inset} ${inset + 13}) scale(${scale})" fill-opacity=".38"/>`,
  ),
)
  .blur(17)
  .png()
  .toBuffer();

const artwork = svg(
  canvasSize,
  canvasSize,
  `<defs>
    <linearGradient id="tile" x2="0" y2="1">
      <stop stop-color="#f6f6f6"/><stop offset=".25" stop-color="#e6e6e6"/>
      <stop offset=".74" stop-color="#d9d9d9"/><stop offset="1" stop-color="#c9c9c9"/>
    </linearGradient>
    <linearGradient id="rim" x2="0" y2="1">
      <stop stop-color="#bababa"/><stop offset=".4" stop-color="#999"/>
      <stop offset="1" stop-color="#848484"/>
    </linearGradient>
    <linearGradient id="inner-rim" x2="0" y2="1">
      <stop stop-color="#fff"/><stop offset=".45" stop-color="#e7e7e7"/>
      <stop offset="1" stop-color="#bcbcbc"/>
    </linearGradient>
    <linearGradient id="hammer" x2="0" y2="1">
      <stop stop-color="#5f5f5f"/><stop offset=".37" stop-color="#343434"/>
      <stop offset=".65" stop-color="#191919"/><stop offset="1" stop-color="#424242"/>
    </linearGradient>
    <linearGradient id="head" x2="0" y2="1">
      <stop stop-color="#4f4f4f"/><stop offset=".48" stop-color="#373737"/>
      <stop offset=".57" stop-color="#2d2d2d"/><stop offset="1" stop-color="#191919"/>
    </linearGradient>
    <linearGradient id="handle" x2="1" y2="0">
      <stop stop-color="#1e1e1e"/><stop offset=".32" stop-color="#424242"/>
      <stop offset=".58" stop-color="#353535"/><stop offset="1" stop-color="#191919"/>
    </linearGradient>
    <radialGradient id="sheen" cx=".43" cy="0" r=".9">
      <stop stop-color="#fff" stop-opacity=".1"/>
      <stop offset=".8" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
    <filter id="depth" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="1.05"/>
    </filter>
  </defs>
  <g transform="translate(${inset} ${inset}) scale(${scale})">
    <path d="${squircle}" fill="url(#tile)" stroke="url(#rim)" stroke-width=".55"/>
    <path d="${squircle}" fill="url(#sheen)"/>
    <path d="${squircle}" transform="translate(.75 .75) scale(.985)" fill="none"
      stroke="url(#inner-rim)" stroke-width=".32"/>
    <g fill="#000" opacity=".28" filter="url(#depth)" transform="translate(0 1.6)">
      <path d="${hammer}"/><path d="${bolt}"/>
    </g>
    <path d="${hammer}" fill="url(#hammer)"/>
    <path d="${handle}" fill="url(#handle)"/>
    <path d="${head}" fill="url(#head)"/>
    <path d="M20 29L24 25H76L80 29" fill="none" stroke="#787878"
      stroke-opacity=".64" stroke-width=".45"/>
    <path d="${bolt}" fill="#262626"/>
  </g>`,
);

const icon = await sharp(shadow)
  .composite([{ input: artwork }])
  .png()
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
