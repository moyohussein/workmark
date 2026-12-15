import type { Env } from "../src/env";

export class FakeKV {
  store = new Map<string, string>();
  async get(key: string, type?: string) {
    const v = this.store.get(key);
    if (v === undefined) return null;
    return type === "json" ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
}

export class FakeR2 {
  objects = new Map<string, { size: number }>();
  deleted: string[] = [];
  async head(key: string) {
    return this.objects.get(key) ?? null;
  }
  async delete(key: string) {
    this.deleted.push(key);
    this.objects.delete(key);
  }
}

export interface FakeInstance {
  status: () => Promise<{ status: string; output?: unknown; error?: unknown }>;
}

export class FakeWorkflow {
  instances = new Map<string, { status: string; output?: unknown }>();
  created: { id: string; params: unknown }[] = [];
  createError?: Error;
  getError?: Error;
  async create(opts: { id: string; params: unknown }) {
    if (this.createError) throw this.createError;
    if (this.instances.has(opts.id)) throw new Error("instance.already_exists");
    this.created.push(opts);
    this.instances.set(opts.id, { status: "queued" });
    return { id: opts.id };
  }
  async get(id: string): Promise<FakeInstance> {
    if (this.getError) throw this.getError;
    const inst = this.instances.get(id);
    if (!inst) throw new Error("instance.not_found");
    return { status: async () => inst };
  }
}

export const API_KEY = "test-key-0123456789abcdef";

export class FakeRateLimiter {
  counts = new Map<string, number>();
  limitPerWindow: number;

  constructor(limitPerWindow: number = 5) {
    this.limitPerWindow = limitPerWindow;
  }

  async limit(opts: { key: string }): Promise<{ success: boolean }> {
    const count = this.counts.get(opts.key) ?? 0;
    if (count >= this.limitPerWindow) return { success: false };
    this.counts.set(opts.key, count + 1);
    return { success: true };
  }
}

export interface MakeEnvOver {
  UPLOAD_LIMIT?: number;
  COMPLETE_LIMIT?: number;
  [key: string]: unknown;
}

export function makeEnv(over: MakeEnvOver = {}) {
  const kv = new FakeKV();
  const r2 = new FakeR2();
  const wf = new FakeWorkflow();
  const rl = new FakeRateLimiter(over.UPLOAD_LIMIT ?? 5);
  const completeRl = new FakeRateLimiter(over.COMPLETE_LIMIT ?? 3);
  const env = {
    VIDEOS: r2,
    JOBS: kv,
    WATERMARK: wf,
    ENCODER: {},
    UPLOAD_RATE_LIMITER: rl,
    COMPLETE_RATE_LIMITER: completeRl,
    API_KEY,
    R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
    R2_SECRET_ACCESS_KEY: "secretsecretsecretsecretsecret",
    R2_ACCOUNT_ID: "acct123",
    R2_BUCKET_NAME: "bucket",
    ...over,
  } as unknown as Env;
  return { env, kv, r2, wf, rl, completeRl };
}

export const authHeaders = (userId = "user-1", key = API_KEY) => ({
  authorization: `Bearer ${key}`,
  "x-user-id": userId,
});
