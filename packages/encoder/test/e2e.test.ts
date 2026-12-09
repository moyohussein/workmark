import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runJob } from "../src/job.js";
import { probe } from "../src/probe.js";
import { server as encoderServer } from "../src/server.js";
import { JobError } from "../src/errors.js";
import { parseRequest } from "../src/validate.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const ready = hasFfmpeg && fs.existsSync(FONT);

const options = {
  maxHeight: 360,
  crf: 28,
  preset: "ultrafast",
  logo: { position: "topRight", opacity: 0.8, scale: 0.2 },
  text: { position: "bottomCenter", opacity: 0.6, size: 0.06 },
};

describe.skipIf(!ready)("end-to-end (real ffmpeg, local storage stub)", () => {
  let dir: string;
  let server: http.Server;
  let base: string;
  const store = new Map<string, Buffer>();

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wm-e2e-"));
    // 2s 1280x720 clip with audio, a PNG logo, and a non-video file.
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "in.mp4")]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:size=200x80", "-frames:v", "1", path.join(dir, "logo.png")]);
    fs.writeFileSync(path.join(dir, "junk.mp4"), "this is not a video");
    // Same clip flagged as rotated 90 degrees (a portrait phone video): displays as 720x1280.
    execFileSync("ffmpeg", ["-v", "error", "-display_rotation:v:0", "90", "-i", path.join(dir, "in.mp4"), "-c", "copy", path.join(dir, "rot.mp4")]);
    // A tiny file that decodes to a huge image (solid colour compresses to almost nothing).
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:size=5000x5000", "-frames:v", "1", path.join(dir, "huge.png")]);
    store.set("/rot.mp4", fs.readFileSync(path.join(dir, "rot.mp4")));
    store.set("/huge.png", fs.readFileSync(path.join(dir, "huge.png")));
    for (const f of ["in.mp4", "logo.png", "junk.mp4"]) store.set(`/${f}`, fs.readFileSync(path.join(dir, f)));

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
        const b = store.get(req.url!.split("?")[0]!);
        if (!b) return void res.writeHead(404).end();
        res.writeHead(200, { "content-length": b.length }).end(b);
      } else if (req.method === "PUT") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          if (!req.headers["content-length"]) return void res.writeHead(411).end();
          store.set(req.url!.split("?")[0]!, Buffer.concat(chunks));
          res.writeHead(200).end();
        });
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const req = (over: Record<string, unknown> = {}) =>
    parseRequest({
      inputUrl: `${base}/in.mp4`,
      outputUrl: `${base}/out.mp4`,
      logoUrl: `${base}/logo.png`,
      text: "ID user-42 %{localtime}",
      options,
      limits: { maxInputBytes: 50_000_000, maxDurationSec: 30 },
      ...over,
    });

  it("watermarks a clip: downscaled, H.264/yuv420p, audio kept, logo visible", async () => {
    const result = await runJob(req());
    expect(result.outputBytes).toBeGreaterThan(1000);
    const out = path.join(dir, "result.mp4");
    fs.writeFileSync(out, store.get("/out.mp4")!);
    const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", out]).toString());
    const v = info.streams.find((s: { codec_type: string }) => s.codec_type === "video");
    expect(v.codec_name).toBe("h264");
    expect(v.pix_fmt).toBe("yuv420p");
    expect(v.height).toBe(360);
    expect(v.width).toBe(640);
    expect(info.streams.some((s: { codec_type: string }) => s.codec_type === "audio")).toBe(true);
    // The logo (red) must actually be in the frame: top-right area should have a strong red component.
    const px = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-vf", "select=eq(n\\,5),crop=20:20:600:12,scale=1:1", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    expect(px[0]!).toBeGreaterThan(150);
    expect(px[1]!).toBeLessThan(120);
  });

  it("works with text only", async () => {
    await runJob(req({ logoUrl: undefined, outputUrl: `${base}/out-text.mp4` }));
    expect(store.get("/out-text.mp4")!.length).toBeGreaterThan(1000);
  });

  it("rejects inputs over the size limit without retrying", async () => {
    const err = await runJob(req({ limits: { maxInputBytes: 1000, maxDurationSec: 30 } })).catch((e) => e);
    expect(err).toBeInstanceOf(JobError);
    expect(err.code).toBe("input_too_large");
    expect(err.retryable).toBe(false);
  });

  it("rejects videos over the duration limit", async () => {
    const err = await runJob(req({ limits: { maxInputBytes: 50_000_000, maxDurationSec: 1 } })).catch((e) => e);
    expect(err.code).toBe("duration_exceeded");
    expect(err.retryable).toBe(false);
  });

  it("rejects files that are not media", async () => {
    const err = await runJob(req({ inputUrl: `${base}/junk.mp4` })).catch((e) => e);
    expect(err.code).toBe("invalid_media");
    expect(err.retryable).toBe(false);
  });

  it("reports a missing input as non-retryable", async () => {
    const err = await runJob(req({ inputUrl: `${base}/missing.mp4` })).catch((e) => e);
    expect(err.code).toBe("download_failed");
    expect(err.retryable).toBe(false);
  });

  it("enforces the size cap while streaming even when no Content-Length is sent", async () => {
    const err = await runJob(req({ inputUrl: `${base}/chunked.mp4`, limits: { maxInputBytes: 1_000_000, maxDurationSec: 30 } })).catch((e) => e);
    expect(err).toBeInstanceOf(JobError);
    expect(err.code).toBe("input_too_large");
    expect(err.retryable).toBe(false);
  });

  it("handles rotated (portrait) video: sizes the output from the DISPLAYED dimensions", async () => {
    await runJob(req({ inputUrl: `${base}/rot.mp4`, outputUrl: `${base}/out-rot.mp4`, logoUrl: undefined }));
    const out = path.join(dir, "result-rot.mp4");
    fs.writeFileSync(out, store.get("/out-rot.mp4")!);
    const v = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-select_streams", "v", out]).toString()).streams[0];
    expect(v.height).toBe(360); // displayed height 1280 downscaled to maxHeight 360
    expect(Math.abs(v.width - 202)).toBeLessThanOrEqual(2); // portrait, not 640 wide
    expect(v.width).toBeLessThan(v.height);
    expect(v.side_data_list?.some((d: { rotation?: number }) => d.rotation)).toBeFalsy(); // rotation baked in
  });

  it("probe reports displayed (rotation-corrected) dimensions", async () => {
    expect(await probe(path.join(dir, "in.mp4"))).toMatchObject({ width: 1280, height: 720 });
    expect(await probe(path.join(dir, "rot.mp4"))).toMatchObject({ width: 720, height: 1280 });
  });

  it("sizes the logo from the displayed width of a rotated video (not the coded width)", async () => {
    // Output is ~202x360 (portrait). Logo scale 0.2 of width => ~40px wide. Using the coded width
    // (1280 -> 640 after downscale) would make it ~128px wide and overflow the 202px frame.
    await runJob(req({ inputUrl: `${base}/rot.mp4`, outputUrl: `${base}/out-rot-logo.mp4`, text: undefined }));
    const out = path.join(dir, "result-rot-logo.mp4");
    fs.writeFileSync(out, store.get("/out-rot-logo.mp4")!);
    const { width: W, height: H } = await probe(out);
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-vf", "select=eq(n\\,5)", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 50_000_000 });
    // Columns (in the top-right band) where a strongly red pixel appears = the logo's horizontal extent.
    let minX = W, maxX = -1;
    for (let y = 0; y < Math.round(H * 0.12); y++) {
      for (let x = Math.round(W * 0.4); x < W; x++) {
        const i = (y * W + x) * 3;
        if (rgb[i]! > 170 && rgb[i + 1]! < 90 && rgb[i + 2]! < 90) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
      }
    }
    const logoWidth = maxX - minX + 1;
    expect(logoWidth).toBeGreaterThan(30);
    expect(logoWidth).toBeLessThan(52);
  });

  it("rejects a tiny logo file that decodes to a huge image", async () => {
    const err = await runJob(req({ logoUrl: `${base}/huge.png` })).catch((e) => e);
    expect(err.code).toBe("invalid_media");
    expect(err.retryable).toBe(false);
    expect(err.message).toMatch(/logo resolution/);
  });

  describe("HTTP layer", () => {
    let eb: string;
    beforeAll(async () => {
      await new Promise<void>((r) => encoderServer.listen(0, "127.0.0.1", r));
      eb = `http://127.0.0.1:${(encoderServer.address() as AddressInfo).port}`;
    });
    afterAll(() => void encoderServer.close());

    const body = (over: Record<string, unknown> = {}) => ({
      inputUrl: `${base}/in.mp4`, outputUrl: `${base}/out-http.mp4`, logoUrl: `${base}/logo.png`, text: "ID http",
      options, limits: { maxInputBytes: 50_000_000, maxDurationSec: 30 }, ...over,
    });
    const post = (b: unknown, raw = false) =>
      fetch(`${eb}/watermark`, { method: "POST", body: raw ? (b as string) : JSON.stringify(b) });

    it("serves /health and 404s unknown routes", async () => {
      expect(await (await fetch(`${eb}/health`)).json()).toEqual({ ok: true });
      expect((await fetch(`${eb}/nope`)).status).toBe(404);
    });
    it("rejects invalid JSON and SSRF attempts as non-retryable 400s", async () => {
      const bad = await post("{nope", true);
      expect(bad.status).toBe(400);
      const ssrf = await post(body({ inputUrl: "http://169.254.169.254/latest/meta-data" }));
      expect(ssrf.status).toBe(400);
      expect(await ssrf.json()).toMatchObject({ ok: false, code: "bad_request", retryable: false });
    });
    it("maps job failures to the right status and retryable flag", async () => {
      const r = await post(body({ inputUrl: `${base}/junk.mp4` }));
      expect(r.status).toBe(422);
      expect(await r.json()).toMatchObject({ code: "invalid_media", retryable: false });
    });
    it("claims the slot when a request ARRIVES, not after its body is read (slow-body race)", async () => {
      // Request A sends its headers and half its body, then stalls. While it is stalled, request B
      // arrives. If the slot were only claimed after A's body was read, B would be admitted too.
      const payload = JSON.stringify(body({ outputUrl: `${base}/out-race-a.mp4` }));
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
      const b = await post(body({ outputUrl: `${base}/out-race-b.mp4` }));
      expect(b.status).toBe(503);
      expect(await b.json()).toMatchObject({ code: "busy", retryable: true });
      expect((await aDone).status).toBe(200);
    });

    it("rejects a second request while one is running (503 busy, retryable)", async () => {
      const first = post(body({ inputUrl: `${base}/slow.mp4` })); // input arrives after 1.5s
      await new Promise((r) => setTimeout(r, 300));
      const second = await post(body());
      expect(second.status).toBe(503);
      expect(await second.json()).toMatchObject({ code: "busy", retryable: true });
      const firstRes = await first;
      expect(firstRes.status).toBe(200);
      // and the slot is released afterwards
      expect((await post(body({ outputUrl: `${base}/out-http2.mp4` }))).status).toBe(200);
    });
  });

  it("leaves no temp files behind", async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("workmark-")).length;
    await runJob(req({ outputUrl: `${base}/out2.mp4` }));
    await runJob(req({ inputUrl: `${base}/junk.mp4` })).catch(() => undefined);
    const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("workmark-")).length;
    expect(after).toBe(before);
  });
});
