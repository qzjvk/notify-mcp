import { spawn } from 'node:child_process'
import express from 'express'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

const PORT = Number(process.env.PORT ?? 8791)
const BIND = process.env.BIND ?? '127.0.0.1'
const SOUND_DIR = '/usr/share/sounds/freedesktop/stereo'

const SOUNDS: Record<string, string> = {
  complete: 'complete.oga',
  info: 'dialog-information.oga',
  warning: 'dialog-warning.oga',
  error: 'dialog-error.oga',
  bell: 'bell.oga',
  message: 'message-new-instant.oga',
  alarm: 'alarm-clock-elapsed.oga',
  incoming_call: 'phone-incoming-call.oga',
  device_added: 'device-added.oga',
}
const URGENCIES = ['low', 'normal', 'critical'] as const
const DIALOG_KINDS = ['info', 'warning', 'error', 'question'] as const

type RunResult = { code: number | null; stdout: string; stderr: string }

function run(command: string, args: string[], timeoutMs = 15000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
    child.stdout.on('data', (d) => (stdout += String(d)))
    child.stderr.on('data', (d) => (stderr += String(d)))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() })
    })
  })
}

const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })
const errorResult = (error: unknown) => ({
  isError: true as const,
  content: [{ type: 'text' as const, text: `Notification MCP error: ${error instanceof Error ? error.message : String(error)}` }],
})

function describeRun(tool: string, r: RunResult & Record<string, unknown>): Record<string, unknown> {
  return { ...r, tool, exitCode: r.code, stdout: r.stdout || undefined, stderr: r.stderr || undefined }
}

