import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseJpegOrientation, readJpegOrientation } from "../src/exif.js";

const fixture = (n: number) => new URL(`./fixtures/o${n}.jpg`, import.meta.url).pathname;

/** Builds a minimal JPEG whose only content is an EXIF APP1 segment with the given orientation. */
function jpegWithExif(orientation: number, le: boolean, tag = 0x0112, type = 3): Buffer {
  const w16 = (v: number) => { const b = Buffer.alloc(2); le ? b.writeUInt16LE(v) : b.writeUInt16BE(v); return b; };
  const w32 = (v: number) => { const b = Buffer.alloc(4); le ? b.writeUInt32LE(v) : b.writeUInt32BE(v); return b; };
  const tiff = Buffer.concat([
    Buffer.from(le ? "II" : "MM", "latin1"), w16(42), w32(8),
    w16(1), w16(tag), w16(type), w32(1), w16(orientation), w16(0), w32(0),
  ]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), len, payload, Buffer.from([0xff, 0xd9])]);
}

describe("parseJpegOrientation", () => {
  it("reads all eight orientations from real Pillow-written JPEGs", async () => {
    for (let n = 1; n <= 8; n++) expect(await readJpegOrientation(fixture(n))).toBe(n);
  });
  it("reads little- and big-endian EXIF", () => {
    for (let n = 1; n <= 8; n++) {
      expect(parseJpegOrientation(jpegWithExif(n, true))).toBe(n);
      expect(parseJpegOrientation(jpegWithExif(n, false))).toBe(n);
    }
  });
  it("returns 1 when there is no EXIF or it is not a JPEG", () => {
    expect(parseJpegOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBe(1);
    expect(parseJpegOrientation(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"))).toBe(1);
    expect(parseJpegOrientation(Buffer.alloc(0))).toBe(1);
  });
  it("returns 1 for out-of-range values or a different tag/type", () => {
    expect(parseJpegOrientation(jpegWithExif(0, true))).toBe(1);
    expect(parseJpegOrientation(jpegWithExif(9, true))).toBe(1);
    expect(parseJpegOrientation(jpegWithExif(6, true, 0x0110))).toBe(1);
    expect(parseJpegOrientation(jpegWithExif(6, true, 0x0112, 4))).toBe(1);
  });
  it("never throws on truncated or garbage input", () => {
    const real = fs.readFileSync(fixture(6));
    for (let len = 0; len < 200; len++) {
      const v = parseJpegOrientation(real.subarray(0, len));
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(8);
    }
    let seed = 1;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) & 0xff;
    for (let i = 0; i < 300; i++) {
      const junk = Buffer.from(Array.from({ length: 1 + (i % 120) }, rnd));
      if (i % 2) { junk[0] = 0xff; junk[1] = 0xd8; }
      expect(() => parseJpegOrientation(junk)).not.toThrow();
    }
  });
  it("returns 1 for a missing file", async () => {
    expect(await readJpegOrientation("/no/such/file.jpg")).toBe(1);
  });
});
