// `orca plugin test .` runs this in Node.
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { homedir } from 'node:os'
import { mock } from 'node:test'
import { assert, mountWorker, test } from 'orca/testing'
import manifest from '../orca-plugin.json' with { type: 'json' }
import * as worker from './worker'
import { statusOf } from './worker'

function session(name: string, current: number, window: number | null, count: number) {
  return { sessionId: name, name, workspace: name, context: { current, window }, compactions: { count } }
}

test('the status bar shows the three fullest agents, each yellow from 70% and red from 90%, and hovering lists the ranking', () => {
  const answer = {
    hosts: [
      {
        host: 'local',
        sessions: [
          session('web-87-checkout', 720000, 1000000, 1),
          session('docs', 96000, 1000000, 0),
          session('api-142-limits', 300000, 1000000, 0)
        ]
      },
      { host: 'build-box', sessions: [session('infra-31-backups', 931000, 1000000, 3)] }
    ]
  }
  const items = statusOf(answer)
  assert.deepEqual(items.map((item) => [item.text, item.tone]), [
    ['93% infra-31', 'danger'],
    ['72% web-87', 'warning'],
    ['30% api-142', 'neutral']
  ])
  // Hovering any entry shows the same ranking, fullest first.
  assert.ok(items.every((item) => item.tooltip === items[0].tooltip))
  assert.deepEqual(items[0].tooltip.split('\n'), [
    '93% (931k)  infra-31 · build-box, 3 comp.',
    '72% (720k)  web-87, 1 comp.',
    '30% (300k)  api-142',
    '10% (96k)  docs'
  ])
  const many = { hosts: [{ host: 'local', sessions: Array.from({ length: 30 }, (_, i) => session(`agent-${i}-long-workspace-name`, 10000 * (i + 1), 1000000, i)) }] }
  assert.ok(statusOf(many)[0].tooltip.length <= 256, 'never longer than Orca shows')
  assert.equal(statusOf({ hosts: [{ host: 'local', sessions: [session('docs', 96000, 1000000, 0)] }] }).length, 1)
  assert.equal(statusOf({ hosts: [{ host: 'local', sessions: [] }] })[0].text, 'No agents')
})

test('a Hermes title stays whole in the status bar, while a workspace name still ends at its number', () => {
  const hermes = (name: string, current: number) => ({ ...session(name, current, 1000000, 0), client: 'hermes' })
  const sessions = [hermes('2026-11-14 Refactor checkout', 500000), hermes('Fix issue-42-timeout in worker', 400000), session('api-142-limits', 300000, 1000000, 0)]
  assert.deepEqual(statusOf({ hosts: [{ host: 'local', sessions }] }).map((item) => item.text), [
    '50% 2026-11-14 Refactor checkout',
    '40% Fix issue-42-timeout in worker',
    '30% api-142'
  ])
})

test('the status bar speaks the chosen language, with its own number format', () => {
  const answer = { hosts: [{ host: 'build-box', sessions: [session('infra-31-backups', 931000, 1000000, 3)] }] }
  const [item] = statusOf(answer, 'de')
  assert.equal(item.text, '93 % infra-31')
  assert.equal(item.tooltip, '93 % (931k)  infra-31 · build-box, 3 Komp.')
  assert.deepEqual(statusOf({ hosts: [{ host: 'local', sessions: [] }] }, 'zh')[0], {
    text: '无智能体',
    tone: 'neutral',
    tooltip: 'Context Meter：没有活动的智能体',
    visible: true
  })
})

test('pressing any status bar item asks Orca to show the Context Meter panel, under its own key and in this Orca', async () => {
  // Stands in for Orca's command line, which a test machine may not have.
  let plugins = [
    { pluginKey: 'acme.context-meter', status: 'running' },
    { pluginKey: 'local.context-meter', status: 'disabled' },
    { pluginKey: 'ellebam.context-meter', status: 'running' }
  ]
  let opens = true
  const opened: string[] = []
  // Each of these sends Orca's command line to a paired machine.
  const targets = ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_REMOTE_PAIRING']
  const before = targets.map((name) => process.env[name])
  for (const name of targets) process.env[name] = 'elsewhere'
  const { spawn } = childProcess
  // Only the command line in the home folder exists, as with an AppImage.
  mock.method(fs, 'existsSync', (path: string) => path.startsWith(homedir()))
  mock.method(childProcess, 'spawn', (_cli: string, args: string[], options: { env: Record<string, string> }) => {
    const line = args.join(' ')
    if (line.startsWith('plugin ')) assert.deepEqual(targets.filter((name) => name in options.env), [])
    const opening = line.startsWith('plugin open ')
    if (opening) opened.push(line)
    const answer = JSON.stringify({ ok: true, result: line === 'plugin list --json' ? { plugins } : {} })
    return spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(answer)}); process.exitCode = ${opening && !opens ? 1 : 0}`], options)
  })
  // The refresh timer would keep this test's process alive.
  mock.method(globalThis, 'setInterval', () => 0)
  syncBuiltinESMExports()
  try {
    const mounted = await mountWorker(worker)
    const pressed = [...new Set(manifest.contributes.statusBarItems.map((item) => item.command))]
    for (const id of pressed) {
      const command = manifest.contributes.commands.find((entry) => entry.id === id)
      assert.ok(command && !('action' in command), 'Orca runs a built-in action itself and never asks the worker')
      assert.equal(await mounted.command(id), undefined, 'Orca would show a returned value')
    }
    assert.deepEqual(opened, ['plugin open ellebam.context-meter --panel context-meter --json'])
    opens = false
    await assert.rejects(mounted.command(pressed[0]), /did not show/)
    plugins = plugins.slice(0, 2)
    await assert.rejects(mounted.command(pressed[0]), /did not show/)
    assert.equal(opened.length, 2, 'a copy that is not running is never opened')
    await mounted.deactivate()
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    targets.forEach((name, i) => before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i]))
  }
})
