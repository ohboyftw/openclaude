import net from 'net'

/**
 * Captured at module load time to detect if we're running under psmux.
 * Same pattern as ORIGINAL_USER_TMUX in detection.ts.
 */
// eslint-disable-next-line custom-rules/no-process-env-top-level
const PSMUX_PIPE_PATH = process.env.CLAUDE_PANE_BACKEND_SOCKET

/**
 * Checks if the CLAUDE_PANE_BACKEND_SOCKET env var is set (synchronous).
 * When set, psmux is the preferred backend — zero setup cost.
 */
export function isPsmuxPipeSet(): boolean {
  return !!PSMUX_PIPE_PATH
}

/**
 * Returns the psmux named pipe path, or null if not set.
 */
export function getPsmuxPipePath(): string | null {
  return PSMUX_PIPE_PATH || null
}

/**
 * Probes the psmux named pipe to check if the server is actually responding.
 * Connects and immediately disconnects — does not send any data.
 * Returns false if the pipe doesn't exist or connection times out.
 */
export async function isPsmuxAvailable(): Promise<boolean> {
  if (!PSMUX_PIPE_PATH) return false

  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection(PSMUX_PIPE_PATH!, () => {
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => resolve(false))
    socket.setTimeout(1000, () => {
      socket.destroy()
      resolve(false)
    })
  })
}
