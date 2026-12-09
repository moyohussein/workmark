export class WorkflowEntrypoint<E = unknown, P = unknown> {
  constructor(public ctx: unknown, public env: E) {}
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  declare readonly _p?: P;
}
export class DurableObject {}
export class WorkerEntrypoint {}
