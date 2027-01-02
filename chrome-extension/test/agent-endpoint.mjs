// Test only (autofill-live.mjs): an agent's way into the person's Chrome on a test instance that runs without the agent
// browser (TASKDESK_DEMO, TASKDESK_BROWSER off). Loaded into the instance with `node --import` when AFL_AGENT_PORT is
// set; never part of the service. It opens a WebSocket on 127.0.0.1:<AFL_AGENT_PORT> and hands each connection to
// server/chromebridge.ts `attachBridgeClient`, exactly as a task's browser_mac client is attached, so the live run can
// drive a tab the way an agent does (Target.createTarget, attachToTarget over the extension's chrome.debugger) and
// check that AutoFill gives that tab nothing.
import { WebSocketServer } from 'ws'

const port = Number(process.env.AFL_AGENT_PORT || 0)
if (port) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port })
  wss.on('connection', async (ws) => {
    const cb = await import(new URL('../../server/chromebridge.ts', import.meta.url).href)
    const { listPeople } = await import(new URL('../../server/people.ts', import.meta.url).href)
    // The person whose Chrome is connected (the instance has one).
    const person = [null, ...listPeople().map((p) => p.id)].find((p) => cb.chromeBridgeStatus(p).connected) ?? null
    cb.attachBridgeClient(person, ws, { label: 'Test agent' })
  })
  wss.on('error', (e) => console.error('[afl-agent]', e.message))
}
