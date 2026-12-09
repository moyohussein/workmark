import { AwsClient } from "aws4fetch";

export interface PresignEnv {
  R2_ACCOUNT_ID: string;
  R2_BUCKET_NAME: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
}

export const r2Host = (env: Pick<PresignEnv, "R2_ACCOUNT_ID">) => `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;

/**
 * Presigned URL for one object via R2's S3-compatible API.
 * Only the host is signed (no content-type), so clients may send any Content-Type.
 */
export async function presign(env: PresignEnv, method: "GET" | "PUT", key: string, expiresSec: number): Promise<string> {
  const client = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
  });
  const url = new URL(`https://${r2Host(env)}/${env.R2_BUCKET_NAME}/${key}`);
  url.searchParams.set("X-Amz-Expires", String(expiresSec));
  const signed = await client.sign(new Request(url, { method }), { aws: { signQuery: true } });
  return signed.url;
}
