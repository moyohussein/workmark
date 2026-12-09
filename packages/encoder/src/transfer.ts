import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { config } from "./config.js";
import { permanent, transient } from "./errors.js";

/** Streams a URL to disk, aborting if it exceeds maxBytes. Redirects are refused. */
export async function downloadToFile(url: string, dest: string, maxBytes: number, label: string): Promise<number> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(config.transferTimeoutMs) });
  } catch {
    throw transient("download_failed", `could not fetch ${label}`);
  }
  if (!res.ok || !res.body) {
    // 403/404 mean the presigned URL is bad or the object is missing; retrying will not fix a missing object.
    if (res.status === 404) throw permanent("download_failed", `${label} not found`);
    throw transient("download_failed", `${label} download returned ${res.status}`);
  }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body.cancel();
    throw permanent("input_too_large", `${label} exceeds ${maxBytes} bytes`);
  }

  let seen = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > maxBytes) cb(permanent("input_too_large", `${label} exceeds ${maxBytes} bytes`));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), counter, fs.createWriteStream(dest));
  } catch (e) {
    fs.rmSync(dest, { force: true });
    if (e instanceof Error && e.name === "JobError") throw e;
    throw transient("download_failed", `${label} download interrupted`);
  }
  return seen;
}

/** PUTs a file with an explicit Content-Length (S3-compatible endpoints reject chunked uploads). */
export async function putFile(url: string, path: string, contentType: string): Promise<number> {
  const size = fs.statSync(path).size;
  const u = new URL(url);
  const lib = u.protocol === "https:" ? https : http;
  return new Promise<number>((resolve, reject) => {
    const req = lib.request(
      u,
      { method: "PUT", headers: { "content-length": String(size), "content-type": contentType } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) return resolve(size);
          console.error("upload rejected", { status: res.statusCode, body: Buffer.concat(chunks).toString().slice(0, 500) });
          reject(transient("upload_failed", `upload returned ${res.statusCode}`));
        });
      },
    );
    req.setTimeout(config.transferTimeoutMs, () => req.destroy(new Error("upload timed out")));
    req.on("error", () => reject(transient("upload_failed", "upload connection failed")));
    pipeline(fs.createReadStream(path), req).catch(() => reject(transient("upload_failed", "upload interrupted")));
  });
}
