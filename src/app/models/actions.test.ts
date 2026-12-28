import { afterAll, beforeEach, expect, test, vi } from 'vitest'

const { fakeSession, access } = vi.hoisted(() => ({
  fakeSession: { github: { id: '1001', login: 'octocat' } as { id: string; login: string } | undefined },
  access: { enableModelAccess: vi.fn(), replaceModelAccessKey: vi.fn() },
}))

vi.mock('@/lib/session', () => ({
  getSession: async () => fakeSession,
}))

vi.mock('@/lib/model-access', async () => ({
  ...(await vi.importActual<typeof import('@/lib/model-access')>('@/lib/model-access')),
  ...access,
}))

const { pool } = await import('@/lib/db')
const { enableModelsAction, replaceModelKeyAction } = await import('./actions.ts')
const { MODEL_KEY_MESSAGES, MODELS_INELIGIBILITY_MESSAGES } = await import('./messages.ts')

const ACTIONS = [
  { name: 'enable', action: enableModelsAction, work: access.enableModelAccess },
  { name: 'replace', action: replaceModelKeyAction, work: access.replaceModelAccessKey },
]
const SIGNED_OUT = { ok: false, message: 'Please sign in with GitHub first.', reauthRequired: true }

beforeEach(async () => {
  fakeSession.github = { id: '1001', login: 'octocat' }
  for (const { work } of ACTIONS) work.mockReset().mockResolvedValue({ ok: true, key: 'sk-secret', endpoint: 'https://models.example/v1' })
  await pool.query('TRUNCATE contributors CASCADE')
  await pool.query(
    `INSERT INTO contributors (github_id, github_login, email, status, profile_completeness)
     VALUES ('1001', 'octocat', 'octocat@example.com', 'confirmed', 'ready')`,
  )
})

afterAll(async () => {
  await pool.end()
})

test.each(ACTIONS)('$name: gives the key to the signed-in contributor', async ({ action, work }) => {
  expect(await action()).toEqual({ ok: true, key: 'sk-secret', endpoint: 'https://models.example/v1' })
  expect(work.mock.calls).toEqual([['1001']])
})

test.each(ACTIONS)('$name: refuses when nobody is signed in, or the row is gone', async ({ action, work }) => {
  fakeSession.github = undefined
  expect(await action()).toEqual(SIGNED_OUT)
  expect(work).not.toHaveBeenCalled()

  fakeSession.github = { id: '1001', login: 'octocat' }
  await pool.query('TRUNCATE contributors CASCADE')
  work.mockResolvedValue({ ok: false, reason: 'not-eligible' })
  expect(await action()).toEqual(SIGNED_OUT)
})

test.each([
  ["status = 'draft'", 'not-approved'],
  ["profile_completeness = 'incomplete'", 'incomplete-profile'],
  ["alias_of_github_id = '2002', profile_completeness = 'incomplete'", 'alias'],
  ["alias_of_github_id = '2002', status = 'blocked'", 'not-approved'],
] as const)('says why it refuses: %s', async (change, reason) => {
  await pool.query("INSERT INTO contributors (github_id, github_login) VALUES ('2002', 'main')")
  await pool.query(`UPDATE contributors SET ${change} WHERE github_id = '1001'`)
  for (const { action, work } of ACTIONS) {
    work.mockResolvedValue({ ok: false, reason: 'not-eligible' })
    expect(await action()).toEqual({ ok: false, message: MODELS_INELIGIBILITY_MESSAGES[reason] })
  }
})

test.each(Object.entries(MODEL_KEY_MESSAGES))('%s has its own text', async (reason, message) => {
  for (const { action, work } of ACTIONS) {
    work.mockResolvedValue({ ok: false, reason })
    expect(await action()).toEqual({ ok: false, message })
  }
})

test.each(ACTIONS)('$name: reports an unexpected failure plainly', async ({ action, work }) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  work.mockRejectedValue(new Error('db unavailable'))
  expect(await action()).toEqual({ ok: false, message: 'Something went wrong. Please try again in a moment.' })
  expect(log).toHaveBeenCalledTimes(1)
  log.mockRestore()
})
