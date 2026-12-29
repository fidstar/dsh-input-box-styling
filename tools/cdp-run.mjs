import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const scenarioPath = process.argv[2]
if (!scenarioPath) throw new Error('usage: node tools/cdp-run.mjs <scenario.mjs>')

const tabs = await (await fetch('http://127.0.0.1:9333/json/list')).json()
const tab = tabs.find(t => t.type === 'page' && t.url.startsWith('http://127.0.0.1:27381'))
if (!tab) throw new Error('verification page not found on CDP port 9333')

const ws = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

let nextId = 0
const pending = new Map()
const logs = []
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id) {
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(`${message.error.code}: ${message.error.message}`))
    else entry.resolve(message.result)
    return
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    logs.push({ type: 'console', level: message.params.type, text: message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ') })
  }
  if (message.method === 'Runtime.exceptionThrown') {
    logs.push({ type: 'exception', text: message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text })
  }
  if (message.method === 'Log.entryAdded') {
    logs.push({ type: 'log', level: message.params.entry.level, text: message.params.entry.text, url: message.params.entry.url })
  }
})

function send(method, params = {}) {
  const id = ++nextId
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  })
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  }
  return result.result?.value
}

async function waitFor(expression, timeout = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = await evaluate(expression)
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for: ${expression}`)
}

async function screenshot(file) {
  const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const target = path.resolve(file)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, Buffer.from(result.data, 'base64'))
  return target
}

await send('Runtime.enable')
await send('Log.enable')
await send('Page.enable')

const scenario = await import(`${pathToFileURL(path.resolve(scenarioPath)).href}?t=${Date.now()}`)
try {
  await scenario.run({ send, evaluate, waitFor, sleep, screenshot, logs })
} catch (error) {
  console.error(error)
  console.error('--- console/log ---')
  console.error(JSON.stringify(logs, null, 2))
  process.exitCode = 1
} finally {
  ws.close()
}
