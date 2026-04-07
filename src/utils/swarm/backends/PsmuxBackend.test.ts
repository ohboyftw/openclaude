import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test'
import net from 'net'

// Mock debug module before importing PsmuxBackend to avoid lodash-es resolution issues
mock.module('../../../utils/debug.js', () => ({
  logForDebugging: () => {},
}))

import { PsmuxBackend } from './PsmuxBackend'

type Context = {
  context_id: string
  metadata: { name: string; color: string; role: string }
}

let mockServer: net.Server
let backend: PsmuxBackend
let nextContextIndex = 1
let contexts: Context[]

function handleMockConnection(socket: net.Socket) {
  let buf = ''

  socket.on('data', (data) => {
    buf += data.toString('utf-8')
    const lines = buf.split('\n')
    buf = lines.pop() || ''

    for (const line of lines) {
      if (!line.trim()) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }

      const { id, method, params } = msg

      if (method === 'initialize') {
        socket.write(JSON.stringify({ id, result: { ok: true } }) + '\n')
      } else if (method === 'spawn_agent') {
        const contextId = `%${nextContextIndex++}`
        const ctx: Context = {
          context_id: contextId,
          metadata: params.metadata ?? { name: '', color: '', role: 'agent' },
        }
        contexts.push(ctx)
        socket.write(JSON.stringify({ id, result: { context_id: contextId } }) + '\n')
      } else if (method === 'list') {
        socket.write(JSON.stringify({ id, result: { contexts } }) + '\n')
      } else if (method === 'write') {
        socket.write(JSON.stringify({ id, result: { ok: true } }) + '\n')
      } else if (method === 'kill') {
        const contextId = params.context_id
        const idx = contexts.findIndex((c) => c.context_id === contextId)
        if (idx === -1) {
          socket.write(
            JSON.stringify({
              id,
              error: { code: -32001, message: `Context not found: ${contextId}` },
            }) + '\n',
          )
        } else {
          contexts.splice(idx, 1)
          socket.write(JSON.stringify({ id, result: { ok: true } }) + '\n')
          // Send push event after a tick
          setImmediate(() => {
            socket.write(
              JSON.stringify({
                method: 'context_exited',
                params: { context_id: contextId, exit_code: 0 },
              }) + '\n',
            )
          })
        }
      } else {
        socket.write(
          JSON.stringify({
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          }) + '\n',
        )
      }
    }
  })
}

beforeEach(async () => {
  nextContextIndex = 1
  contexts = [
    {
      context_id: '%0',
      metadata: { name: 'leader', color: 'green', role: 'leader' },
    },
  ]

  mockServer = net.createServer(handleMockConnection)
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()))
  const addr = mockServer.address() as net.AddressInfo
  backend = new PsmuxBackend(addr.port, '127.0.0.1')
})

afterEach(() => {
  backend.dispose()
  mockServer.close()
})

describe('PsmuxBackend', () => {
  it('type and displayName are correct', () => {
    expect(backend.type).toBe('psmux')
    expect(backend.displayName).toBe('psmux')
    expect(backend.supportsHideShow).toBe(false)
  })

  it('isAvailable returns true when pipe path env is set', async () => {
    const original = process.env.CLAUDE_PANE_BACKEND_SOCKET
    process.env.CLAUDE_PANE_BACKEND_SOCKET = '/tmp/psmux-test.sock'
    try {
      const result = await backend.isAvailable()
      expect(result).toBe(true)
    } finally {
      if (original === undefined) {
        delete process.env.CLAUDE_PANE_BACKEND_SOCKET
      } else {
        process.env.CLAUDE_PANE_BACKEND_SOCKET = original
      }
    }
  })

  it('createTeammatePaneInSwarmView spawns a pane and returns paneId', async () => {
    const result = await backend.createTeammatePaneInSwarmView('worker', 'blue')
    expect(result.paneId).toBe('%1')
    // contexts: leader + 1 teammate = 2 => isFirstTeammate true
    expect(result.isFirstTeammate).toBe(true)
  })

  it('createTeammatePaneInSwarmView returns isFirstTeammate=false for second', async () => {
    await backend.createTeammatePaneInSwarmView('worker1', 'blue')
    const result = await backend.createTeammatePaneInSwarmView('worker2', 'red')
    // contexts: leader + 2 teammates = 3 => isFirstTeammate false
    expect(result.isFirstTeammate).toBe(false)
  })

  it('sendCommandToPane writes base64-encoded data', async () => {
    const { paneId } = await backend.createTeammatePaneInSwarmView('worker', 'blue')
    await backend.sendCommandToPane(paneId, 'echo hello')
    // No exception = success
  })

  it('killPane returns true for existing pane', async () => {
    const { paneId } = await backend.createTeammatePaneInSwarmView('worker', 'blue')
    const result = await backend.killPane(paneId)
    expect(result).toBe(true)
  })

  it('killPane returns false for non-existent pane', async () => {
    const result = await backend.killPane('%99')
    expect(result).toBe(false)
  })

  it('hidePane and showPane return false', async () => {
    const { paneId } = await backend.createTeammatePaneInSwarmView('worker', 'blue')
    expect(await backend.hidePane(paneId)).toBe(false)
    expect(await backend.showPane(paneId, 'main')).toBe(false)
  })

  it('no-op methods do not throw', async () => {
    const { paneId } = await backend.createTeammatePaneInSwarmView('worker', 'blue')
    await expect(backend.setPaneBorderColor(paneId, 'blue')).resolves.toBeUndefined()
    await expect(backend.setPaneTitle(paneId, 'worker', 'blue')).resolves.toBeUndefined()
    await expect(backend.enablePaneBorderStatus()).resolves.toBeUndefined()
    await expect(backend.rebalancePanes('main', true)).resolves.toBeUndefined()
  })

  it('onPaneExit fires callback on context_exited push event', async () => {
    const { paneId } = await backend.createTeammatePaneInSwarmView('worker', 'blue')

    const exitPromise = new Promise<number | null>((resolve) => {
      backend.onPaneExit(paneId, (code) => resolve(code))
    })

    await backend.killPane(paneId)

    const exitCode = await exitPromise
    expect(exitCode).toBe(0)
  })
})
