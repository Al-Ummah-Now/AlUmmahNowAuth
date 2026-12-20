/** The one part of node:async_hooks used (packages/tenancy/src/context.ts): the Workers types don't declare it. */
declare module 'node:async_hooks' {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, callback: () => R): R;
    getStore(): T | undefined;
  }
}
