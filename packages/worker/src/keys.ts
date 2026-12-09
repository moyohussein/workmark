export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const inputKey = (id: string) => `raw/${id}`;
export const outputKey = (id: string) => `out/${id}.mp4`;
export const jobKvKey = (id: string) => `job:${id}`;
