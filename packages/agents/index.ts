export {
  AgentDriverError,
  AgentLive,
  AgentService,
  acquireAgentDriver,
  startAgent,
  startAgentScoped,
  startRawDriver,
  type AgentServiceShape,
} from './service'
export { startAcpDriver } from './acp'
export { startOmpRpcDriver } from './rpc'
export { isPtyDriver, startPtyDriver, type PtyAgentDriver, type PtyDriverExtras } from './pty'
export {
  buildMcpServers,
  injectMcpJsonFile,
  injectOmpMcpConfig,
  injectProjectMcpConfig,
  toAcpMcpServers,
  type McpInjection,
  type McpServerMap,
} from './mcp'
export { loadNativePty, nativePtyAvailable, type NativeAddon, type NativePtySession } from './native'
export type { AgentCommand, AgentDriver, AgentEvent, AgentOptions, Driver, Role, Workstream } from '../shared'
