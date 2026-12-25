// The Trace Manifest — /favicon.ico endpoint.
// Serves a real, valid 16/32/48px multi-size ICO rendered from the brand
// mark (navy ground, amber chevron, cyan source-ring) so /favicon.ico can
// never 404. Rendered with plain typed arrays — no Node Buffer required.

export const prerender = false;

// Byte order is B,G,R for 32-bit BMP pixels.
const NAVY: readonly [number, number, number] = [0x16, 0x0d, 0x09]; // #090d16
const AMBER: readonly [number, number, number] = [0x0b, 0x9e, 0xf5]; // #f59e0b
const CYAN: readonly [number, number, number] = [0xf8, 0xbd, 0x38]; // #38bdf8

// Mark geometry in a 32×32 design space (matches the enlarged mark in og-card.svg).
const CHEVRON: ReadonlyArray<readonly [number, number]> = [
  [10, 20], [18, 12], [18, 16.5], [24, 16.5], [24, 23.5], [18, 23.5], [18, 28],
];

function insidePolygon(x: number, y: number, points: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pixelColor(u: number, v: number): readonly [number, number, number] {
  if (insidePolygon(u, v, CHEVRON)) return AMBER;
  const distance = Math.hypot(u - 29, v - 20);
  if (Math.abs(distance - 4.2) <= 0.8) return CYAN;
  return NAVY;
}

/** One ICONDIR image: BITMAPINFOHEADER + bottom-up BGRA pixels + zero AND mask. */
function buildIconImage(size: number): Uint8Array {
  const info = new DataView(new ArrayBuffer(40));
  info.setUint32(0, 40, true);          // header size
  info.setInt32(4, size, true);         // width
  info.setInt32(8, size * 2, true);     // height: XOR image + AND mask
  info.setUint16(12, 1, true);          // planes
  info.setUint16(14, 32, true);         // bit count

  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) * 32) / size;
      const v = ((y + 0.5) * 32) / size;
      const [b, g, r] = pixelColor(u, v);
      const offset = ((size - 1 - y) * size + x) * 4; // BMP rows are bottom-up
      pixels[offset] = b;
      pixels[offset + 1] = g;
      pixels[offset + 2] = r;
      pixels[offset + 3] = 255;
    }
  }
  const maskBytes = Math.ceil(size / 32) * 4 * size;
  const image = new Uint8Array(40 + pixels.length + maskBytes);
  image.set(new Uint8Array(info.buffer), 0);
  image.set(pixels, 40);
  // AND mask stays all zeros: fully opaque 32-bit icon.
  return image;
}

export async function GET(): Promise<Response> {
  const sizes = [16, 32, 48];
  const images = sizes.map(buildIconImage);
  const headerSize = 6 + 16 * sizes.length;
  const bodySize = images.reduce((sum, image) => sum + image.length, 0);
  const out = new Uint8Array(headerSize + bodySize);
  const view = new DataView(out.buffer);

  view.setUint16(0, 0, true);                 // reserved
  view.setUint16(2, 1, true);                 // resource type: icon
  view.setUint16(4, sizes.length, true);      // entry count

  let offset = headerSize;
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16;
    out[entry] = size >= 256 ? 0 : size;      // width (0 means 256+)
    out[entry + 1] = size >= 256 ? 0 : size;  // height
    out[entry + 2] = 0;                       // palette colour count
    out[entry + 3] = 0;                       // reserved
    view.setUint16(entry + 4, 1, true);       // colour planes
    view.setUint16(entry + 6, 32, true);      // bits per pixel
    view.setUint32(entry + 8, images[index].length, true);
    view.setUint32(entry + 12, offset, true);
    out.set(images[index], offset);
    offset += images[index].length;
  });

  return new Response(out, {
    status: 200,
    headers: {
      "Content-Type": "image/vnd.microsoft.icon",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
