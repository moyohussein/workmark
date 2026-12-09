import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { permanent, transient } from "./errors.js";
import { buildFfmpegArgs, buildFilterGraph } from "./ffmpeg.js";
import { probe, runFfmpeg } from "./probe.js";
import { downloadToFile, putFile } from "./transfer.js";
import type { WatermarkRequest } from "./types.js";

export interface JobResult {
  durationSec: number;
  width: number;
  height: number;
  inputBytes: number;
  outputBytes: number;
}

/** Download -> probe -> check limits -> encode -> upload. Cleans its temp dir whatever happens. */
export async function runJob(req: WatermarkRequest): Promise<JobResult> {
  const dir = fs.mkdtempSync(path.join(config.tmpRoot, "workmark-"));
  try {
    const inputPath = path.join(dir, "in.bin");
    const outputPath = path.join(dir, "out.mp4");

    const inputBytes = await downloadToFile(req.inputUrl, inputPath, req.limits.maxInputBytes, "input");

    const info = await probe(inputPath);
    if (info.durationSec > req.limits.maxDurationSec) {
      throw permanent("duration_exceeded", `video is longer than ${req.limits.maxDurationSec}s`);
    }
    if (info.width * info.height > config.maxPixels) {
      throw permanent("invalid_media", "video resolution is too large");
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

    const filterGraph = buildFilterGraph({
      info,
      options: req.options,
      hasLogo: Boolean(logoPath),
      textFile,
      fontFile: config.fontFile,
    });
    const args = buildFfmpegArgs({ inputPath, logoPath, outputPath, filterGraph, options: req.options });

    try {
      await runFfmpeg(args);
    } catch {
      throw transient("encode_failed", "encoding failed");
    }

    const outputBytes = await putFile(req.outputUrl, outputPath, "video/mp4");
    return { durationSec: info.durationSec, width: info.width, height: info.height, inputBytes, outputBytes };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
