import type { ImageType } from "./image-rules";

// Pixel size is recorded when an upload is confirmed, so the home hero can frame the photo in its own shape
// without waiting for the browser to load it. These functions read container headers only; no pixels are decoded.
// EXIF orientation is applied because browsers and Next's optimizer rotate the photo before showing it.

export type ImageDimensions = { width: number; height: number };

/** PostgreSQL INTEGER cannot hold more; a corrupt header beyond this is treated as unreadable. */
const MAX_DIMENSION = 0x7fffffff;

/** The pixel size stored in a JPEG, PNG or WebP header, or null when the header is missing or unreadable. */
export function imageDimensions(bytes: Uint8Array, type: ImageType): ImageDimensions | null {
  switch (type) {
    case "image/jpeg":
      return jpegDimensions(bytes);
    case "image/png":
      return pngDimensions(bytes);
    case "image/webp":
      return webpDimensions(bytes);
  }
}

function valid(width: number, height: number): ImageDimensions | null {
  return width > 0 && height > 0 && width <= MAX_DIMENSION && height <= MAX_DIMENSION ? { width, height } : null;
}

/** Orientations 5–8 turn the photo a quarter turn, so the displayed width and height are the stored ones swapped. */
function oriented(dimensions: ImageDimensions, orientation: number | null): ImageDimensions {
  return orientation !== null && orientation >= 5 && orientation <= 8
    ? { width: dimensions.height, height: dimensions.width }
    : dimensions;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[at + index] ?? 0);
  return text;
}

function uint16be(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

function uint32be(bytes: Uint8Array, at: number): number {
  return (((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)) >>> 0;
}

function uint16le(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function uint32le(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16) | ((bytes[at + 3] ?? 0) << 24)) >>> 0;
}

function uint24le(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16);
}

/** PNG: the IHDR chunk always comes first; an eXIf chunk may carry the orientation. */
function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || !signature.every((value, index) => bytes[index] === value)) return null;
  if (ascii(bytes, 12, 4) !== "IHDR") return null;
  const dimensions = valid(uint32be(bytes, 16), uint32be(bytes, 20));
  return dimensions ? oriented(dimensions, pngOrientation(bytes)) : null;
}

function pngOrientation(bytes: Uint8Array): number | null {
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = uint32be(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    const data = offset + 8;
    const end = data + length;
    if (end + 4 > bytes.length) return null; // truncated chunk, including its CRC
    if (type === "eXIf") {
      const tiff = ascii(bytes, data, 6) === "Exif\0\0" ? data + 6 : data;
      return tiffOrientation(bytes, tiff, end);
    }
    if (type === "IEND") return null;
    offset = end + 4;
  }
  return null;
}

/** JPEG: walk the marker segments until the frame header (SOFn), which carries the height and width. */
function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  let offset = 2;
  let orientation: number | null = null;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    let marker = bytes[offset + 1]!;
    // Fill bytes (FF FF … FF marker) are allowed between segments.
    while (marker === 0xff) {
      offset += 1;
      if (offset + 1 >= bytes.length) return null;
      marker = bytes[offset + 1]!;
    }
    offset += 2;

    // TEM, RSTn, SOI: markers with no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    // EOI or the scan itself: no frame header before it, so the size cannot be known.
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 2 > bytes.length) return null;

    const length = uint16be(bytes, offset);
    if (length < 2) return null;
    if (marker === 0xe1) orientation = jpegOrientation(bytes, offset, length) ?? orientation;
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC), which are not frame headers.
    const frameHeader = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frameHeader) {
      if (length < 7 || offset + 7 > bytes.length) return null;
      const dimensions = valid(uint16be(bytes, offset + 5), uint16be(bytes, offset + 3));
      return dimensions ? oriented(dimensions, orientation) : null;
    }
    offset += length;
  }
  return null;
}

function jpegOrientation(bytes: Uint8Array, segment: number, length: number): number | null {
  const end = Math.min(bytes.length, segment + length);
  if (length < 16 || segment + 8 > end || ascii(bytes, segment + 2, 6) !== "Exif\0\0") return null;
  return tiffOrientation(bytes, segment + 8, end);
}

/** WebP: VP8 (lossy), VP8L (lossless) and VP8X (extended) each store the canvas size differently. */
function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;

  let dimensions: ImageDimensions | null;
  switch (ascii(bytes, 12, 4)) {
    case "VP8 ": {
      // Frame tag (3 bytes), start code 9D 01 2A, then 14-bit width and height.
      if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      dimensions = valid(uint16le(bytes, 26) & 0x3fff, uint16le(bytes, 28) & 0x3fff);
      break;
    }
    case "VP8L": {
      // 0x2F signature, then width-1 and height-1 as 14-bit values in one little-endian word.
      if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
      const bits = uint32le(bytes, 21);
      dimensions = valid((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      break;
    }
    case "VP8X": {
      // Reserved byte plus three flag bytes, then width-1 and height-1 as 24-bit little-endian values.
      if (bytes.length < 30) return null;
      dimensions = valid(uint24le(bytes, 24) + 1, uint24le(bytes, 27) + 1);
      break;
    }
    default:
      return null;
  }
  return dimensions ? oriented(dimensions, webpOrientation(bytes)) : null;
}

function webpOrientation(bytes: Uint8Array): number | null {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = ascii(bytes, offset, 4);
    const length = uint32le(bytes, offset + 4);
    const data = offset + 8;
    const end = data + length;
    if (end > bytes.length) return null;
    if (type === "EXIF") {
      const tiff = ascii(bytes, data, 6) === "Exif\0\0" ? data + 6 : data;
      return tiffOrientation(bytes, tiff, end);
    }
    offset = end + (length % 2); // chunks are padded to an even size
  }
  return null;
}

/** The EXIF Orientation tag from a TIFF directory, accepting both little- and big-endian files. */
function tiffOrientation(bytes: Uint8Array, tiff: number, end: number): number | null {
  if (tiff + 8 > end) return null;
  const order = ascii(bytes, tiff, 2);
  if (order !== "II" && order !== "MM") return null;
  const little = order === "II";
  const read16 = (at: number) => (little ? uint16le(bytes, at) : uint16be(bytes, at));
  const read32 = (at: number) => (little ? uint32le(bytes, at) : uint32be(bytes, at));
  if (read16(tiff + 2) !== 42) return null;

  const ifd = tiff + read32(tiff + 4);
  if (ifd + 2 > end) return null;
  const count = read16(ifd);
  const entries = ifd + 2;
  if (count > (end - entries) / 12) return null;

  for (let index = 0; index < count; index += 1) {
    const entry = entries + index * 12;
    if (read16(entry) !== 0x0112) continue;
    if (read16(entry + 2) !== 3 || read32(entry + 4) < 1) return null;
    const value = read16(entry + 8);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}
