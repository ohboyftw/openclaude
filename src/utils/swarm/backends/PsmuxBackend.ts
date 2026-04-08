import type { AgentColorName } from '../../../tools/AgentTool/agentColorManager.js'
import { logForDebugging } from '../../../utils/debug.js'
import { PsmuxPipeClient } from './PsmuxPipeClient.js'
import { getPsmuxPipePath } from './psmuxDetection.js'
import { registerPsmuxBackend } from './registry.js'
import type { CreatePaneResult, PaneBackend, PaneId } from './types.js'

export class PsmuxBackend implements PaneBackend {
  readonly type = 'psmux' as const
  readonly displayName = 'psmux'
  readonly supportsHideShow = false

  private client: PsmuxPipeClient | null = null
  private exitCallbacks = new Map<string, (code: number | null) => void>()

  /**
   * @param testPort - TCP port for testing (bypasses named pipe)
   * @param testHost - TCP host for testing
   */
  constructor(
    private testPort?: number,
    private testHost?: string,
  ) {}

  async isAvailable(): Promise<boolean> {
    return !!process.env.CLAUDE_PANE_BACKEND_SOCKET || this.testPort !== undefined
  }

  async isRunningInside(): Promise<boolean> {
    return !!process.env.CLAUDE_PANE_BACKEND_SOCKET || this.testPort !== undefined
  }

  async createTeammatePaneInSwarmView(
    name: string,
    color: AgentColorName,
  ): Promise<CreatePaneResult> {
    const client = await this.getClient()
    const result = await client.request('spawn_agent', {
      command: [],
      metadata: { name, color, role: 'agent' },
      split_direction: 'horizontal',
      wait_ready: true,
      ready_timeout_ms: 10000,
      env: { CLAUDE_CODE_NO_FLICKER: '1' },
    })
    const listResult = await client.request('list')
    const isFirstTeammate = listResult.contexts.length <= 2
    logForDebugging(
      `[PsmuxBackend] Spawned pane ${result.context_id} for ${name} (first=${isFirstTeammate})`,
    )
    return { paneId: result.context_id, isFirstTeammate }
  }

  async sendCommandToPane(paneId: PaneId, command: string, _useExternalSession?: boolean): Promise<void> {
    const client = await this.getClient()
    const data = Buffer.from(command + '\r').toString('base64')
    await client.request('write', { context_id: paneId, data })
  }

  async setPaneBorderColor(_paneId: PaneId, _color: AgentColorName, _useExternalSession?: boolean): Promise<void> {
    // Color set via metadata at spawn time
  }

  async setPaneTitle(_paneId: PaneId, _name: string, _color: AgentColorName, _useExternalSession?: boolean): Promise<void> {
    // Title set via metadata at spawn time
  }

  async enablePaneBorderStatus(_windowTarget?: string, _useExternalSession?: boolean): Promise<void> {
    // psmux enables pane-border-status globally via config
  }

  async rebalancePanes(_windowTarget: string, _hasLeader: boolean): Promise<void> {
    // psmux auto-layouts on split
  }

  async killPane(paneId: PaneId, _useExternalSession?: boolean): Promise<boolean> {
    const client = await this.getClient()
    try {
      await client.request('kill', { context_id: paneId, grace_ms: 5000 })
      return true
    } catch {
      return false
    }
  }

  async hidePane(_paneId: PaneId, _useExternalSession?: boolean): Promise<boolean> {
    return false
  }

  async showPane(_paneId: PaneId, _targetWindowOrPane: string, _useExternalSession?: boolean): Promise<boolean> {
    return false
  }

  onPaneExit(paneId: PaneId, callback: (exitCode: number | null) => void): void {
    this.exitCallbacks.set(paneId, callback)
  }

  dispose(): void {
    if (this.client) {
      this.client.disconnect()
      this.client = null
    }
  }

  private async getClient(): Promise<PsmuxPipeClient> {
    if (this.client) return this.client

    let client: PsmuxPipeClient
    if (this.testPort !== undefined) {
      client = new PsmuxPipeClient(this.testPort, this.testHost)
    } else {
      const pipePath = getPsmuxPipePath()
      if (!pipePath) throw new Error('CLAUDE_PANE_BACKEND_SOCKET not set')
      client = new PsmuxPipeClient(pipePath)
    }

    await client.connect()
    await client.request('initialize', {
      protocol_version: '1.0',
      capabilities: ['spawn', 'capture', 'write', 'run_shell'],
    })

    client.on('event', (method: string, params: any) => {
      if (method === 'context_exited') {
        logForDebugging(`[PsmuxBackend] context_exited: ${params.context_id} (code=${params.exit_code})`)
        const cb = this.exitCallbacks.get(params.context_id)
        if (cb) {
          cb(params.exit_code ?? null)
          this.exitCallbacks.delete(params.context_id)
        }
      }
    })

    client.on('disconnected', () => {
      logForDebugging('[PsmuxBackend] Pipe disconnected')
      this.client = null
    })

    this.client = client
    return client
  }
}

// Self-register with the backend registry (same pattern as TmuxBackend/ITermBackend)
registerPsmuxBackend(PsmuxBackend)
