import { describe, expect, it } from "vitest";
import {
  buildFilterGraph, buildImageArgs, buildVideoArgs, capForHeight, fitEdge, gopFor, imageScaleFilter,
  MIN_VIDEO_KBPS, VBV_SECONDS, orientationFilters, outputDims, overlayXY, textXY, videoMaxrateKbps, videoScaleFilter,
} from "../src/ffmpeg.js";
import { classifyFormat, parseFrameRate } from "../src/probe.js";
import type { Options } from "../src/types.js";

const opts: Pick<Options, "logo" | "text"> = {
  logo: { position: "bottomRight", opacity: 0.6, scale: 0.15 },
  text: { position: "bottomCenter", opacity: 0.4, size: 0.03 },
};

describe("video sizing", () => {
  it("downscales 4K to 1080p keeping aspect ratio", () => {
    expect(outputDims({ width: 3840, height: 2160 }, 1080)).toEqual({ w: 1920, h: 1080 });
    expect(videoScaleFilter({ width: 3840, height: 2160 }, 1080)).toBe("scale=-2:1080");
  });
  it("does not upscale and forces even dimensions", () => {
    expect(outputDims({ width: 1280, height: 720 }, 1080)).toEqual({ w: 1280, h: 720 });
    expect(outputDims({ width: 1281, height: 721 }, null)).toEqual({ w: 1282, h: 722 });
    expect(videoScaleFilter({ width: 1280, height: 720 }, 1080)).toBe("scale=trunc(iw/2)*2:trunc(ih/2)*2");
  });
  it("handles portrait video", () => {
    expect(outputDims({ width: 2160, height: 3840 }, 1080)).toEqual({ w: 608, h: 1080 });
  });
});

describe("photo sizing", () => {
  it("caps the longest edge and keeps the aspect ratio", () => {
    expect(fitEdge({ width: 4000, height: 3000 }, 2048)).toEqual({ w: 2048, h: 1536 });
    expect(fitEdge({ width: 3000, height: 4000 }, 2048)).toEqual({ w: 1536, h: 2048 });
  });
  it("never upscales", () => {
    expect(fitEdge({ width: 800, height: 600 }, 2048)).toEqual({ w: 800, h: 600 });
  });
  it("never exceeds WebP's 16383px limit, even when no cap is set", () => {
    const d = fitEdge({ width: 20000, height: 10000 }, null);
    expect(d.w).toBe(16383);
    expect(d.h).toBeLessThanOrEqual(8192);
    expect(fitEdge({ width: 30000, height: 100 }, 20000).w).toBe(16383);
  });
  it("builds an explicit lanczos scale", () => {
    expect(imageScaleFilter({ w: 800, h: 600 })).toBe("scale=800:600:flags=lanczos");
  });
});

describe("orientationFilters (EXIF 1-8)", () => {
  it("maps every orientation", () => {
    expect(orientationFilters(1)).toEqual([]);
    expect(orientationFilters(2)).toEqual(["hflip"]);
    expect(orientationFilters(3)).toEqual(["hflip", "vflip"]);
    expect(orientationFilters(4)).toEqual(["vflip"]);
    expect(orientationFilters(5)).toEqual(["transpose=0"]);
    expect(orientationFilters(6)).toEqual(["transpose=1"]);
    expect(orientationFilters(7)).toEqual(["transpose=3"]);
    expect(orientationFilters(8)).toEqual(["transpose=2"]);
  });
  it("ignores out-of-range values", () => {
    expect(orientationFilters(0)).toEqual([]);
    expect(orientationFilters(9)).toEqual([]);
  });
});

