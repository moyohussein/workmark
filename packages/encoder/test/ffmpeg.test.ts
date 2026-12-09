import { describe, expect, it } from "vitest";
import { buildFfmpegArgs, buildFilterGraph, outputDims, overlayXY, scaleFilter, textXY } from "../src/ffmpeg.js";
import type { Options } from "../src/types.js";

const opts: Options = {
  maxHeight: 1080,
  crf: 23,
  preset: "veryfast",
  logo: { position: "bottomRight", opacity: 0.6, scale: 0.15 },
  text: { position: "bottomCenter", opacity: 0.35, size: 0.03 },
};

describe("outputDims", () => {
  it("downscales 4K to 1080p keeping aspect ratio", () => {
    expect(outputDims({ width: 3840, height: 2160 }, 1080)).toEqual({ w: 1920, h: 1080 });
  });
  it("does not upscale", () => {
    expect(outputDims({ width: 1280, height: 720 }, 1080)).toEqual({ w: 1280, h: 720 });
  });
  it("keeps source size when maxHeight is null, forcing even numbers", () => {
    expect(outputDims({ width: 1281, height: 721 }, null)).toEqual({ w: 1282, h: 722 });
  });
  it("handles portrait video", () => {
    expect(outputDims({ width: 2160, height: 3840 }, 1080)).toEqual({ w: 608, h: 1080 });
  });
});

describe("scaleFilter", () => {
  it("scales by height when taller than max", () => {
    expect(scaleFilter({ width: 3840, height: 2160 }, 1080)).toBe("scale=-2:1080");
  });
  it("only evens the size otherwise", () => {
    expect(scaleFilter({ width: 1280, height: 720 }, 1080)).toBe("scale=trunc(iw/2)*2:trunc(ih/2)*2");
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
  const base = { info: { width: 3840, height: 2160 }, options: opts, fontFile: "/f.ttf" };

  it("builds logo + text graph ending in [vout]", () => {
    const g = buildFilterGraph({
      ...base,
      options: { ...opts, text: { ...opts.text, opacity: 0.4 } },
      hasLogo: true,
      textFile: "/t.txt",
    });
    expect(g).toBe(
      "[0:v]scale=-2:1080[base];" +
        "[1:v]scale=288:-1,format=rgba,colorchannelmixer=aa=0.60[logo];" +
        "[base][logo]overlay=W-w-32:H-h-32:format=auto[v1];" +
        "[v1]drawtext=fontfile=/f.ttf:textfile=/t.txt:expansion=none:fontcolor=white@0.40:fontsize=32:x=(w-text_w)/2:y=h-text_h-32" +
        ":shadowcolor=black@0.20:shadowx=1:shadowy=1[vout]",
    );
  });

  it("builds logo-only graph", () => {
    const g = buildFilterGraph({ ...base, hasLogo: true });
    expect(g.endsWith("[vout]")).toBe(true);
    expect(g).not.toContain("drawtext");
  });

  it("builds text-only graph with no second input", () => {
    const g = buildFilterGraph({ ...base, hasLogo: false, textFile: "/t.txt" });
    expect(g).not.toContain("[1:v]");
    expect(g).toContain("[base]drawtext");
    expect(g.endsWith("[vout]")).toBe(true);
  });

  it("always disables drawtext expansion", () => {
    expect(buildFilterGraph({ ...base, hasLogo: false, textFile: "/t.txt" })).toContain("expansion=none");
  });

  it("refuses to build an empty watermark", () => {
    expect(() => buildFilterGraph({ ...base, hasLogo: false })).toThrow();
  });
});

describe("buildFfmpegArgs", () => {
  it("includes logo input only when provided and never uses a shell string", () => {
    const withLogo = buildFfmpegArgs({ inputPath: "/in", logoPath: "/logo", outputPath: "/out.mp4", filterGraph: "G", options: opts });
    expect(withLogo.filter((a) => a === "-i")).toHaveLength(2);
    const noLogo = buildFfmpegArgs({ inputPath: "/in", outputPath: "/out.mp4", filterGraph: "G", options: opts });
    expect(noLogo.filter((a) => a === "-i")).toHaveLength(1);
    expect(noLogo.at(-1)).toBe("/out.mp4");
    expect(noLogo).toContain("-map_metadata");
    expect(noLogo[noLogo.indexOf("-crf") + 1]).toBe("23");
  });
});
