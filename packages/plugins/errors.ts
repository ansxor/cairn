import { Data } from 'effect'

export class PluginSandboxError extends Data.TaggedError('PluginSandboxError')<{
  readonly message: string
  readonly kind: string
  readonly location?: { readonly line: number; readonly column: number }
  readonly cause?: unknown
}> {}

export class PluginIOError extends Data.TaggedError('PluginIOError')<{
  readonly message: string
  readonly operation: string
  readonly path: string
  readonly cause?: unknown
}> {}

export class PluginInputError extends Data.TaggedError('PluginInputError')<{
  readonly message: string
  readonly field: string
}> {}

export class HookNotFoundError extends Data.TaggedError('HookNotFoundError')<{
  readonly message: string
  readonly hookId: string
}> {}
