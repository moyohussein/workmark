import type { MediaKind } from "./types";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const inputKey = (id: string) => `raw/${id}`;
/** Videos are MP4, photos are WebP. The encoder writes whichever matches the uploaded file. */
export const outputKey = (id: string, kind: MediaKind) => `out/${id}.${kind === "image" ? "webp" : "mp4"}`;
export const jobKvKey = (id: string) => `job:${id}`;
