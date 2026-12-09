#!/usr/bin/env node
// Watermark a local file with no Cloudflare account: runs the real encoder service against a
// local storage stub (GET the input, PUT the output) so you can inspect the ffmpeg result.
//
//   npm run build
//   node examples/scripts/local-encode.mjs in.mp4 out.mp4 "ID alice 2026-01-01"
//
// Needs: ffmpeg + DejaVu fonts (same as the encoder image).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const [input, output = "watermarked.mp4", text = "ID local-test"] = process.argv.slice(2);
if (!input) {
  console.error('usage: node examples/scripts/local-encode.mjs <input.mp4> [output.mp4] [text]');
  process.exit(2);
}
if (!fs.existsSync(input)) {
  console.error(`file not found: ${input}`);
  process.exit(2);
}
const distServer = path.join(root, "packages/encoder/dist/server.js");
const external = process.env.ENCODER_URL; // e.g. http://127.0.0.1:8089 to use a running container
if (!external && !fs.existsSync(distServer)) {
  console.error("encoder is not built: run `npm run build` first");
  process.exit(2);
}

const freePort = () =>
  new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// Storage stub that stands in for R2: serves the input, accepts the presigned PUT.
let finish;
const uploaded = new Promise((resolve) => (finish = resolve));
const store = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/in.mp4") {
    const body = fs.readFileSync(input);
    res.writeHead(200, { "content-length": body.length, "content-type": "video/mp4" }).end(body);
    return;
  }
  if (req.method === "PUT" && req.url === "/out.mp4") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
      fs.writeFileSync(output, body);
      res.writeHead(200).end();
      finish(body.length);
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => store.listen(0, "127.0.0.1", r));
const storePort = store.address().port;
const encoderPort = external ? null : await freePort();

const encoder = external
  ? null
  : spawn(process.execPath, [distServer], {
      cwd: path.join(root, "packages/encoder"),
      env: {
        ...process.env,
        PORT: String(encoderPort),
        ALLOW_INSECURE_URLS: "1", // local http, not https
        ALLOWED_HOST_SUFFIXES: "127.0.0.1", // the usual SSRF guard, narrowed to our stub
      },
      stdio: ["ignore", "inherit", "inherit"],
    });
const cleanup = () => {
  encoder?.kill("SIGKILL");
  store.close();
};
process.on("exit", cleanup);

const base = external ?? `http://127.0.0.1:${encoderPort}`;
for (let i = 0; i < 50; i++) {
  try {
    if ((await fetch(`${base}/health`)).ok) break;
  } catch {
    /* not up yet */
  }
  if (encoder && encoder.exitCode !== null) throw new Error(`encoder exited with code ${encoder.exitCode}`);
  await new Promise((r) => setTimeout(r, 200));
}

console.log(`watermarking ${input} -> ${output}`);
const res = await fetch(`${base}/watermark`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    inputUrl: `http://127.0.0.1:${storePort}/in.mp4`,
    outputUrl: `http://127.0.0.1:${storePort}/out.mp4`,
    text,
    options: {
      maxHeight: null, // native resolution
      crf: 23,
      preset: "veryfast",
      logo: { position: "topRight", opacity: 0.8, scale: 0.2 },
      text: { position: "bottomCenter", opacity: 0.6, size: 0.06 },
    },
    limits: { maxInputBytes: 500 * 1024 * 1024, maxDurationSec: 120 },
  }),
});
const result = await res.json();
if (!res.ok) {
  console.error(`encoder said ${res.status}:`, result);
  process.exit(1);
}

const bytes = await Promise.race([
  uploaded,
  new Promise((_, reject) => setTimeout(() => reject(new Error("no output after 5 minutes")), 300_000)),
]);
console.log(`wrote ${output} (${(bytes / 1024 / 1024).toFixed(2)} MB)`, result);
cleanup();
process.exit(0); // the listening server and child would otherwise keep the loop alive
