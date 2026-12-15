import fs from "node:fs/promises";

/**
 * Reads the EXIF orientation (1–8) from a JPEG. Returns 1 (no change) for anything that is not a JPEG,
 * has no EXIF, or is malformed. Never throws.
 *
 * Why not let ffmpeg do it: whether ffmpeg applies EXIF orientation depends on its version (6.x does,
 * older builds ignore it). We read it ourselves and disable ffmpeg's autorotate so the result is
 * identical everywhere.
 */
export function parseJpegOrientation(buf: Buffer): number {
  try {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
    let i = 2;
    while (i + 4 <= buf.length) {
      if (buf[i] !== 0xff) return 1;
      const marker = buf[i + 1]!;
      if (marker === 0xff) {
        i += 1; // fill byte
        continue;
      }
      if (marker === 0xda || marker === 0xd9) return 1; // image data / end: no EXIF before it
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2; // markers without a length
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) return 1;
      if (marker === 0xe1 && buf.toString("latin1", i + 4, i + 10) === "Exif\0\0") {
        return tiffOrientation(buf.subarray(i + 10, i + 2 + len));
      }
      i += 2 + len;
    }
  } catch {
    // fall through
  }
  return 1;
}

function tiffOrientation(t: Buffer): number {
  if (t.length < 8) return 1;
  const bom = t.toString("latin1", 0, 2);
  const le = bom === "II";
  if (!le && bom !== "MM") return 1;
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  if (u16(2) !== 42) return 1;
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > t.length) return 1;
  const count = u16(ifd);
  for (let n = 0; n < count; n++) {
    const e = ifd + 2 + n * 12;
    if (e + 12 > t.length) return 1;
    if (u16(e) === 0x0112 && u16(e + 2) === 3) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** Reads just the start of the file, where EXIF always lives. */
export async function readJpegOrientation(path: string): Promise<number> {
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(path, "r");
    const buf = Buffer.alloc(128 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return parseJpegOrientation(buf.subarray(0, bytesRead));
  } catch {
    return 1;
  } finally {
    await fh?.close();
  }
}
