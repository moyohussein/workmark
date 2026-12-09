import http from "node:http";
import { config } from "./config.js";
import { JobError } from "./errors.js";
import { runJob } from "./job.js";
import { parseRequest } from "./validate.js";

const MAX_BODY = 64 * 1024;
let busy = false;
let shuttingDown = false;

function send(res: http.ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(json) });
  res.end(json);
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new JobError("bad_request", "request body too large", false, 413));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new JobError("bad_request", "body is not valid JSON", false, 400));
      }
    });
    req.on("error", reject);
  });
}

export const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });

    if (req.method === "POST" && req.url === "/watermark") {
      if (shuttingDown || busy) throw new JobError("busy", "encoder is busy", true, 503);
      // Claim the slot synchronously, before any await, so two concurrent requests cannot both pass.
      busy = true;
      try {
        const parsed = parseRequest(await readBody(req));
        const result = await runJob(parsed);
        return send(res, 200, { ok: true, ...result });
      } finally {
        busy = false;
      }
    }
    send(res, 404, { ok: false, code: "not_found", message: "not found" });
  } catch (e) {
    if (e instanceof JobError) {
      return send(res, e.httpStatus, { ok: false, code: e.code, message: e.message, retryable: e.retryable });
    }
    console.error("unexpected error", e);
    send(res, 500, { ok: false, code: "encode_failed", message: "internal error", retryable: true });
  }
});

// Container hosts send SIGTERM before stopping; finish the running job, refuse new ones.
process.on("SIGTERM", () => {
  shuttingDown = true;
  const wait = setInterval(() => {
    if (!busy) {
      clearInterval(wait);
      server.close(() => process.exit(0));
    }
  }, 500);
});

if (process.env.VITEST === undefined) {
  server.listen(config.port, "0.0.0.0", () => console.log(`workmark-encoder listening on :${config.port}`));
}
