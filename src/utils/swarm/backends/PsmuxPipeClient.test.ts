import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import net from 'net'
import { PsmuxPipeClient } from './PsmuxPipeClient'

let server: net.Server
let client: PsmuxPipeClient

beforeEach(async () => {
  server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as net.AddressInfo
  client = new PsmuxPipeClient(addr.port, '127.0.0.1')
})

afterEach(() => {
  client.disconnect()
  server.close()
})

describe('PsmuxPipeClient', () => {
  it('connects and sends a request, receives a response', async () => {
    server.on('connection', (socket) => {
      let buf = ''
      socket.on('data', (data) => {
        buf += data.toString('utf-8')
        const lines = buf.split('\n')
        buf = lines.pop() || ''
        for (const line of lines) {
          if (!line.trim()) continue
          const msg = JSON.parse(line)
          socket.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\n')
        }
      })
    })

    await client.connect()
    const result = await client.request('ping', {})
    expect(result).toEqual({ ok: true })
  })

  it('rejects on JSON-RPC error response', async () => {
    server.on('connection', (socket) => {
      let buf = ''
      socket.on('data', (data) => {
        buf += data.toString('utf-8')
        const lines = buf.split('\n')
        buf = lines.pop() || ''
        for (const line of lines) {
          if (!line.trim()) continue
          const msg = JSON.parse(line)
          socket.write(
            JSON.stringify({
              id: msg.id,
              error: { code: -32001, message: 'Pane not found' },
            }) + '\n',
          )
        }
      })
    })

    await client.connect()
    await expect(client.request('get_pane', { pane_id: '%99' })).rejects.toThrow(
      'Pane not found (code -32001)',
    )
  })

  it('times out when server does not respond', async () => {
    server.on('connection', () => {
      // Server accepts but never responds
    })

    await client.connect()
    await expect(client.request('slow_method', {}, 200)).rejects.toThrow('timed out')
  })

  it('emits push events (no id field)', async () => {
    server.on('connection', (socket) => {
      setTimeout(() => {
        socket.write(
          JSON.stringify({
            method: 'context_exited',
            params: { context_id: '%3', exit_code: 0 },
          }) + '\n',
        )
      }, 50)
    })

    await client.connect()

    const eventData = await new Promise<{ method: string; params: any }>((resolve) => {
      client.on('event', (method: string, params: any) => {
        resolve({ method, params })
      })
    })

    expect(eventData.method).toBe('context_exited')
    expect(eventData.params).toEqual({ context_id: '%3', exit_code: 0 })
  })

  it('emits disconnected on server close', async () => {
    server.on('connection', (socket) => {
      setTimeout(() => {
        socket.destroy()
      }, 50)
    })

    await client.connect()

    await new Promise<void>((resolve) => {
      client.on('disconnected', () => resolve())
    })
  })
})
