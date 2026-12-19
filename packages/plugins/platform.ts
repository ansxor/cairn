import { BunFileSystem, BunPath } from '@effect/platform-bun'
import { Effect, FileSystem, Layer, Path } from 'effect'

export const pluginPlatformLayer = Layer.merge(BunFileSystem.layer, BunPath.layer)

export function runPluginEffect<A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Promise<A> {
  return Effect.runPromise(Effect.provide(effect, pluginPlatformLayer))
}
