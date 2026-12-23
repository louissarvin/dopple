// Minimal types for the one bun:test file, so @types/bun's global fetch does not leak into the web app.
declare module 'bun:test' {
  type Fn = () => void | Promise<void>
  export const describe: (name: string, fn: () => void) => void
  export const test: (name: string, fn: Fn, timeout?: number) => void
  export const beforeAll: (fn: Fn) => void
  export const afterAll: (fn: Fn) => void
  export const expect: <T>(value: T) => {
    toBe: (expected: unknown) => void
    toBeDefined: () => void
  }
}