async function playSound(sound: keyof typeof SOUNDS, volume: number): Promise<Record<string, unknown>> {
  if (!Object.hasOwn(SOUNDS, sound)) throw new Error(`Unknown sound. Available: ${Object.keys(SOUNDS).join(', ')}`)
  if (volume < 0 || volume > 100) throw new Error('volume must be between 0 and 100')
  const file = `${SOUND_DIR}/${SOUNDS[sound]}`
  const r = await run('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'error', '-volume', String(volume), file], 20000)
  return describeRun('play_sound', r)
}

async function desktopNotify(args: {
  title: string
  message: string
  urgency?: (typeof URGENCIES)[number]
  timeoutMs?: number
  appName?: string
  category?: string
  icon?: string
}): Promise<Record<string, unknown>> {
  const argv = ['-a', args.appName ?? 'OpenCode Agent', '-u', args.urgency ?? 'normal']
  if (args.timeoutMs !== undefined) argv.push('-t', String(args.timeoutMs))
  if (args.category) argv.push('-c', args.category)
  if (args.icon) argv.push('-i', args.icon)
  argv.push(args.title, args.message)
  const r = await run('notify-send', argv)
  return describeRun('notify', { ...r, title: args.title, urgency: args.urgency ?? 'normal' })
}

async function gtkDialog(args: {
  title: string
  message: string
  kind: (typeof DIALOG_KINDS)[number]
  timeoutMs?: number
  width?: number
  height?: number
}): Promise<Record<string, unknown>> {
  if (!DIALOG_KINDS.includes(args.kind)) throw new Error(`Unknown dialog kind. Available: ${DIALOG_KINDS.join(', ')}`)
  const flag = `--${args.kind}`
  const argv = [flag, '--title', args.title, '--text', args.message, '--width', String(args.width ?? 420)]
  if (args.height !== undefined) argv.push('--height', String(args.height))
  if (args.timeoutMs !== undefined) argv.push('--timeout', String(Math.ceil(args.timeoutMs / 1000)))
  const r = await run('zenity', argv, Math.max(args.timeoutMs ?? 0, 15000) + 5000)
  const answer =
    args.kind === 'question'
      ? r.code === 0
        ? 'yes'
        : r.code === 1
          ? 'no'
          : r.code === 5
            ? 'timeout'
            : 'cancelled'
      : r.code === 0
        ? 'shown'
        : r.code === 5
          ? 'timeout'
          : 'closed'
  return describeRun('show_gtk_dialog', { ...r, kind: args.kind, answer })
}

function registerTools(server: McpServer): void {
  server.registerTool(
    'notify_types',
    {
      title: 'Notification options',
      description: 'List the notification urgencies, sounds and GTK dialog kinds this desktop supports.',
      inputSchema: {},
    },
    async () =>
      result({
        urgencies: URGENCIES,
        sounds: Object.keys(SOUNDS),
        dialogKinds: DIALOG_KINDS,
        examples: {
          desktopOnly: 'notify with urgency=critical',
          attentionGrabber: 'alert with sound=warning and dialogKind=warning',
          question: 'ask with dialogKind=question and timeoutMs=30000',
        },
      }),
  )

  server.registerTool(
    'notify',
    {
      title: 'Desktop notification bubble',
      description: 'Show a desktop notification bubble (libnotify). Use this for a quiet heads-up.',
      inputSchema: {
        title: z.string().min(1).describe('Short notification title.'),
        message: z.string().min(1).describe('Notification body text.'),
        urgency: z.enum(URGENCIES).optional().describe('low, normal or critical. Defaults to normal.'),
        timeoutMs: z.number().int().min(0).optional().describe('Milliseconds before it disappears. 0 means wait for dismissal.'),
        appName: z.string().optional().describe('Application name shown with the notification.'),
        category: z.string().optional().describe('Notification category hint.'),
        icon: z.string().optional().describe('Stock icon name or icon file path.'),
      },
    },
    async (args) => {
      try {
        return result(await desktopNotify(args))
      } catch (error) {
        return errorResult(error)
      }
    },
  )

  server.registerTool(
    'play_sound',
    {
      title: 'Play a system sound',
      description: 'Play one of the freedesktop system sounds through the current audio output.',
      inputSchema: {
        sound: z
          .enum(Object.keys(SOUNDS) as [keyof typeof SOUNDS, ...(keyof typeof SOUNDS)[]])
          .describe('Sound name. Call notify_types to list them.'),
        volume: z.number().int().min(0).max(100).optional().describe('Volume 0-100. Defaults to 70.'),
      },
    },
    async ({ sound, volume }) => {
      try {
        return result(await playSound(sound, volume ?? 70))
      } catch (error) {
        return errorResult(error)
      }
    },
  )

  server.registerTool(
    'show_gtk_dialog',
    {
      title: 'GTK dialog window',
      description: 'Open a zenity GTK window: info, warning, error, or a question with Yes/No answer.',
      inputSchema: {
        title: z.string().min(1).describe('Window title.'),
        message: z.string().min(1).describe('Text shown in the window.'),
        kind: z.enum(DIALOG_KINDS).describe('info, warning, error or question.'),
        timeoutMs: z.number().int().min(1000).optional().describe('Auto-close after this many milliseconds.'),
        width: z.number().int().min(200).max(1600).optional().describe('Window width in pixels.'),
        height: z.number().int().min(100).max(1200).optional().describe('Window height in pixels.'),
      },
    },
    async (args) => {
      try {
        return result(await gtkDialog(args))
      } catch (error) {
        return errorResult(error)
      }
    },
  )

  server.registerTool(
    'alert',
    {
      title: 'Full attention alert',
      description:
        'Tell the user something: desktop bubble + sound + GTK window in one call. Use this when the agent finishes a task or needs attention.',
      inputSchema: {
        title: z.string().min(1).describe('Short alert title.'),
        message: z.string().min(1).describe('Full message for the user.'),
        sound: z
          .enum(Object.keys(SOUNDS) as [keyof typeof SOUNDS, ...(keyof typeof SOUNDS)[]])
          .optional()
          .describe('Sound to play. Defaults to complete.'),
        volume: z.number().int().min(0).max(100).optional().describe('Volume 0-100. Defaults to 70.'),
        urgency: z.enum(URGENCIES).optional().describe('Notification urgency. Defaults to critical.'),
        dialogKind: z.enum(DIALOG_KINDS).optional().describe('GTK window kind. Defaults to info.'),
        timeoutMs: z.number().int().min(1000).optional().describe('GTK auto-close timeout in milliseconds.'),
      },
    },
    async ({ title, message, sound, volume, urgency, dialogKind, timeoutMs }) => {
      try {
        const [bubble, audio, dialog] = await Promise.all([
          desktopNotify({ title, message, urgency: urgency ?? 'critical', timeoutMs: 0 }),
          playSound(sound ?? 'complete', volume ?? 70),
          gtkDialog({ title, message, kind: dialogKind ?? 'info', timeoutMs }),
        ])
        return result({ title, bubble, audio, dialog })
      } catch (error) {
        return errorResult(error)
      }
    },
  )

  server.registerTool(
    'ask',
    {
      title: 'Ask the user a yes/no question',
      description: 'Pop a GTK Yes/No question window and return the answer. Use a timeout so it never hangs forever.',
      inputSchema: {
        title: z.string().min(1).describe('Window title.'),
        question: z.string().min(1).describe('Question text.'),
        timeoutMs: z.number().int().min(1000).optional().describe('Auto-close timeout in milliseconds. Defaults to 120000.'),
      },
    },
    async ({ title, question, timeoutMs }) => {
      try {
        const dialog = await gtkDialog({ title, message: question, kind: 'question', timeoutMs: timeoutMs ?? 120000 })
        const r = await run('notify-send', ['-a', 'OpenCode Agent', '-u', 'normal', '-t', '4000', title, question])
        return result({ ...dialog, notification: describeRun('notify', r) })
      } catch (error) {
        return errorResult(error)
      }
    },
  )
}

async function main(): Promise<void> {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '1mb' }))
  app.get('/healthz', (_req, res) => res.json({ ok: true }))

  app.post('/mcp', async (req, res) => {
    const server = new McpServer({ name: 'desktop-notify-mcp', version: '1.0.0' })
    registerTools(server)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (error) {
      console.error('MCP request failed:', error)
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null })
    } finally {
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
    }
  })
  app.get('/mcp', (_req, res) => res.status(405).json({ error: 'Use POST' }))

  app.listen(PORT, BIND, () => console.log(`Desktop notification MCP on http://${BIND}:${PORT}/mcp`))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
