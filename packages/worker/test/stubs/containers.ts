export class Container {
  enableInternet = true;
  envVars: Record<string, string> = {};
  constructor(public ctx: unknown, public env: unknown) {}
}
/** Tests replace this by setting globalThis.__getContainer. */
export function getContainer(_binding: unknown, name?: string) {
  const impl = (globalThis as { __getContainer?: (n?: string) => unknown }).__getContainer;
  if (!impl) throw new Error("test did not provide __getContainer");
  return impl(name);
}
