/**
 * Image to ASCII, done the way asciiart.eu/image-to-ascii does it, so the output matches
 * that site character for character (checked at 140 and 400 characters in Chrome): shrink
 * the image to `width` columns and 0.55 × its proportional height in rows, through the
 * browser's own image filters; then one character per pixel by brightness, blank where
 * the pixel is (nearly) transparent.
 */

export interface ConvertOptions {
  width: number;
  brightness?: number; // %
  contrast?: number; // %
  invert?: number; // %
}

/** The site's "Normal" ramp plus one space: darkest pixel first. */
export const NORMAL_RAMP = "@%#*+=-:. ";

/** The settings chosen for the white dragon: inverted, contrast 150%, no sharpening. */
export const DRAGON_SETTINGS: Omit<ConvertOptions, "width"> = { brightness: 100, contrast: 150, invert: 100 };

export function convert(img: CanvasImageSource & { width: number; height: number }, o: ConvertOptions): string[] {
  const w = o.width;
  const rows = Math.floor(0.55 * Math.floor(w / (img.width / img.height)));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = rows;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.filter =
    `brightness(${o.brightness ?? 100}%) contrast(${o.contrast ?? 100}%) saturate(100%) ` +
    `sepia(0%) hue-rotate(0deg) grayscale(0%) invert(${o.invert ?? 0}%)`;
  g.drawImage(img, 0, 0, w, rows);
  const px = g.getImageData(0, 0, w, rows).data;
  const last = NORMAL_RAMP.length - 1;
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (px[p + 3] < 16) {
        line += " ";
        continue;
      }
      const lum = 0.3 * px[p] + 0.59 * px[p + 1] + 0.11 * px[p + 2];
      line += NORMAL_RAMP[Math.floor((lum * last) / 255)];
    }
    lines.push(line);
  }
  return lines;
}
