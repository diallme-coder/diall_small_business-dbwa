import { test } from "node:test";
import assert from "node:assert/strict";
import { imageDimensions } from "../src/lib/image-dimensions";

const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));
const u16be = (value: number) => [(value >> 8) & 0xff, value & 0xff];
const u16le = (value: number) => [value & 0xff, (value >> 8) & 0xff];
const u24le = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff];
const u32be = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const u32le = (value: number) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
const file = (...parts: Array<number[] | Uint8Array>) => {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};

test("PNG width and height come from the IHDR chunk", () => {
  const png = file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], u32be(13), ascii("IHDR"), u32be(800), u32be(600), [8, 6, 0, 0, 0]);
  assert.deepEqual(imageDimensions(png, "image/png"), { width: 800, height: 600 });
  assert.equal(imageDimensions(png.subarray(0, 23), "image/png"), null);
  assert.equal(imageDimensions(file([0, ...png.subarray(1)]), "image/png"), null);
});

test("JPEG width and height come from the frame header after the other segments", () => {
  const jpeg = file(
    [0xff, 0xd8],
    // APP0 (JFIF), skipped by its length.
    [0xff, 0xe0],
    u16be(16),
    ascii("JFIF\0"),
    [1, 1, 0, 0, 1, 0, 1, 0, 0],
    // SOF0: precision, height, width, three components.
    [0xff, 0xc0],
    u16be(17),
    [8],
    u16be(600),
    u16be(800),
    [3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1],
    [0xff, 0xd9],
  );
  assert.deepEqual(imageDimensions(jpeg, "image/jpeg"), { width: 800, height: 600 });
  assert.deepEqual(imageDimensions(jpeg.subarray(0, jpeg.length - 2), "image/jpeg"), { width: 800, height: 600 });
  assert.equal(imageDimensions(jpeg.subarray(0, 4), "image/jpeg"), null);
});

