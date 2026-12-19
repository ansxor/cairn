import { Data } from 'effect'

export class WikiIOError extends Data.TaggedError('WikiIOError')<{
  readonly message: string
  readonly operation: string
  readonly path: string
  readonly cause?: unknown
}> {}

export class AssetNotFoundError extends Data.TaggedError('AssetNotFoundError')<{
  readonly message: string
  readonly assetId: string
}> {}
