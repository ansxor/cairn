import { Context, Data, Effect, Exit, Layer, Scope } from 'effect'
import type { AgentDriver, AgentEvent, AgentOptions, Driver } from '../shared'
import { startAcpDriver } from './acp'
import { startPtyDriver } from './pty'
import { startOmpRpcDriver } from './rpc'
import { errorDetail } from './util'

export class AgentDriverError extends Data.TaggedError('AgentDriverError')<{
  readonly driver: Driver
  readonly operation: string
  readonly detail: string
  readonly cause?: unknown
}> {}

export interface AgentServiceShape {
  readonly start: (options: AgentOptions, emit: (event: AgentEvent) => void) => Effect.Effect<AgentDriver, AgentDriverError, Scope.Scope>
}

export class AgentService extends Context.Service<AgentService, AgentServiceShape>()('cairn/AgentService') {}

export async function startRawDriver(options: AgentOptions, emit: (event: AgentEvent) => void): Promise<AgentDriver> {
  switch (options.driver) {
    case 'omp-rpc':
      return startOmpRpcDriver(options, emit, 'omp-rpc')
    case 'omp-rpc-ui':
      return startOmpRpcDriver(options, emit, 'omp-rpc-ui')
    case 'acp':
      return startAcpDriver(options, emit)
    case 'pty':
      return startPtyDriver(options, emit)
  }
}

export function acquireAgentDriver(
  options: AgentOptions,
  emit: (event: AgentEvent) => void,
): Effect.Effect<AgentDriver, AgentDriverError> {
  return Effect.tryPromise({
    try: () => startRawDriver(options, emit),
    catch: (cause) => new AgentDriverError({ driver: options.driver, operation: 'start', detail: errorDetail(cause), cause }),
  })
}

/** Scoped acquisition: the driver is closed when the surrounding Effect Scope closes. */
export function startAgentScoped(
  options: AgentOptions,
  emit: (event: AgentEvent) => void,
): Effect.Effect<AgentDriver, AgentDriverError, Scope.Scope> {
  return Effect.acquireRelease(acquireAgentDriver(options, emit), driver => Effect.sync(() => driver.close()))
}

export const AgentLive = Layer.succeed(AgentService, {
  start: startAgentScoped,
})

export async function startAgent(options: AgentOptions, emit: (event: AgentEvent) => void): Promise<AgentDriver> {
  const scope = Scope.makeUnsafe()
  const acquire = AgentService.use(service => service.start(options, emit)).pipe(
    Effect.provide(AgentLive),
    Scope.provide(scope),
    Effect.onError(cause => Scope.close(scope, Exit.failCause(cause))),
  )
  const driver = await Effect.runPromise(acquire)
  return { ...driver, close: () => Effect.runSync(Scope.close(scope, Exit.void)) }
}
