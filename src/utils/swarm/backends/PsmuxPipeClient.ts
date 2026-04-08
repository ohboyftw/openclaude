import { EventEmitter } from 'events'
import net from 'net'

type PendingRequest = {
  resolve: (result: any) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class PsmuxPipeClient extends EventEmitter {
  private socket: net.Socket | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, PendingRequest>()

  /**
   * @param pipePathOrPort - Named pipe path (e.g., '\\.\pipe\psmux-backend-xxx')
   *                         or TCP port number for testing.
   * @param host - TCP host for testing. Omit for named pipe connections.
   */
  constructor(
    private pipePathOrPort: string | number,
    private host?: string,
  ) {
    super()
  }

  async connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (typeof this.pipePathOrPort === 'number') {
        this.socket = net.createConnection(
          this.pipePathOrPort,
          this.host,
          () => resolve(),
        )
      } else {
        this.socket = net.createConnection(this.pipePathOrPort, () => resolve())
      }

      this.socket.on('error', (err) => {
        this.rejectAllPending(`Pipe error: ${err.message}`)
        this.emit('disconnected', err)
        reject(err)
      })

      this.socket.on('data', (data) => this.onData(data))

      this.socket.on('close', () => {
        this.rejectAllPending('Pipe closed')
        this.emit('disconnected')
      })
    })
  }

  async request(method: string, params: any = {}, timeoutMs = 30000): Promise<any> {
    if (!this.socket) throw new Error('Not connected')

    const id = this.nextId++
    const msg = JSON.stringify({ id, method, params }) + '\n'

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Request ${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending.set(id, { resolve, reject, timer })
      this.socket!.write(msg)
    })
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.destroy()
      this.socket = null
    }
    this.rejectAllPending('Disconnected')
  }

  private onData(data: Buffer): void {
    this.buffer += data.toString('utf-8')
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() || ''

    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const msg = JSON.parse(line)
        if (msg.id !== undefined && msg.id !== null) {
          const req = this.pending.get(msg.id)
          if (req) {
            clearTimeout(req.timer)
            this.pending.delete(msg.id)
            if (msg.error) {
              req.reject(new Error(`${msg.error.message} (code ${msg.error.code})`))
            } else {
              req.resolve(msg.result)
            }
          }
        } else if (msg.method) {
          this.emit('event', msg.method, msg.params)
        }
      } catch {
        // Ignore malformed JSON lines
      }
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer)
      req.reject(new Error(reason))
    }
    this.pending.clear()
  }
}
