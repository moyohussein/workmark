import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { permanent, transient } from "./errors.js";
import {
  buildFilterGraph,
  buildImageArgs,
  buildVideoArgs,
  fitEdge,
  gopFor,
  imageScaleFilter,
  orientationFilters,
  outputDims,
  videoMaxrateKbps,
  videoScaleFilter,
} from "./ffmpeg.js";
import { probe, runFfmpeg } from "./probe.js";
import { downloadToFile, putFile } from "./transfer.js";
import type { MediaKind, WatermarkRequest } from "./types.js";

export interface JobResult {
  kind: MediaKind;
  contentType: string;
  /** Size of the OUTPUT. */
  width: number;
  height: number;
  /** Video only. */
  durationSec?: number;
  inputBytes: number;
  outputBytes: number;
}

/** Download -> probe -> check limits -> encode -> upload. Cleans its temp dir whatever happens. */
export async function runJob(req: WatermarkRequest): Promise<JobResult> {
  const dir = fs.mkdtempSync(path.join(config.tmpRoot, "workmark-"));
  try {
    const inputPath = path.join(dir, "in.bin");
    const inputBytes = await downloadToFile(req.inputUrl, inputPath, req.limits.maxInputBytes, "input");

    const info = await probe(inputPath);
    if (info.kind === "image") {
      if (inputBytes > req.limits.maxImageBytes) {
        throw permanent("input_too_large", `photo exceeds ${req.limits.maxImageBytes} bytes`);
      }
    } else if (info.durationSec > req.limits.maxDurationSec) {
      throw permanent("duration_exceeded", `video is longer than ${req.limits.maxDurationSec}s`);
    }
    if (info.width * info.height > config.maxPixels) {
      throw permanent("invalid_media", "resolution is too large");
    }

    let logoPath: string | undefined;
    if (req.logoUrl) {
      logoPath = path.join(dir, "logo.bin");
      await downloadToFile(req.logoUrl, logoPath, config.maxLogoBytes, "logo");
      // Make sure the logo is a decodable image before handing it to the main encode.
      let logoInfo;
      try {
        logoInfo = await probe(logoPath, { requireDuration: false });
      } catch {
        throw permanent("invalid_media", "logo is not a valid image");
      }
      if (logoInfo.width * logoInfo.height > config.maxLogoPixels) {
        throw permanent("invalid_media", "logo resolution is too large");
      }
    }

    let textFile: string | undefined;
    if (req.text) {
      textFile = path.join(dir, "text.txt");
      fs.writeFileSync(textFile, req.text, "utf8");
    }

    const graphBase = { options: req.options, hasLogo: Boolean(logoPath), textFile, fontFile: config.fontFile };
    const t0 = Date.now();

    if (info.kind === "image") {
      const dims = fitEdge(info, req.options.image.maxEdge);
      const filterGraph = buildFilterGraph({
        ...graphBase,
        dims,
        pre: orientationFilters(info.orientation),
        scale: imageScaleFilter(dims),
      });
      const outputPath = path.join(dir, "out.webp");
      await encode(buildImageArgs({ inputPath, logoPath, outputPath, filterGraph, image: req.options.image }));
      const outputBytes = await putFile(req.outputUrls.image, outputPath, "image/webp");
      console.log("image done", { ms: Date.now() - t0, inputBytes, outputBytes, w: dims.w, h: dims.h });
      return { kind: "image", contentType: "image/webp", width: dims.w, height: dims.h, inputBytes, outputBytes };
    }

    const v = req.options.video;
    const dims = outputDims(info, v.maxHeight);
    const capFps = v.maxFps !== null && info.fps !== null && info.fps > v.maxFps + 0.5;
    const maxrateKbps = videoMaxrateKbps({
      outHeight: dims.h,
      durationSec: info.durationSec,
      hasAudio: info.hasAudio,
      maxBitrateKbps: v.maxBitrateKbps,
      maxOutputBytes: v.maxOutputBytes,
    });
    const filterGraph = buildFilterGraph({
      ...graphBase,
      dims,
      pre: capFps ? [`fps=${v.maxFps}`] : [],
      scale: videoScaleFilter(info, v.maxHeight),
    });
    const outputPath = path.join(dir, "out.mp4");
    await encode(
      buildVideoArgs({
        inputPath,
        logoPath,
        outputPath,
        filterGraph,
        video: v,
        maxrateKbps,
        gop: gopFor(info.fps, v.maxFps),
      }),
    );
    const outputBytes = await putFile(req.outputUrls.video, outputPath, "video/mp4");
    if (v.maxOutputBytes && outputBytes > v.maxOutputBytes * 1.25) {
      // Delivered anyway (failing would be worse), but make it visible: usually a very long or noisy clip.
      console.warn("output exceeds the size budget", { outputBytes, budget: v.maxOutputBytes, maxrateKbps });
    }
    console.log("video done", { ms: Date.now() - t0, inputBytes, outputBytes, w: dims.w, h: dims.h, maxrateKbps });
    return {
      kind: "video",
      contentType: "video/mp4",
      width: dims.w,
      height: dims.h,
      durationSec: info.durationSec,
      inputBytes,
      outputBytes,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function encode(args: string[]): Promise<void> {
  try {
    await runFfmpeg(args);
  } catch {
    throw transient("encode_failed", "encoding failed");
  }
}