test("EXIF orientation swaps the JPEG size when the photo is displayed rotated", () => {
  const app1 = (orientation: number) =>
    file(
      [0xff, 0xe1],
      u16be(34),
      ascii("Exif\0\0"),
      ascii("II"),
      u16le(42),
      u32le(8),
      u16le(1),
      u16le(0x0112),
      u16le(3),
      u32le(1),
      u16le(orientation),
      [0, 0],
      u32le(0),
    );
  const frame = file([0xff, 0xc0], u16be(17), [8], u16be(600), u16be(800), [3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);

  const quarterTurn = file([0xff, 0xd8], app1(6), frame, [0xff, 0xd9]);
  assert.deepEqual(imageDimensions(quarterTurn, "image/jpeg"), { width: 600, height: 800 });

  const upright = file([0xff, 0xd8], app1(1), frame, [0xff, 0xd9]);
  assert.deepEqual(imageDimensions(upright, "image/jpeg"), { width: 800, height: 600 });

  const upsideDown = file([0xff, 0xd8], app1(3), frame, [0xff, 0xd9]);
  assert.deepEqual(imageDimensions(upsideDown, "image/jpeg"), { width: 800, height: 600 });

  // Big-endian ("MM") TIFF headers store the same tags in the other byte order.
  const bigEndian = file(
    [0xff, 0xd8],
    [0xff, 0xe1],
    u16be(34),
    ascii("Exif\0\0"),
    ascii("MM"),
    u16be(42),
    u32be(8),
    u16be(1),
    u16be(0x0112),
    u16be(3),
    u32be(1),
    u16be(8),
    [0, 0],
    u32be(0),
    frame,
    [0xff, 0xd9],
  );
  assert.deepEqual(imageDimensions(bigEndian, "image/jpeg"), { width: 600, height: 800 });
});

test("JPEG fill bytes before a marker are skipped", () => {
  const jpeg = file([0xff, 0xd8, 0xff, 0xff, 0xff, 0xc0], u16be(7), [8], u16be(480), u16be(640), [1, 1, 0x11, 0]);
  assert.deepEqual(imageDimensions(jpeg, "image/jpeg"), { width: 640, height: 480 });
});

test("WebP reads lossy, lossless and extended headers", () => {
  const vp8 = file(ascii("RIFF"), u32le(22), ascii("WEBP"), ascii("VP8 "), u32le(10), [0, 0, 0, 0x9d, 0x01, 0x2a], u16le(800), u16le(600));
  assert.deepEqual(imageDimensions(vp8, "image/webp"), { width: 800, height: 600 });

  const losslessBits = (800 - 1) | ((600 - 1) << 14);
  const vp8l = file(ascii("RIFF"), u32le(17), ascii("WEBP"), ascii("VP8L"), u32le(5), [0x2f], u32le(losslessBits));
  assert.deepEqual(imageDimensions(vp8l, "image/webp"), { width: 800, height: 600 });

  const vp8x = file(ascii("RIFF"), u32le(22), ascii("WEBP"), ascii("VP8X"), u32le(10), [0, 0, 0, 0], u24le(800 - 1), u24le(600 - 1));
  assert.deepEqual(imageDimensions(vp8x, "image/webp"), { width: 800, height: 600 });

  assert.equal(imageDimensions(vp8.subarray(0, 29), "image/webp"), null);
  assert.equal(imageDimensions(file(ascii("RIFF"), u32le(4), ascii("AVI "), ascii("VP8 "), u32le(10), [0, 0, 0, 0x9d, 0x01, 0x2a], u16le(800), u16le(600)), "image/webp"), null);
});

test("PNG eXIf orientation and WebP EXIF orientation swap the size", () => {
  const pngChunk = (type: string, data: Uint8Array) => file(u32be(data.length), ascii(type), data, [0, 0, 0, 0]);
  const pngFile = (width: number, height: number, chunks: Uint8Array[] = []) =>
    file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk("IHDR", file(u32be(width), u32be(height), [8, 6, 0, 0, 0])), ...chunks, pngChunk("IEND", new Uint8Array()));
  const tiff = (orientation: number) =>
    file(ascii("II"), u16le(42), u32le(8), u16le(1), u16le(0x0112), u16le(3), u32le(1), u16le(orientation), [0, 0], u32le(0));

  assert.deepEqual(imageDimensions(pngFile(800, 600, [pngChunk("eXIf", tiff(6))]), "image/png"), { width: 600, height: 800 });
  assert.deepEqual(imageDimensions(pngFile(800, 600, [pngChunk("eXIf", tiff(1))]), "image/png"), { width: 800, height: 600 });

  const webpChunk = (type: string, data: Uint8Array) => file(ascii(type), u32le(data.length), data, data.length % 2 ? [0] : []);
  const webpFile = (...chunks: Uint8Array[]) => {
    const body = file(...chunks);
    return file(ascii("RIFF"), u32le(body.length + 4), ascii("WEBP"), body);
  };
  const canvas = webpChunk("VP8X", file([0, 0, 0, 0], u24le(800 - 1), u24le(600 - 1)));
  assert.deepEqual(imageDimensions(webpFile(canvas, webpChunk("EXIF", file(ascii("Exif\0\0"), tiff(6)))), "image/webp"), { width: 600, height: 800 });
  // Some writers store the TIFF directory without the "Exif\0\0" prefix.
  assert.deepEqual(imageDimensions(webpFile(canvas, webpChunk("EXIF", tiff(8))), "image/webp"), { width: 600, height: 800 });
});

test("size zero, out-of-range and unreadable headers are not recorded", () => {
  const png = file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], u32be(13), ascii("IHDR"), u32be(0), u32be(600));
  assert.equal(imageDimensions(png, "image/png"), null);

  // PostgreSQL INTEGER stops at 2,147,483,647; a corrupt header above that must not fail the confirmation.
  const chunk = (width: number) => file(u32be(13), ascii("IHDR"), u32be(width), u32be(600), [8, 6, 0, 0, 0], [0, 0, 0, 0], u32be(0), ascii("IEND"), [0, 0, 0, 0]);
  const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  assert.equal(imageDimensions(file(pngHeader, chunk(0xffffffff)), "image/png"), null);
  assert.deepEqual(imageDimensions(file(pngHeader, chunk(0x7fffffff)), "image/png"), { width: 0x7fffffff, height: 600 });

  assert.equal(imageDimensions(Uint8Array.from([]), "image/jpeg"), null);
  assert.equal(imageDimensions(Uint8Array.from([]), "image/webp"), null);
});
