import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import {
  detectPreferredBrowserChannel,
  resolveRepoRoot,
} from "../src/main/subprocess-env.js";

const ICON_CANVAS_SIZE = 1024;
const ICO_SIZES = [16, 32, 48, 64, 128, 256] as const;

const MAC_ICONSET_ENTRIES: ReadonlyArray<{ filename: string; pixels: number }> = [
  { filename: "icon_16x16.png", pixels: 16 },
  { filename: "icon_16x16@2x.png", pixels: 32 },
  { filename: "icon_32x32.png", pixels: 32 },
  { filename: "icon_32x32@2x.png", pixels: 64 },
  { filename: "icon_128x128.png", pixels: 128 },
  { filename: "icon_128x128@2x.png", pixels: 256 },
  { filename: "icon_256x256.png", pixels: 256 },
  { filename: "icon_256x256@2x.png", pixels: 512 },
  { filename: "icon_512x512.png", pixels: 512 },
  { filename: "icon_512x512@2x.png", pixels: 1024 },
];

/**
 * Apple macOS HIG desktop icon geometry:
 * - 1024x1024 transparent canvas;
 * - Centered 824x824 squircle tile at (100, 100), rx=185 with dark graphite gradient
 *   (#222327 -> #141416) and subtle top rim highlight;
 * - Centered #4A7DFF electric-blue QA verification shield + crisp #FFFFFF checkmark.
 */
export function buildAppIconSvgMarkup(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" fill="none">
  <defs>
    <linearGradient id="tileBg" x1="512" y1="100" x2="512" y2="924" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#222327" />
      <stop offset="100%" stop-color="#141416" />
    </linearGradient>
    <linearGradient id="tileRim" x1="512" y1="100" x2="512" y2="924" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.22" />
      <stop offset="28%" stop-color="#FFFFFF" stop-opacity="0.07" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.03" />
    </linearGradient>
    <radialGradient id="ambientGlow" cx="50%" cy="38%" r="48%">
      <stop offset="0%" stop-color="#4A7DFF" stop-opacity="0.26" />
      <stop offset="100%" stop-color="#4A7DFF" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="shieldFill" x1="512" y1="248" x2="512" y2="790" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#5B8BFF" />
      <stop offset="55%" stop-color="#4A7DFF" />
      <stop offset="100%" stop-color="#3566E8" />
    </linearGradient>
    <linearGradient id="shieldStroke" x1="512" y1="248" x2="512" y2="790" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#A8C3FF" stop-opacity="0.85" />
      <stop offset="100%" stop-color="#4A7DFF" stop-opacity="0.35" />
    </linearGradient>
    <filter id="tileShadow" x="52" y="64" width="920" height="920" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#000000" flood-opacity="0.44" />
    </filter>
    <filter id="shieldShadow" x="230" y="216" width="564" height="632" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="16" stdDeviation="18" flood-color="#09132E" flood-opacity="0.55" />
    </filter>
  </defs>

  <!-- Outer HIG squircle base shell (824x824 centered in 1024x1024) -->
  <g filter="url(#tileShadow)">
    <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tileBg)" />
  </g>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#ambientGlow)" />
  <rect x="103" y="103" width="818" height="818" rx="182" stroke="url(#tileRim)" stroke-width="6" />

  <!-- Centered Electric Blue (#4A7DFF) QA Verification Shield -->
  <g filter="url(#shieldShadow)">
    <path
      d="M512 248L736 339V494C736 643 640.5 764.5 512 806C383.5 764.5 288 643 288 494V339L512 248Z"
      fill="url(#shieldFill)"
      stroke="url(#shieldStroke)"
      stroke-width="10"
      stroke-linejoin="round"
    />
    <!-- Subtle inner shield bevel -->
    <path
      d="M512 280L706 359V493C706 624 623 732 512 770C401 732 318 624 318 493V359L512 280Z"
      fill="#101B3B"
      fill-opacity="0.16"
    />
  </g>

  <!-- Pure White (#FFFFFF) Checkmark -->
  <path
    d="M412 524L482 594L622 442"
    stroke="#FFFFFF"
    stroke-width="54"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;
}

/**
 * Encodes multiple RGBA PNG frames into a standard Windows `.ico` container.
 * Width/height byte `0` denotes `256` per the Windows ICONDIRENTRY specification.
 */
export function encodePngFramesToIco(
  frames: ReadonlyArray<{ size: number; png: Buffer }>
): Buffer {
  const count = frames.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const directoryTotalBytes = headerSize + count * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // Reserved = 0
  header.writeUInt16LE(1, 2); // Type = 1 (ICO)
  header.writeUInt16LE(count, 4); // Image count

  const dirEntries: Buffer[] = [];
  const imagePayloads: Buffer[] = [];
  let currentOffset = directoryTotalBytes;

  for (const frame of frames) {
    const entry = Buffer.alloc(dirEntrySize);
    const dimByte = frame.size >= 256 ? 0 : frame.size;
    entry.writeUInt8(dimByte, 0); // bWidth (0 means 256)
    entry.writeUInt8(dimByte, 1); // bHeight (0 means 256)
    entry.writeUInt8(0, 2); // bColorCount (0 = truecolor)
    entry.writeUInt8(0, 3); // bReserved
    entry.writeUInt16LE(1, 4); // wPlanes
    entry.writeUInt16LE(32, 6); // wBitCount (32-bit RGBA)
    entry.writeUInt32LE(frame.png.length, 8); // dwBytesInRes
    entry.writeUInt32LE(currentOffset, 12); // dwImageOffset

    dirEntries.push(entry);
    imagePayloads.push(frame.png);
    currentOffset += frame.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...imagePayloads]);
}

