import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JobError } from "../src/errors.js";
import { runJob } from "../src/job.js";
import { probe } from "../src/probe.js";
import { server as encoderServer } from "../src/server.js";
import { parseRequest } from "../src/validate.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const ready = hasFfmpeg && fs.existsSync(FONT);

const options = {
  video: { maxHeight: 360, crf: 28, preset: "ultrafast", maxFps: 30, maxBitrateKbps: null, maxOutputBytes: null },
  image: { maxEdge: 800, quality: 80 },
  logo: { position: "topRight", opacity: 0.8, scale: 0.2 },
  text: { position: "bottomCenter", opacity: 0.6, size: 0.06 },
};

// Quadrant colours used by the EXIF fixtures (test/fixtures/o1..o8.jpg), TL TR BL BR as displayed.
// Ground truth comes from Pillow's ImageOps.exif_transpose.
const EXPECTED_QUADRANTS: Record<number, string> = {
  1: "RGBY", 2: "GRYB", 3: "YBGR", 4: "BYRG", 5: "RBGY", 6: "BRYG", 7: "YGBR", 8: "GYRB",
};
const PALETTE: Record<string, [number, number, number]> = { R: [230, 30, 30], G: [30, 200, 30], B: [30, 30, 230], Y: [240, 220, 30] };
const nearest = (r: number, g: number, b: number) =>
  Object.entries(PALETTE).sort(([, a], [, c]) => d(a, [r, g, b]) - d(c, [r, g, b]))[0]![0];
const d = (a: number[], b: number[]) => (a[0]! - b[0]!) ** 2 + (a[1]! - b[1]!) ** 2 + (a[2]! - b[2]!) ** 2;

/** Top-level MP4 box types in file order. */
function mp4Boxes(buf: Buffer): string[] {
  const out: string[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    let size = buf.readUInt32BE(i);
    out.push(buf.toString("latin1", i + 4, i + 8));
    if (size === 1) size = Number(buf.readBigUInt64BE(i + 8));
    if (size < 8) break;
    i += size;
  }
  return out;
}

const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const probeJson = (file: string, ...extra: string[]) =>
  JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", ...extra, file]).toString());

