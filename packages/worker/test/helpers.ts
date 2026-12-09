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

export function makeEnv(over: Partial<Record<string, unknown>> = {}) {
  const kv = new FakeKV();
  const r2 = new FakeR2();
  const wf = new FakeWorkflow();
  const env = {
    VIDEOS: r2,
    JOBS: kv,
    WATERMARK: wf,
    ENCODER: {},
    API_KEY,
    R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
    R2_SECRET_ACCESS_KEY: "secretsecretsecretsecretsecret",
    R2_ACCOUNT_ID: "acct123",
    R2_BUCKET_NAME: "bucket",
    ...over,
  } as unknown as Env;
  return { env, kv, r2, wf };
}

export const authHeaders = (userId = "user-1", key = API_KEY) => ({
  authorization: `Bearer ${key}`,
  "x-user-id": userId,
});