async function launchHeadlessBrowser(): Promise<Browser> {
  const preferredChannel = detectPreferredBrowserChannel("auto");
  if (preferredChannel) {
    try {
      return await chromium.launch({
        channel: preferredChannel,
        headless: true,
      });
    } catch {
      // Fall back to bundled Playwright Chromium if preferred channel fails
    }
  }
  return await chromium.launch({ headless: true });
}

function generateMacIcnsFromMasterPng(masterPngPath: string, outIcnsPath: string): void {
  const sipsBin = "/usr/bin/sips";
  const iconutilBin = "/usr/bin/iconutil";
  if (!fs.existsSync(sipsBin) || !fs.existsSync(iconutilBin)) {
    throw new Error("macOS icon generation requires /usr/bin/sips and /usr/bin/iconutil.");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-qa-iconset-"));
  const iconsetDir = path.join(tmpDir, "icon.iconset");
  fs.mkdirSync(iconsetDir, { recursive: true });

  try {
    for (const item of MAC_ICONSET_ENTRIES) {
      const destPng = path.join(iconsetDir, item.filename);
      if (item.pixels === ICON_CANVAS_SIZE) {
        fs.copyFileSync(masterPngPath, destPng);
        continue;
      }
      const sipsRes = spawnSync(
        sipsBin,
        ["-z", String(item.pixels), String(item.pixels), masterPngPath, "--out", destPng],
        { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }
      );
      if (sipsRes.status !== 0) {
        throw new Error(
          `sips failed for ${item.filename} (${item.pixels}px): ${sipsRes.stderr || sipsRes.stdout}`
        );
      }
    }

    const iconutilRes = spawnSync(
      iconutilBin,
      ["-c", "icns", iconsetDir, "-o", outIcnsPath],
      { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }
    );
    if (iconutilRes.status !== 0) {
      throw new Error(
        `iconutil failed creating ${outIcnsPath}: ${iconutilRes.stderr || iconutilRes.stdout}`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const repoRoot = resolveRepoRoot();
  const buildDir = path.join(repoRoot, "build");
  fs.mkdirSync(buildDir, { recursive: true });

  const outPngPath = path.join(buildDir, "icon.png");
  const outIcoPath = path.join(buildDir, "icon.ico");
  const outIcnsPath = path.join(buildDir, "icon.icns");

  const svgMarkup = buildAppIconSvgMarkup();
  const htmlDoc = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: transparent;
    overflow: hidden;
  }
  svg {
    display: block;
    width: 100vw;
    height: 100vh;
  }
</style>
</head>
<body>${svgMarkup}</body>
</html>`;

  const browser = await launchHeadlessBrowser();
  try {
    const context = await browser.newContext({
      viewport: { width: ICON_CANVAS_SIZE, height: ICON_CANVAS_SIZE },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.setContent(htmlDoc, { waitUntil: "load" });

    // 1. Master 1024x1024 RGBA PNG
    const masterPng = await page.screenshot({
      type: "png",
      omitBackground: true,
    });
    fs.writeFileSync(outPngPath, masterPng);

    // 2. Multi-resolution Windows ICO (16, 32, 48, 64, 128, 256)
    const icoFrames: Array<{ size: number; png: Buffer }> = [];
    for (const size of ICO_SIZES) {
      await page.setViewportSize({ width: size, height: size });
      const pngBuf = await page.screenshot({
        type: "png",
        omitBackground: true,
      });
      icoFrames.push({ size, png: pngBuf });
    }
    const icoBuffer = encodePngFramesToIco(icoFrames);
    fs.writeFileSync(outIcoPath, icoBuffer);

    await context.close();
  } finally {
    await browser.close();
  }

  // 3. Apple 10-slot Retina ICNS on macOS
  if (process.platform === "darwin") {
    generateMacIcnsFromMasterPng(outPngPath, outIcnsPath);
  }

  console.log(
    `✅ Generated desktop icon suite in ${buildDir}:\n` +
      `   - icon.png  (${fs.statSync(outPngPath).size} bytes, 1024x1024)\n` +
      `   - icon.ico  (${fs.statSync(outIcoPath).size} bytes, ${ICO_SIZES.join("/")}px)\n` +
      (fs.existsSync(outIcnsPath)
        ? `   - icon.icns (${fs.statSync(outIcnsPath).size} bytes, 10-slot Retina)`
        : "   - icon.icns (skipped on non-macOS)")
  );
}

void main().catch((err) => {
  console.error("❌ Failed to generate app icons:", err);
  process.exit(1);
});