describe("video bitrate budget", () => {
  it("uses a height-based cap a browser can stream", () => {
    expect(capForHeight(360)).toBe(600);
    expect(capForHeight(480)).toBe(1000);
    expect(capForHeight(720)).toBe(2500);
    expect(capForHeight(1080)).toBe(4500);
    expect(capForHeight(1440)).toBe(8000);
    expect(capForHeight(2160)).toBe(14000);
  });
  const base = { outHeight: 1080, durationSec: 60, hasAudio: true, maxBitrateKbps: null, maxOutputBytes: null };
  it("returns the cap when there is no size budget", () => {
    expect(videoMaxrateKbps(base)).toBe(4500);
    expect(videoMaxrateKbps({ ...base, outHeight: 720 })).toBe(2500);
  });
  it("honours an explicit override", () => {
    expect(videoMaxrateKbps({ ...base, maxBitrateKbps: 1500 })).toBe(1500);
  });
  it("lowers the bitrate so the whole file fits the byte budget (audio included)", () => {
    // 10 MB * 0.92 = 73,600 kbit. Audio 128 kbps * 60 s = 7,680 kbit. Video may use maxrate * (60 + 2 s of VBV).
    expect(videoMaxrateKbps({ ...base, maxOutputBytes: 10_000_000 })).toBe(1063); // (73600-7680)/62
    expect(videoMaxrateKbps({ ...base, hasAudio: false, maxOutputBytes: 10_000_000 })).toBe(1187); // 73600/62
  });
  it("leaves room for the VBV buffer, which matters most for short clips", () => {
    // 5 s clip, 400 kB budget: ignoring the buffer would allow ~588 kbps; the buffer lets the file reach
    // maxrate * (5 + 2) s, so the safe rate is much lower.
    const k = videoMaxrateKbps({ ...base, durationSec: 5, hasAudio: false, maxOutputBytes: 400_000 });
    expect(k).toBe(420); // 400000*0.92*8/1000 = 2944 kbit / 7 s
    expect(k * (5 + VBV_SECONDS) * 1000 / 8).toBeLessThan(400_000);
  });
  it("does not raise the bitrate above the cap when the budget is generous", () => {
    expect(videoMaxrateKbps({ ...base, maxOutputBytes: 500_000_000 })).toBe(4500);
  });
  it("never drops below the quality floor, even if that exceeds the budget", () => {
    expect(videoMaxrateKbps({ ...base, durationSec: 600, maxOutputBytes: 1_000_000 })).toBe(MIN_VIDEO_KBPS);
  });
});

describe("gopFor", () => {
  it("is about two seconds of frames", () => {
    expect(gopFor(30, null)).toBe(60);
    expect(gopFor(60, 30)).toBe(60);
    expect(gopFor(null, null)).toBe(60);
    expect(gopFor(24, null)).toBe(48);
  });
  it("is clamped", () => {
    expect(gopFor(5, null)).toBe(24);
    expect(gopFor(240, null)).toBe(240);
  });
});

describe("probe helpers", () => {
  it("parses frame rates", () => {
    expect(parseFrameRate("30000/1001")).toBeCloseTo(29.97, 2);
    expect(parseFrameRate("25/1")).toBe(25);
    expect(parseFrameRate("0/0")).toBeNull();
    expect(parseFrameRate(undefined)).toBeNull();
    expect(parseFrameRate("abc")).toBeNull();
  });
  it("classifies ffprobe format names", () => {
    expect(classifyFormat("image2")).toBe("image");
    expect(classifyFormat("png_pipe")).toBe("image");
    expect(classifyFormat("webp_pipe")).toBe("image");
    expect(classifyFormat("mov,mp4,m4a,3gp,3g2,mj2")).toBe("video");
    expect(classifyFormat("gif")).toBe("video"); // animated GIF becomes an MP4
    expect(classifyFormat("matroska,webm")).toBe("video");
  });
  it("rejects SVG", () => {
    expect(classifyFormat("svg_pipe")).toBe("rejected");
    expect(classifyFormat("svg")).toBe("rejected");
  });
});

describe("positions", () => {
  it("maps overlay positions", () => {
    expect(overlayXY("topLeft", 24)).toEqual({ x: "24", y: "24" });
    expect(overlayXY("bottomRight", 24)).toEqual({ x: "W-w-24", y: "H-h-24" });
    expect(overlayXY("center", 24)).toEqual({ x: "(W-w)/2", y: "(H-h)/2" });
  });
  it("maps text positions", () => {
    expect(textXY("bottomCenter", 24)).toEqual({ x: "(w-text_w)/2", y: "h-text_h-24" });
    expect(textXY("topRight", 24)).toEqual({ x: "w-text_w-24", y: "24" });
  });
});