describe.skipIf(!ready)("end-to-end (real ffmpeg, local storage stub)", () => {
  let dir: string;
  let server: http.Server;
  let base: string;
  const store = new Map<string, Buffer>();
  const file = (name: string) => path.join(dir, name);
  const put = (route: string, name: string) => store.set(route, fs.readFileSync(file(name)));

  /** Decodes an image to raw RGBA so tests can inspect actual pixels. */
  const decodeRgba = (name: string, route: string) => {
    fs.writeFileSync(file(name), store.get(route)!);
    const info = probeJson(file(name)).streams[0];
    const rgba = execFileSync("ffmpeg", ["-v", "error", "-i", file(name), "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: 200_000_000 });
    return { w: info.width as number, h: info.height as number, rgba, px: (x: number, y: number) => Array.from(rgba.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)) };
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wm-e2e-"));

    // ---- videos
    ff("-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file("in.mp4"));
    ff("-display_rotation:v:0", "90", "-i", file("in.mp4"), "-c", "copy", file("rot.mp4"));
    ff("-f", "lavfi", "-i", "testsrc=size=640x360:rate=60:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file("fps60.mp4"));
    ff("-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", file("fps25.mp4"));
    // High-entropy 5 s clip at ~8 Mbit/s: it cannot compress below whatever bitrate cap we set.
    ff("-f", "lavfi", "-i", "nullsrc=s=1280x720:r=24,geq=random(1)*255:128:128", "-t", "5", "-c:v", "libx264", "-b:v", "8M", "-pix_fmt", "yuv420p", file("noisy.mp4"));
    ff("-f", "lavfi", "-i", "testsrc=size=160x90:rate=10:duration=1", file("anim.gif"));
    fs.writeFileSync(file("junk.mp4"), "this is not a video");

    // ---- photos
    ff("-f", "lavfi", "-i", "testsrc=size=1600x1200", "-frames:v", "1", "-q:v", "3", file("photo.jpg"));
    ff("-f", "lavfi", "-i", "mandelbrot=size=1600x1200", "-frames:v", "1", file("photo.png"));
    ff("-f", "lavfi", "-i", "color=c=black@0.0:s=300x200,format=rgba", "-frames:v", "1", file("alpha.png"));
    fs.writeFileSync(file("vector.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>');
    ff("-f", "lavfi", "-i", "sine=duration=1", "-i", file("photo.jpg"), "-map", "0", "-map", "1", "-c:a", "aac", "-c:v", "copy", "-disposition:v:0", "attached_pic", file("cover.m4a"));

    // ---- logos
    ff("-f", "lavfi", "-i", "color=c=red:size=200x80", "-frames:v", "1", file("logo.png"));
    ff("-f", "lavfi", "-i", "color=c=white:size=200x80", "-frames:v", "1", file("logo-white.png"));
    ff("-f", "lavfi", "-i", "color=c=blue:size=5000x5000", "-frames:v", "1", file("huge.png"));

    for (const f of ["in.mp4", "rot.mp4", "fps60.mp4", "fps25.mp4", "noisy.mp4", "anim.gif", "junk.mp4", "photo.jpg", "photo.png", "alpha.png", "vector.svg", "cover.m4a", "logo.png", "logo-white.png", "huge.png"]) put(`/${f}`, f);
    for (let n = 1; n <= 8; n++) store.set(`/o${n}.jpg`, fs.readFileSync(new URL(`./fixtures/o${n}.jpg`, import.meta.url)));

    server = http.createServer((req, res) => {
      const route = req.url!.split("?")[0]!;
      if (req.method === "GET" && route === "/chunked.mp4") {
        // No Content-Length: forces the streaming byte counter (not the header pre-check) to enforce the cap.
        res.writeHead(200, { "transfer-encoding": "chunked" });
        let sent = 0;
        const tick = () => {
          if (sent >= 3_000_000) return void res.end();
          sent += 100_000;
          res.write(Buffer.alloc(100_000, 7), tick);
        };
        return tick();
      }
      if (req.method === "GET" && route === "/slow.mp4") {
        const b = store.get("/in.mp4")!;
        return void setTimeout(() => res.writeHead(200, { "content-length": b.length }).end(b), 1500);
      }
      if (req.method === "GET") {
        const b = store.get(route);
        if (!b) return void res.writeHead(404).end();
        return void res.writeHead(200, { "content-length": b.length }).end(b);
      }
      if (req.method === "PUT") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          if (!req.headers["content-length"]) return void res.writeHead(411).end();
          store.set(route, Buffer.concat(chunks));
          res.writeHead(200).end();
        });
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 180_000); // generating the noise and fractal fixtures takes a while

  afterAll(() => {
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const outs = (name: string) => ({ video: `${base}/${name}.mp4`, image: `${base}/${name}.webp` });
  const raw = (over: Record<string, unknown> = {}) => ({
    inputUrl: `${base}/in.mp4`,
    outputUrls: outs("out"),
    logoUrl: `${base}/logo.png`,
    text: "ID user-42 %{localtime}",
    options,
    limits: { maxInputBytes: 50_000_000, maxImageBytes: 10_000_000, maxDurationSec: 30 },
    ...over,
  });
  const req = (over: Record<string, unknown> = {}) => parseRequest(raw(over));
  /** Options with the text nearly invisible, so photo pixels can be classified by colour. */
  const faintText = { ...options, text: { ...options.text, opacity: 0.05 } };

  /* ============================================================ video */

  describe("video", () => {
    it("watermarks a clip: downscaled, H.264 / yuv420p, stereo AAC, logo visible", async () => {
      const result = await runJob(req({ outputUrls: outs("v1") }));
      expect(result).toMatchObject({ kind: "video", contentType: "video/mp4", width: 640, height: 360 });
      expect(result.durationSec).toBeGreaterThan(1.5);
      const out = file("v1.mp4");
      fs.writeFileSync(out, store.get("/v1.mp4")!);
      const info = probeJson(out);
      const v = info.streams.find((s: { codec_type: string }) => s.codec_type === "video");
      const a = info.streams.find((s: { codec_type: string }) => s.codec_type === "audio");
      expect(v).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p", height: 360, width: 640 });
      // x264 picks the profile from the features the preset uses; every one of these plays in browsers.
      expect(["Constrained Baseline", "Baseline", "Main", "High"]).toContain(v.profile);
      expect(a).toMatchObject({ codec_name: "aac", channels: 2 });
      // The red logo must really be composited into the frame (top-right area).
      const px = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-vf", "select=eq(n\\,5),crop=20:20:600:12,scale=1:1", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      expect(px[0]!).toBeGreaterThan(150);
      expect(px[1]!).toBeLessThan(120);
    });

    it("writes only the video output, never the photo one", async () => {
      await runJob(req({ outputUrls: outs("only-video") }));
      expect(store.has("/only-video.mp4")).toBe(true);
      expect(store.has("/only-video.webp")).toBe(false);
    });

    it("uses High profile at the default preset (veryfast)", async () => {
      await runJob(req({ outputUrls: outs("high"), options: { ...options, video: { ...options.video, preset: "veryfast" } } }));
      fs.writeFileSync(file("high.mp4"), store.get("/high.mp4")!);
      expect(probeJson(file("high.mp4")).streams.find((s: { codec_type: string }) => s.codec_type === "video").profile).toBe("High");
    });

    // NOTE: ffmpeg 6.1 already writes moov first by default, so on newer builds this test cannot tell whether
    // +faststart was passed (test/ffmpeg.test.ts asserts the flag directly). Older builds, such as the 5.1 in
    // the Docker image, put moov at the END without it; run this suite with FFMPEG_PATH pointing at an old
    // ffmpeg to see the behaviour (verified: it fails without the flag there).
    it("puts the moov atom before the media data, so playback starts before the download finishes", async () => {
      await runJob(req({ outputUrls: outs("fast") }));
      const boxes = mp4Boxes(store.get("/fast.mp4")!);
      expect(boxes).toContain("moov");
      expect(boxes.indexOf("moov")).toBeLessThan(boxes.indexOf("mdat"));
    });

    it("halves the frame rate of 60 fps footage and leaves 25 fps alone", async () => {
      const fps = async (input: string, name: string) => {
        await runJob(req({ inputUrl: `${base}/${input}`, outputUrls: outs(name), logoUrl: undefined }));
        fs.writeFileSync(file(`${name}.mp4`), store.get(`/${name}.mp4`)!);
        const [n, dd] = probeJson(file(`${name}.mp4`)).streams.find((s: { codec_type: string }) => s.codec_type === "video").avg_frame_rate.split("/").map(Number);
        return n / dd;
      };
      expect(await fps("fps60.mp4", "f60")).toBeCloseTo(30, 0);
      expect(await fps("fps25.mp4", "f25")).toBeCloseTo(25, 0);
    });

    it("keeps the file inside the size budget even for a clip that cannot compress", async () => {
      const input = store.get("/noisy.mp4")!.length;
      const budget = 400_000;
      const withBudget = { ...options, video: { ...options.video, maxOutputBytes: budget } };
      const result = await runJob(req({ inputUrl: `${base}/noisy.mp4`, outputUrls: outs("budget"), options: withBudget, logoUrl: undefined }));
      expect(input).toBeGreaterThan(2_000_000); // the source really is large
      // With the VBV buffer accounted for, the result lands under the budget itself (no 25% fudge).
      expect(result.outputBytes).toBeLessThan(budget);
      expect(result.outputBytes).toBeLessThan(input / 5);
    });

    it("without a budget the same clip is only bounded by the height-based bitrate cap", async () => {
      const result = await runJob(req({ inputUrl: `${base}/noisy.mp4`, outputUrls: outs("nobudget"), logoUrl: undefined }));
      // 360p cap is 600 kbit/s. Upper bound = maxrate * (duration + VBV buffer of 2 s) = 600k * 7 s / 8 = 525 kB.
      expect(result.outputBytes).toBeLessThan(525_000);
      expect(result.outputBytes).toBeGreaterThan(200_000); // and it really did use a good part of the allowance
    });

    it("is not subject to the (tighter) photo size limit", async () => {
      const r = await runJob(req({ limits: { maxInputBytes: 50_000_000, maxImageBytes: 100, maxDurationSec: 30 }, outputUrls: outs("bigvid") }));
      expect(r.kind).toBe("video");
    });

    it("converts an animated GIF into a (web-friendly) MP4", async () => {
      const r = await runJob(req({ inputUrl: `${base}/anim.gif`, outputUrls: outs("gif"), logoUrl: undefined }));
      expect(r).toMatchObject({ kind: "video", contentType: "video/mp4" });
      fs.writeFileSync(file("gif.mp4"), store.get("/gif.mp4")!);
      expect(probeJson(file("gif.mp4")).streams[0].codec_name).toBe("h264");
    });

    it("works with text only", async () => {
      await runJob(req({ logoUrl: undefined, outputUrls: outs("text-only") }));
      expect(store.get("/text-only.mp4")!.length).toBeGreaterThan(1000);
    });

    it("rejects over-limit size and duration without retrying", async () => {
      const size = await runJob(req({ limits: { maxInputBytes: 1000, maxImageBytes: 1000, maxDurationSec: 30 } })).catch((e) => e);
      expect(size).toBeInstanceOf(JobError);
      expect([size.code, size.retryable]).toEqual(["input_too_large", false]);
      const dur = await runJob(req({ limits: { maxInputBytes: 50_000_000, maxImageBytes: 10_000_000, maxDurationSec: 1 } })).catch((e) => e);
      expect([dur.code, dur.retryable]).toEqual(["duration_exceeded", false]);
    });

    it("enforces the size cap while streaming even when no Content-Length is sent", async () => {
      const err = await runJob(req({ inputUrl: `${base}/chunked.mp4`, limits: { maxInputBytes: 1_000_000, maxImageBytes: 1_000_000, maxDurationSec: 30 } })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["input_too_large", false]);
    });

    it("rotated (portrait) video: output is sized from the DISPLAYED dimensions", async () => {
      expect(await probe(file("in.mp4"))).toMatchObject({ kind: "video", width: 1280, height: 720 });
      expect(await probe(file("rot.mp4"))).toMatchObject({ kind: "video", width: 720, height: 1280 });
      const r = await runJob(req({ inputUrl: `${base}/rot.mp4`, outputUrls: outs("rot"), logoUrl: undefined }));
      expect(r.height).toBe(360);
      expect(Math.abs(r.width - 202)).toBeLessThanOrEqual(2);
      fs.writeFileSync(file("rot-out.mp4"), store.get("/rot.mp4")!.length ? store.get("/rot.mp4")! : Buffer.alloc(0));
    });

    it("sizes the logo from the displayed width of a rotated video (not the coded width)", async () => {
      await runJob(req({ inputUrl: `${base}/rot.mp4`, outputUrls: outs("rot-logo"), text: undefined }));
      const out = file("rot-logo-out.mp4");
      fs.writeFileSync(out, store.get("/rot-logo.mp4")!);
      const { width: W, height: H } = await probe(out);
      const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-vf", "select=eq(n\\,5)", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 50_000_000 });
      let minX = W, maxX = -1;
      for (let y = 0; y < Math.round(H * 0.12); y++) {
        for (let x = Math.round(W * 0.4); x < W; x++) {
          const i = (y * W + x) * 3;
          if (rgb[i]! > 170 && rgb[i + 1]! < 90 && rgb[i + 2]! < 90) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
        }
      }
      // ~202 px wide output * 0.2 = ~40 px. The coded width would give ~128 px.
      expect(maxX - minX + 1).toBeGreaterThan(30);
      expect(maxX - minX + 1).toBeLessThan(52);
    });
  });

  /* ============================================================ photos */

  describe("photos", () => {
    it("converts a JPEG to WebP, downscales to the max edge, and reports what it made", async () => {
      const r = await runJob(req({ inputUrl: `${base}/photo.jpg`, outputUrls: outs("p1") }));
      expect(r).toMatchObject({ kind: "image", contentType: "image/webp", width: 800, height: 600 });
      expect(r.durationSec).toBeUndefined();
      expect(store.has("/p1.mp4")).toBe(false); // only the photo output is written
      fs.writeFileSync(file("p1.webp"), store.get("/p1.webp")!);
      const s = probeJson(file("p1.webp")).streams[0];
      expect([s.codec_name, s.width, s.height]).toEqual(["webp", 800, 600]);
      expect(store.get("/p1.webp")!.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(store.get("/p1.webp")!.subarray(8, 12).toString("latin1")).toBe("WEBP");
    });

    it("burns the logo and text into the photo", async () => {
      await runJob(req({ inputUrl: `${base}/photo.jpg`, outputUrls: outs("p2"), text: undefined }));
      const img = decodeRgba("p2-out.webp", "/p2.webp");
      // topRight, scale 0.2 of 800 = 160 px wide, 64 px tall, 18 px padding => centre near (702, 50).
      const [r, g, b] = img.px(702, 50);
      expect(r).toBeGreaterThan(150);
      expect(g).toBeLessThan(110);
      expect(b).toBeLessThan(110);
    });

    it("makes a much smaller file than a lossless PNG of the same photo", async () => {
      const r = await runJob(req({ inputUrl: `${base}/photo.png`, outputUrls: outs("p3") }));
      expect(r.inputBytes).toBeGreaterThan(100_000);
      expect(r.outputBytes).toBeLessThan(r.inputBytes / 2);
    });

    it("never upscales a small photo and respects a null max edge", async () => {
      const small = await runJob(req({ inputUrl: `${base}/o1.jpg`, outputUrls: outs("p4") }));
      expect([small.width, small.height]).toEqual([64, 32]);
      const full = await runJob(req({ inputUrl: `${base}/photo.jpg`, outputUrls: outs("p5"), options: { ...options, image: { maxEdge: null, quality: 80 } } }));
      expect([full.width, full.height]).toEqual([1600, 1200]);
    });

    it("higher quality makes a bigger file", async () => {
      const q = async (quality: number, name: string) =>
        (await runJob(req({ inputUrl: `${base}/photo.png`, outputUrls: outs(name), options: { ...options, image: { maxEdge: 800, quality } } }))).outputBytes;
      expect(await q(95, "q95")).toBeGreaterThan(await q(30, "q30"));
    });

    it("keeps transparency (PNG with alpha -> WebP with alpha)", async () => {
      await runJob(req({ inputUrl: `${base}/alpha.png`, outputUrls: outs("alpha"), logoUrl: undefined }));
      fs.writeFileSync(file("alpha-out.webp"), store.get("/alpha.webp")!);
      expect(probeJson(file("alpha-out.webp")).streams[0].pix_fmt).toBe("yuva420p");
      const img = decodeRgba("alpha-px.webp", "/alpha.webp");
      expect(img.px(2, 2)[3]).toBe(0); // an untouched corner is still fully transparent
    });

    it("applies EXIF orientation correctly for all 8 values (ground truth: Pillow)", async () => {
      for (let n = 1; n <= 8; n++) {
        const r = await runJob(req({ inputUrl: `${base}/o${n}.jpg`, outputUrls: outs(`o${n}`), logoUrl: undefined, options: faintText }));
        const portrait = n >= 5;
        expect([r.width, r.height], `orientation ${n} size`).toEqual(portrait ? [32, 64] : [64, 32]);
        const img = decodeRgba(`o${n}-out.webp`, `/o${n}.webp`);
        const at = (fx: number, fy: number) => {
          const [rr, gg, bb] = img.px(Math.floor(img.w * fx), Math.floor(img.h * fy));
          return nearest(rr!, gg!, bb!);
        };
        const got = at(0.25, 0.25) + at(0.75, 0.25) + at(0.25, 0.75) + at(0.75, 0.75);
        expect(got, `orientation ${n} quadrants (TL TR BL BR)`).toBe(EXPECTED_QUADRANTS[n]);
      }
    });

    it("sizes the logo from the DISPLAYED width of a rotated photo", async () => {
      // o6 is 64x32 coded but displays 32x64: the logo must be sized from 32, not 64.
      // A WHITE logo: the fixture's quadrants are red/green/blue/yellow, so white cannot be confused with them.
      await runJob(req({ inputUrl: `${base}/o6.jpg`, logoUrl: `${base}/logo-white.png`, outputUrls: outs("o6logo"), text: undefined, options: { ...options, logo: { position: "topLeft", opacity: 1, scale: 0.5 } } }));
      const img = decodeRgba("o6logo-out.webp", "/o6logo.webp");
      expect([img.w, img.h]).toEqual([32, 64]);
      let minX = 99, maxX = -1;
      for (let y = 0; y < 20; y++) for (let x = 0; x < img.w; x++) { const [r, g, b] = img.px(x, y); if (r! > 225 && g! > 225 && b! > 225) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); } }
      // displayed width 32 * 0.5 = 16 px logo, 8 px padding => spans x = 8..23. Sizing from the coded width (64)
      // would make it 32 px wide and run off the right edge (maxX = 31).
      expect(minX).toBeGreaterThanOrEqual(6);
      expect(maxX).toBeLessThanOrEqual(26);
      expect(maxX - minX + 1).toBeGreaterThan(12);
    });

    it("rejects photos over the photo size limit (non-retryable)", async () => {
      const err = await runJob(req({ inputUrl: `${base}/photo.png`, limits: { maxInputBytes: 50_000_000, maxImageBytes: 1000, maxDurationSec: 30 } })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["input_too_large", false]);
    });

    it("rejects SVG outright", async () => {
      const err = await runJob(req({ inputUrl: `${base}/vector.svg` })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["invalid_media", false]);
      expect(err.message).toMatch(/SVG/);
    });

    it("does not mistake audio cover art for a video", async () => {
      const err = await runJob(req({ inputUrl: `${base}/cover.m4a` })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["invalid_media", false]);
    });
  });

  /* ======================================================= common / errors */

  describe("input and logo handling", () => {
    it("rejects files that are not media", async () => {
      const err = await runJob(req({ inputUrl: `${base}/junk.mp4` })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["invalid_media", false]);
    });
    it("reports a missing input as non-retryable", async () => {
      const err = await runJob(req({ inputUrl: `${base}/missing.mp4` })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["download_failed", false]);
    });
    it("rejects a tiny logo file that decodes to a huge image", async () => {
      const err = await runJob(req({ logoUrl: `${base}/huge.png` })).catch((e) => e);
      expect([err.code, err.retryable]).toEqual(["invalid_media", false]);
      expect(err.message).toMatch(/logo resolution/);
    });
    it("leaves no temp files behind", async () => {
      const count = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("workmark-")).length;
      const before = count();
      await runJob(req({ outputUrls: outs("tmp1") }));
      await runJob(req({ inputUrl: `${base}/photo.jpg`, outputUrls: outs("tmp2") }));
      await runJob(req({ inputUrl: `${base}/junk.mp4` })).catch(() => undefined);
      expect(count()).toBe(before);
    });
  });

  describe("HTTP layer", () => {
    let eb: string;
    beforeAll(async () => {
      await new Promise<void>((r) => encoderServer.listen(0, "127.0.0.1", r));
      eb = `http://127.0.0.1:${(encoderServer.address() as AddressInfo).port}`;
    });
    afterAll(() => void encoderServer.close());

    const post = (b: unknown, rawBody = false) => fetch(`${eb}/watermark`, { method: "POST", body: rawBody ? (b as string) : JSON.stringify(b) });

    it("serves /health and 404s unknown routes", async () => {
      expect(await (await fetch(`${eb}/health`)).json()).toEqual({ ok: true });
      expect((await fetch(`${eb}/nope`)).status).toBe(404);
    });
    it("returns the result with kind and content type", async () => {
      const body = await (await post(raw({ outputUrls: outs("http-ok") }))).json();
      expect(body).toMatchObject({ ok: true, kind: "video", contentType: "video/mp4", width: 640, height: 360 });
      const photo = await (await post(raw({ inputUrl: `${base}/photo.jpg`, outputUrls: outs("http-photo") }))).json();
      expect(photo).toMatchObject({ ok: true, kind: "image", contentType: "image/webp", width: 800, height: 600 });
    });
    it("rejects invalid JSON and SSRF attempts as non-retryable 400s", async () => {
      expect((await post("{nope", true)).status).toBe(400);
      const ssrf = await post(raw({ inputUrl: "http://169.254.169.254/latest/meta-data" }));
      expect(ssrf.status).toBe(400);
      expect(await ssrf.json()).toMatchObject({ ok: false, code: "bad_request", retryable: false });
      const ssrfOut = await post(raw({ outputUrls: { video: `${base}/x.mp4`, image: "http://169.254.169.254/x" } }));
      expect(ssrfOut.status).toBe(400);
    });
    it("maps job failures to the right status and retryable flag", async () => {
      const r = await post(raw({ inputUrl: `${base}/junk.mp4` }));
      expect(r.status).toBe(422);
      expect(await r.json()).toMatchObject({ code: "invalid_media", retryable: false });
    });
    it("claims the slot when a request ARRIVES, not after its body is read (slow-body race)", async () => {
      const payload = JSON.stringify(raw({ outputUrls: outs("race-a") }));
      const half = Math.floor(payload.length / 2);
      const u = new URL(`${eb}/watermark`);
      const aDone = new Promise<{ status: number }>((resolve, reject) => {
        const r = http.request(u, { method: "POST", headers: { "content-length": Buffer.byteLength(payload) } }, (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode! }));
        });
        r.on("error", reject);
        r.write(payload.slice(0, half));
        setTimeout(() => r.end(payload.slice(half)), 600);
      });
      await new Promise((r) => setTimeout(r, 200)); // A is now mid-body
      const b = await post(raw({ outputUrls: outs("race-b") }));
      expect(b.status).toBe(503);
      expect(await b.json()).toMatchObject({ code: "busy", retryable: true });
      expect((await aDone).status).toBe(200);
    });
    it("rejects a second request while one is running (503 busy, retryable)", async () => {
      const first = post(raw({ inputUrl: `${base}/slow.mp4`, outputUrls: outs("busy-a") }));
      await new Promise((r) => setTimeout(r, 300));
      const second = await post(raw({ outputUrls: outs("busy-b") }));
      expect(second.status).toBe(503);
      expect(await second.json()).toMatchObject({ code: "busy", retryable: true });
      expect((await first).status).toBe(200);
      expect((await post(raw({ outputUrls: outs("busy-c") }))).status).toBe(200); // slot released
    });
  });
});
