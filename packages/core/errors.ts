import { Data } from 'effect'

export class InvalidInput extends Data.TaggedError('InvalidInput')<{
  readonly message: string
  readonly field: string
}> {}

export class PageRevisionConflict extends Data.TaggedError('PageRevisionConflict')<{
  readonly message: string
  readonly slug: string
  readonly expected: number
  readonly current: number
}> {}

export class TicketNotFound extends Data.TaggedError('TicketNotFound')<{
  readonly message: string
  readonly id: number
}> {}

export class DependencyNotFound extends Data.TaggedError('DependencyNotFound')<{
  readonly message: string
  readonly ticket: number
  readonly dependency: number
}> {}

export class DependencyCycle extends Data.TaggedError('DependencyCycle')<{
  readonly message: string
  readonly ticket: number
  readonly dependsOn: number
}> {}

export class TicketNotReady extends Data.TaggedError('TicketNotReady')<{
  readonly message: string
  readonly id: number
  readonly status: string
  readonly blockedBy: readonly number[]
}> {}

export class MessageNotFound extends Data.TaggedError('MessageNotFound')<{
  readonly message: string
  readonly id: number
}> {}

export class MessageTargetMismatch extends Data.TaggedError('MessageTargetMismatch')<{
  readonly message: string
  readonly id: number
  readonly target: string
  readonly actual: string
}> {}