describe("buildFilterGraph", () => {
  const base = { dims: { w: 1920, h: 1080 }, pre: [], scale: "scale=-2:1080", options: opts, fontFile: "/f.ttf" };

  it("builds logo + text graph ending in [vout]", () => {
    expect(buildFilterGraph({ ...base, hasLogo: true, textFile: "/t.txt" })).toBe(
      "[0:v]scale=-2:1080[base];" +
        "[1:v]scale=288:-1,format=rgba,colorchannelmixer=aa=0.60[logo];" +
        "[base][logo]overlay=W-w-32:H-h-32:format=auto[v1];" +
        "[v1]drawtext=fontfile=/f.ttf:textfile=/t.txt:expansion=none:fontcolor=white@0.40:fontsize=32:x=(w-text_w)/2:y=h-text_h-32" +
        ":shadowcolor=black@0.20:shadowx=1:shadowy=1[vout]",
    );
  });
  it("puts pre-filters (fps cap, orientation) before the scale", () => {
    expect(buildFilterGraph({ ...base, pre: ["fps=30"], hasLogo: false, textFile: "/t.txt" })).toMatch(/^\[0:v\]fps=30,scale=-2:1080\[base\];/);
    expect(buildFilterGraph({ ...base, pre: ["transpose=1"], hasLogo: true })).toMatch(/^\[0:v\]transpose=1,scale=-2:1080\[base\];/);
  });
  it("builds logo-only and text-only graphs", () => {
    const logo = buildFilterGraph({ ...base, hasLogo: true });
    expect(logo.endsWith("[vout]")).toBe(true);
    expect(logo).not.toContain("drawtext");
    const text = buildFilterGraph({ ...base, hasLogo: false, textFile: "/t.txt" });
    expect(text).not.toContain("[1:v]");
    expect(text).toContain("[base]drawtext");
  });
  it("always disables drawtext expansion", () => {
    expect(buildFilterGraph({ ...base, hasLogo: false, textFile: "/t.txt" })).toContain("expansion=none");
  });
  it("sizes the logo and font from the OUTPUT dimensions", () => {
    const small = buildFilterGraph({ ...base, dims: { w: 640, h: 360 }, hasLogo: true, textFile: "/t.txt" });
    expect(small).toContain("scale=96:-1"); // 640 * 0.15
    expect(small).toContain("fontsize=12"); // 360 * 0.03 = 10.8, floored to the 12px minimum
  });
  it("refuses to build an empty watermark", () => {
    expect(() => buildFilterGraph({ ...base, hasLogo: false })).toThrow();
  });
});

describe("buildVideoArgs", () => {
  const a = { inputPath: "/in", outputPath: "/out.mp4", filterGraph: "G", video: { crf: 24, preset: "veryfast" as const }, maxrateKbps: 4500, gop: 60 };
  const get = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it("produces web-friendly H.264/AAC with a peak-bitrate cap", () => {
    const args = buildVideoArgs(a);
    expect(get(args, "-c:v")).toBe("libx264");
    expect(get(args, "-profile:v")).toBe("high");
    expect(get(args, "-pix_fmt")).toBe("yuv420p");
    expect(get(args, "-crf")).toBe("24");
    expect(get(args, "-maxrate")).toBe("4500k");
    expect(get(args, "-bufsize")).toBe("9000k");
    expect(get(args, "-g")).toBe("60");
    expect(get(args, "-c:a")).toBe("aac");
    expect(get(args, "-ac")).toBe("2");
    expect(get(args, "-movflags")).toBe("+faststart");
    expect(get(args, "-map_metadata")).toBe("-1");
    expect(args.at(-1)).toBe("/out.mp4");
  });
  it("keeps autorotate for the video itself but never rotates the logo", () => {
    const args = buildVideoArgs({ ...a, logoPath: "/logo" });
    expect(args.indexOf("-noautorotate")).toBeGreaterThan(args.indexOf("/in"));
    expect(args.filter((x) => x === "-noautorotate")).toHaveLength(1);
    expect(args.filter((x) => x === "-i")).toHaveLength(2);
    expect(buildVideoArgs(a).filter((x) => x === "-i")).toHaveLength(1);
  });
});

describe("buildImageArgs", () => {
  const a = { inputPath: "/in", outputPath: "/out.webp", filterGraph: "G", image: { quality: 82 } };
  const get = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it("encodes a single lossy WebP frame with metadata stripped", () => {
    const args = buildImageArgs(a);
    expect(get(args, "-c:v")).toBe("libwebp");
    expect(get(args, "-quality")).toBe("82");
    expect(get(args, "-frames:v")).toBe("1");
    expect(get(args, "-map_metadata")).toBe("-1");
    expect(get(args, "-f")).toBe("webp");
    expect(args.at(-1)).toBe("/out.webp");
  });
  it("disables ffmpeg's autorotate BEFORE the photo input (we apply EXIF ourselves)", () => {
    const args = buildImageArgs({ ...a, logoPath: "/logo" });
    expect(args.indexOf("-noautorotate")).toBeLessThan(args.indexOf("/in"));
    expect(args.filter((x) => x === "-noautorotate")).toHaveLength(2); // photo and logo
  });
});
