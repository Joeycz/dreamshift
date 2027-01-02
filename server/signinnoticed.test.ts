// An agent whose sign-in command stays open (Gemini CLI, Copilot, Qwen Code) never exits 0: the fresh status check that
// finds the sign-in completes it (routes/accounts.ts noticeSignIn), once, and only for a sign-in started here.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-signin-noticed-'));
process.env.HOME = dir;
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.TASKDESK_MOBILE = '0';
delete process.env.TASKDESK_MODE;
fs.mkdirSync(process.env.TASKDESK_DATA, { recursive: true });

// The agent: signed in once the marker file is there. Its sign-in command waits until the file `end` names an exit code.
const signedIn = path.join(dir, 'signed-in');
const end = path.join(dir, 'end');
const bin = path.join(dir, 'agent.mjs');
fs.writeFileSync(
  bin,
  `#!${process.execPath}
import fs from 'node:fs';
import readline from 'node:readline';
if (!process.argv.includes('--acp') && !process.argv.includes('--experimental-acp')) {
  setInterval(() => fs.existsSync(${JSON.stringify(end)}) && process.exit(Number(fs.readFileSync(${JSON.stringify(end)}, 'utf8'))), 50);
} else {
  const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
  readline.createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    else if (m.method === 'session/new') say(fs.existsSync(${JSON.stringify(signedIn)}) ? { id: m.id, result: { sessionId: 's' } } : { id: m.id, error: { code: -32000, message: 'Authentication required' } });
    else if (m.id !== undefined) say({ id: m.id, result: {} });
  }).on('close', () => process.exit(0));
}
`,
  { mode: 0o755 },
);
process.env.TASKDESK_ACP_GEMINI_BIN = bin;

const { callApi } = await import('./tools.ts');
const { LOCAL_CTX } = await import('./ctx.ts');
const { readAuthEvents } = await import('./authevents.ts');
const store = await import('./store.ts');
const { killTerminal, terminalOutput } = await import('./terminal.ts');

const added = await callApi(LOCAL_CTX, 'POST', '/api/providers', { kind: 'acp', agent: 'gemini' });
assert.equal(added.status, 200, JSON.stringify(added.body));
const id = (added.body as { id: string }).id;
const logged = () => readAuthEvents(0, Date.now() + 1000, null).filter((e) => e.kind === 'signed_in' && e.account === id).length;
const check = async () => ((await callApi(LOCAL_CTX, 'GET', `/api/providers/${id}/status?refresh=1`)).body as { ready: boolean }).ready;
const terminals: string[] = [];
const signIn = async () => {
  const r = await callApi(LOCAL_CTX, 'POST', `/api/providers/${id}/login`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = (r.body as { terminalId: string }).terminalId;
  terminals.push(t);
  return t;
};
const exited = (t: string) => until('the sign-in command to end', () => (terminalOutput(t)?.exitCode ?? null) !== null);
/** Long enough for a wrong second entry to show. */
const settle = () => new Promise((r) => setTimeout(r, 300));
after(() => {
  for (const t of terminals) killTerminal(t);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a check that finds the agent signed in logs nothing when no sign-in was started here', async () => {
  fs.writeFileSync(signedIn, '');
  assert.equal(await check(), true);
  await settle();
  assert.equal(logged(), 0);
  fs.rmSync(signedIn);
  assert.equal(await check(), false);
});

test('the check that finds a started sign-in completes it, once, also when the command ends well later', async () => {
  // A chat that stopped at the missing sign-in goes on with the same check.
  const chat = store.createTask({ title: 'Waits for the sign-in', cwd: dir, prompt: 'x' } as Parameters<typeof store.createTask>[0]);
  store.updateTask(chat.id, { provider: id, pending: 'limit', status: 'input', limitSignedOut: true });
  const t = await signIn();
  assert.equal(await check(), false);
  assert.equal(logged(), 0);
  assert.equal(store.getTask(chat.id)?.limitSignedOut, true);
  fs.writeFileSync(signedIn, '');
  assert.equal(await check(), true);
  await until('the log entry', () => logged() === 1);
  await until('the chat goes on', () => store.getEvents(chat.id).some((e) => e.kind === 'user' && e.text.startsWith('The account is signed in again.')));
  await until('its turn ends', () => !store.getTask(chat.id)?.busy);
  assert.equal(await check(), true);
  fs.writeFileSync(end, '0');
  await exited(t);
  await settle();
  assert.equal(logged(), 1);
  fs.rmSync(end);
});

test('signing in again while signed in: a check is no proof, the end of the command is', async () => {
  const t = await signIn();
  assert.equal(await check(), true);
  await settle();
  assert.equal(logged(), 1);
  fs.writeFileSync(end, '0');
  await exited(t);
  await until('the log entry', () => logged() === 2);
  fs.rmSync(end);
});

test('a command that ended with an error after the sign-in: the next check completes it', async () => {
  fs.rmSync(signedIn);
  assert.equal(await check(), false);
  const t = await signIn();
  fs.writeFileSync(signedIn, '');
  fs.writeFileSync(end, '1');
  await exited(t);
  assert.equal(logged(), 2);
  assert.equal(await check(), true);
  await until('the log entry', () => logged() === 3);
});

test('a retry that worked completes the first try too: one entry', async () => {
  fs.rmSync(signedIn);
  assert.equal(await check(), false);
  await exited(await signIn()); // ends with the error still in `end`
  fs.rmSync(end);
  const again = await signIn();
  fs.writeFileSync(signedIn, '');
  fs.writeFileSync(end, '0');
  await exited(again);
  await until('the log entry', () => logged() === 4);
  assert.equal(await check(), true);
  await settle();
  assert.equal(logged(), 4);
  fs.rmSync(end);
});

test('signed out behind a kept status: a check says so, the next one completes the sign-in', async () => {
  await check(); // ready, kept
  fs.rmSync(signedIn);
  const t = await signIn();
  assert.equal(await check(), false);
  fs.writeFileSync(signedIn, '');
  assert.equal(await check(), true);
  await until('the log entry', () => logged() === 5);
  killTerminal(t);
  await exited(t);
  await settle();
  assert.equal(logged(), 5);
});

test('a closed terminal is no sign-in, and a later check still completes it', async () => {
  fs.rmSync(signedIn);
  assert.equal(await check(), false);
  const t = await signIn();
  killTerminal(t);
  await exited(t);
  assert.notEqual(terminalOutput(t)?.exitCode, 0);
  await settle();
  assert.equal(logged(), 5);
  fs.writeFileSync(signedIn, '');
  assert.equal(await check(), true);
  await until('the log entry', () => logged() === 6);
});
