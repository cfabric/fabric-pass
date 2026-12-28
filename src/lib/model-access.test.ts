import { afterAll, beforeEach, expect, test, vi } from 'vitest'
import type { KeyAnswer, ModelUser } from './model-key-service.ts'

const service = vi.hoisted(() => ({
  configured: true,
  getModelUser: vi.fn(),
  requestModelKey: vi.fn(),
  replaceModelKey: vi.fn(),
  suspendModelUser: vi.fn(),
  restoreModelUser: vi.fn(),
}))

vi.mock('@/lib/model-key-service', async () => ({
  ModelKeyServiceError: (await vi.importActual<typeof import('./model-key-service.ts')>('@/lib/model-key-service')).ModelKeyServiceError,
  get MODEL_KEY_SERVICE_CONFIGURED() {
    return service.configured
  },
  getModelUser: service.getModelUser,
  requestModelKey: service.requestModelKey,
  replaceModelKey: service.replaceModelKey,
  suspendModelUser: service.suspendModelUser,
  restoreModelUser: service.restoreModelUser,
}))

const { pool } = await import('@/lib/db')
const { listAdminActions } = await import('@/lib/audit-log')
const { ModelKeyServiceError } = await import('./model-key-service.ts')
const {
  canUseModels,
  enableModelAccess,
  listModelKeysNotStopped,
  reconcileAllModelAccess,
  reconcileModelAccess,
  replaceModelAccessKey,
} = await import('./model-access.ts')

const ANN = '1001'
const EMAIL = 'ann@example.com'
const ENDPOINT = 'https://models.example/v1'
const CREATED: KeyAnswer = { status: 'created', key: 'sk-first', endpoint: ENDPOINT }
const FIRST = { ok: true, key: 'sk-first', endpoint: ENDPOINT }
const SECOND = { ok: true, key: 'sk-second', endpoint: ENDPOINT }
const USER: ModelUser = {
  status: 'active',
  endpoint: ENDPOINT,
  keyHint: null,
  keyExpiresAt: null,
  models: ['model-a'],
  requestsPerMinute: null,
  parallelRequests: null,
  tokensPerMonth: 1000,
  tokensUsed: 0,
  tokensLeft: 1000,
  updatedAt: null,
}

async function addContributor(githubId: string, login: string, email: string | null): Promise<void> {
  await pool.query(
    `INSERT INTO contributors (github_id, github_login, email, email_confirmed_at, status, profile_completeness)
     VALUES ($1, $2, $3, now(), 'confirmed', 'ready')`,
    [githubId, login, email],
  )
}

async function set(column: string, value: string | null, githubId = ANN): Promise<void> {
  await pool.query(`UPDATE contributors SET ${column} = $2 WHERE github_id = $1`, [githubId, value])
}

interface AccessRow {
  requested_at: Date | null
  enabled_at: Date | null
  replaced_at: Date | null
  suspend_requested_at: Date | null
  suspended_at: Date | null
}

async function access(githubId = ANN): Promise<AccessRow> {
  const { rows } = await pool.query<AccessRow>('SELECT * FROM model_access WHERE github_id = $1', [githubId])
  return rows[0]
}

async function later(minutes: number): Promise<void> {
  const back = ['requested_at', 'enabled_at', 'replaced_at', 'suspend_requested_at', 'suspended_at']
    .map((column) => `${column} = ${column} - make_interval(mins => $1)`)
    .join(', ')
  await pool.query(`UPDATE model_access SET ${back}`, [minutes])
}

/** Oldest first, as [action, who did it]. */
async function audit(): Promise<[string, string | undefined][]> {
  return (await listAdminActions()).reverse().map((entry) => [entry.action, entry.actorGithubLogin])
}

/** Ann, with a key she has seen. */
async function enabled(): Promise<void> {
  await enableModelAccess(ANN)
  await pool.query('TRUNCATE admin_actions')
  service.getModelUser.mockResolvedValue(USER)
  service.requestModelKey.mockResolvedValue({ status: 'exists' })
  vi.clearAllMocks()
}

function held() {
  let release = () => {}
  const until = new Promise<void>((resolve) => (release = resolve))
  return { until, release }
}

beforeEach(async () => {
  service.configured = true
  service.getModelUser.mockReset().mockResolvedValue({ status: 'unknown' })
  service.requestModelKey.mockReset().mockResolvedValue(CREATED)
  service.replaceModelKey.mockReset().mockResolvedValue({ key: 'sk-second', endpoint: ENDPOINT })
  service.suspendModelUser.mockReset().mockResolvedValue('stopped')
  service.restoreModelUser.mockReset().mockResolvedValue('restored')
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {})
  await pool.query('TRUNCATE admin_actions, model_access, contributors CASCADE')
  await addContributor(ANN, 'ann', EMAIL)
})

afterAll(async () => {
  await pool.end()
})

// --- who ---

test.each([
  ['confirmed', 'ready', true],
  ['confirmed', 'complete', true],
  ['confirmed', 'incomplete', false],
  ['revoke_pending', 'ready', true],
  ['draft', 'complete', false],
  ['blocked', 'complete', false],
  ['revoked', 'complete', false],
] as const)('a %s contributor with a(n) %s profile: %s', (status, profileCompleteness, may) => {
  expect(canUseModels({ status, profileCompleteness })).toBe(may)
  expect(canUseModels({ status, profileCompleteness, aliasOfGithubId: '5' })).toBe(false)
})

// --- Enable ---

test('gives the key once, and stores that there is one, but neither the key nor the email', async () => {
  expect(await enableModelAccess(ANN)).toEqual(FIRST)

  expect((await access()).enabled_at).toBeInstanceOf(Date)
  expect(service.requestModelKey).toHaveBeenCalledWith(ANN, EMAIL)
  expect(await audit()).toEqual([['model_key_enabled', 'ann']])
  const { rows } = await pool.query(
    `SELECT (SELECT json_agg(m) FROM model_access m) AS access, (SELECT json_agg(a) FROM admin_actions a) AS audit,
            (SELECT json_agg(c) FROM contributors c) AS contributors`,
  )
  expect(JSON.stringify(rows)).not.toContain('sk-first')
  expect(JSON.stringify(rows[0].access)).not.toContain(EMAIL)

  await enabled()
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'already-enabled' })
  expect(service.requestModelKey).not.toHaveBeenCalled()
  expect(service.replaceModelKey).not.toHaveBeenCalled()
})

test.each([
  ['status', 'draft'],
  ['profile_completeness', 'incomplete'],
  ['email_confirmed_at', null],
])('asks model-key-service nothing for somebody who may not: %s = %s', async (column, value) => {
  await set(column, value)
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'not-eligible' })
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'not-eligible' })
  expect(service.getModelUser).not.toHaveBeenCalled()
  expect(await access()).toBeUndefined()
})

test('after a lost answer: refused for 2 minutes, then a new key instead of the lost one', async () => {
  service.requestModelKey.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'answer-lost' })
  service.getModelUser.mockResolvedValue(USER) // model-key-service did make it

  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'being-made' })
  expect(service.replaceModelKey).not.toHaveBeenCalled()

  await later(3)
  expect(await enableModelAccess(ANN)).toEqual(SECOND)
  expect(service.replaceModelKey).toHaveBeenCalledWith(ANN, EMAIL)
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'already-enabled' })
})

test('a key that appears between looking and asking is left to the next attempt, which replaces it', async () => {
  service.requestModelKey.mockResolvedValue({ status: 'exists' })
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'being-made' })
  await later(3)
  service.getModelUser.mockResolvedValue(USER)
  expect(await enableModelAccess(ANN)).toEqual(SECOND)
})

test('an attempt that was overtaken by another does not show its key, which has stopped', async () => {
  const { until, release } = held()
  service.requestModelKey.mockImplementationOnce(async () => {
    await until
    return CREATED
  })
  const first = enableModelAccess(ANN)
  await vi.waitFor(() => expect(service.requestModelKey).toHaveBeenCalled())
  await later(3)
  service.getModelUser.mockResolvedValue(USER)
  expect(await enableModelAccess(ANN)).toEqual(SECOND)
  release()
  expect(await first).toEqual({ ok: false, reason: 'already-enabled' })
})

test('two tabs: one key, and the one that is shown is never replaced', async () => {
  const { until, release } = held()
  service.requestModelKey.mockImplementation(async () => {
    await until
    return CREATED
  })
  const first = enableModelAccess(ANN)
  await vi.waitFor(() => expect(service.requestModelKey).toHaveBeenCalled())
  service.getModelUser.mockResolvedValue(USER)
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'being-made' })
  release()
  expect(await first).toEqual(FIRST)
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'already-enabled' })
  expect(service.replaceModelKey).not.toHaveBeenCalled()
})

test('an attempt that surely made nothing can be repeated at once', async () => {
  service.getModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'unavailable' })
  service.requestModelKey.mockResolvedValueOnce({ status: 'limit_reached' })
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'limit-reached' })
  service.requestModelKey.mockRejectedValueOnce(new ModelKeyServiceError('refused', 403))
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'unavailable' })
  expect(await enableModelAccess(ANN)).toEqual(FIRST)
})

test('an attempt that made nothing does not forget an earlier one whose answer was lost', async () => {
  service.requestModelKey.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  await enableModelAccess(ANN)
  await later(3)
  service.getModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  await enableModelAccess(ANN)

  await set('status', 'revoked')
  expect(await reconcileModelAccess(ANN)).toBe('stopped')
})

test('suspends the key, and does not show it, when approval is taken away while it is made', async () => {
  service.requestModelKey.mockImplementationOnce(async () => {
    await set('status', 'blocked')
    return CREATED
  })
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'not-eligible' })
  expect(service.suspendModelUser).toHaveBeenCalledWith(ANN)
  expect((await access()).suspended_at).toBeInstanceOf(Date)
  expect((await access()).enabled_at).toBeNull()
})

test.each(['suspended', 'revoked'])('says stopped, not that there is a key, to somebody %s in model-key-service', async (status) => {
  await enabled()
  service.getModelUser.mockResolvedValue({ ...USER, status })
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'stopped' })
})

test('a changed email keeps the same key', async () => {
  await enabled()
  await set('email', 'ann@new.example')
  expect(await enableModelAccess(ANN)).toEqual({ ok: false, reason: 'already-enabled' })
  expect(service.getModelUser).toHaveBeenCalledWith(ANN, 'ann@new.example')
})

test('two accounts with the same email have a key each', async () => {
  await enabled()
  await addContributor('1002', 'ann-two', EMAIL)
  service.getModelUser.mockResolvedValue({ status: 'unknown' })
  service.requestModelKey.mockResolvedValue(CREATED)
  expect(await enableModelAccess('1002')).toEqual(FIRST)
  expect(service.requestModelKey).toHaveBeenCalledWith('1002', EMAIL)
})

// --- Replace ---

test('replaces the key', async () => {
  await enabled()
  expect(await replaceModelAccessKey(ANN)).toEqual(SECOND)
  expect(service.replaceModelKey).toHaveBeenCalledWith(ANN, EMAIL)
  expect(await audit()).toEqual([['model_key_replaced', 'ann']])
})

test('a failure before the old key is touched does not say that it may have stopped', async () => {
  await enabled()
  service.getModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'unavailable' })
  service.replaceModelKey.mockRejectedValueOnce(new ModelKeyServiceError('refused', 403))
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'unavailable' })
  service.replaceModelKey.mockRejectedValueOnce(new ModelKeyServiceError('suspended', 409))
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'stopped' })
})

test('replaces once in 5 minutes', async () => {
  await enabled()
  const both = await Promise.all([replaceModelAccessKey(ANN), replaceModelAccessKey(ANN)])
  expect(both).toContainEqual(SECOND)
  expect(both).toContainEqual({ ok: false, reason: 'too-soon' })
  expect(service.replaceModelKey).toHaveBeenCalledTimes(1)

  await later(4)
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'too-soon' })
  await later(2)
  expect((await replaceModelAccessKey(ANN)).ok).toBe(true)
})

test('can be tried again at once after the answer was lost', async () => {
  await enabled()
  service.replaceModelKey.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'replace-failed' })
  expect(await replaceModelAccessKey(ANN)).toEqual(SECOND)
})

test.each([
  ['suspended', 'stopped'],
  ['revoked', 'stopped'],
  ['unknown', 'not-enabled'],
])('replaces nothing for somebody %s in model-key-service', async (status, reason) => {
  await enabled()
  service.getModelUser.mockResolvedValue({ ...USER, status })
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason })
  expect(service.replaceModelKey).not.toHaveBeenCalled()
})

test('replaces nothing before Enable', async () => {
  service.getModelUser.mockResolvedValue(USER)
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'not-enabled' })
  expect(service.replaceModelKey).not.toHaveBeenCalled()
})

test('does not show the new key when approval is taken away while it is made', async () => {
  await enabled()
  service.replaceModelKey.mockImplementationOnce(async () => {
    await set('status', 'revoked')
    return { key: 'sk-second', endpoint: ENDPOINT }
  })
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'not-eligible' })
  expect(service.suspendModelUser).toHaveBeenCalledWith(ANN)
})

test('no waiting when the new key was made but not shown', async () => {
  await enabled()
  service.replaceModelKey.mockImplementationOnce(async () => {
    await set('email_confirmed_at', null)
    return { key: 'sk-second', endpoint: ENDPOINT }
  })
  expect(await replaceModelAccessKey(ANN)).toEqual({ ok: false, reason: 'not-eligible' })
  await set('email_confirmed_at', '2026-01-01')
  expect(await replaceModelAccessKey(ANN)).toEqual(SECOND)
})

// --- losing and regaining approval ---

test.each(['blocked', 'revoked', 'draft'])('suspends a %s contributor once, and restores them when confirmed again', async (status) => {
  await enabled()
  await set('status', status)
  expect(await reconcileModelAccess(ANN)).toBe('stopped')
  expect(await reconcileModelAccess(ANN)).toBe('stopped')
  await reconcileAllModelAccess()
  expect(service.suspendModelUser.mock.calls).toEqual([[ANN]])
  expect((await access()).suspended_at).toBeInstanceOf(Date)

  await set('status', 'confirmed')
  expect(await reconcileModelAccess(ANN)).toBe('restored')
  expect(await reconcileModelAccess(ANN)).toBe('none')
  await reconcileAllModelAccess()
  expect(service.restoreModelUser.mock.calls).toEqual([[ANN]])
  expect((await access()).suspended_at).toBeNull()
  expect(await audit()).toEqual([
    ['model_key_stopped', undefined],
    ['model_key_restored', undefined],
  ])
})

test.each([
  ['cleared', null, null],
  ['changed and not confirmed', 'ben@example.com', null],
  ['changed and confirmed', 'ann@new.example', '2026-01-01'],
])('suspends by GitHub id: email %s', async (_, email, confirmedAt) => {
  await enabled()
  await addContributor('1002', 'ben', 'ben@example.com')
  await set('email', email)
  await set('email_confirmed_at', confirmedAt)
  await set('status', 'revoked')
  expect(await reconcileModelAccess(ANN)).toBe('stopped')
  expect(service.suspendModelUser.mock.calls).toEqual([[ANN]])
})

test('suspends an account that became an alias', async () => {
  await enabled()
  await addContributor('1002', 'main', 'main@example.com')
  await set('alias_of_github_id', '1002')
  await reconcileAllModelAccess()
  expect(service.suspendModelUser).toHaveBeenCalledWith(ANN)
})

test.each([
  ['status', 'revoke_pending'],
  ['profile_completeness', 'incomplete'],
])('changes nothing for %s = %s', async (column, value) => {
  await enabled()
  await set(column, value)
  await reconcileAllModelAccess()
  expect(await reconcileModelAccess(ANN)).toBe('none')
  expect(service.suspendModelUser).not.toHaveBeenCalled()
  expect(service.restoreModelUser).not.toHaveBeenCalled()
})

test('a key counts as stopped only once model-key-service says that it is', async () => {
  await enabled()
  await set('status', 'revoked')
  service.suspendModelUser.mockResolvedValueOnce('accepted')
  expect(await reconcileModelAccess(ANN)).toBe('accepted')
  expect((await access()).suspended_at).toBeNull()
  expect(await listModelKeysNotStopped()).toEqual(new Set([ANN]))
  expect(await audit()).toEqual([])

  await reconcileAllModelAccess()
  expect((await access()).suspended_at).toBeInstanceOf(Date)
  expect(await listModelKeysNotStopped()).toEqual(new Set())
  expect(await audit()).toEqual([['model_key_stopped', undefined]])
})

test.each([undefined, 403, 502])('model-key-service is away at the click (%s): not stopped, and the next run does it', async (status) => {
  await enabled()
  await set('status', 'revoked')
  service.suspendModelUser.mockRejectedValueOnce(new ModelKeyServiceError('away', status))
  expect(await reconcileModelAccess(ANN)).toBe('failed')
  expect(await listModelKeysNotStopped()).toEqual(new Set([ANN]))

  await reconcileAllModelAccess()
  expect(await listModelKeysNotStopped()).toEqual(new Set())
})

test('lists only keys that should be stopped', async () => {
  await enabled()
  expect(await listModelKeysNotStopped()).toEqual(new Set())
  await addContributor('1002', 'no-key', 'c@example.com')
  await set('status', 'revoked', '1002')
  expect(await listModelKeysNotStopped()).toEqual(new Set())
})

test('takes back its own suspension after the answer was lost', async () => {
  await enabled()
  await set('status', 'revoked')
  service.suspendModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  await reconcileModelAccess(ANN)
  await set('status', 'confirmed')
  expect(await reconcileModelAccess(ANN)).toBe('restored')
  expect((await access()).suspend_requested_at).toBeNull()
})

test('a restore that fails is repeated', async () => {
  await enabled()
  await set('status', 'revoked')
  await reconcileModelAccess(ANN)
  await set('status', 'confirmed')
  service.restoreModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  expect(await reconcileModelAccess(ANN)).toBe('failed')
  await reconcileAllModelAccess()
  expect(service.restoreModelUser).toHaveBeenCalledTimes(2)
  expect((await access()).suspended_at).toBeNull()
})

test('a revoke after a restore whose answer was lost stops the key again', async () => {
  await enabled()
  await set('status', 'revoked')
  await reconcileModelAccess(ANN)
  await set('status', 'confirmed')
  service.restoreModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer')) // but it was done
  await reconcileModelAccess(ANN)
  await set('status', 'revoked')
  expect(await listModelKeysNotStopped()).toEqual(new Set([ANN]))
  expect(await reconcileModelAccess(ANN)).toBe('stopped')
  expect(service.suspendModelUser).toHaveBeenCalledTimes(2)
})

test.each([
  ['somebody whom an admin of model-key-service has suspended too', () => service.restoreModelUser.mockResolvedValueOnce('still-suspended')],
  ['a key revoked there for good', () => service.restoreModelUser.mockRejectedValueOnce(new ModelKeyServiceError('revoked', 409))],
])('does not claim to have restored %s, and has nothing left to do', async (_, answer) => {
  await enabled()
  await set('status', 'revoked')
  await reconcileModelAccess(ANN)
  await set('status', 'confirmed')
  answer()
  expect(await reconcileModelAccess(ANN)).toBe('none')
  await reconcileAllModelAccess()
  expect(service.restoreModelUser).toHaveBeenCalledTimes(1)
  expect(await audit()).toEqual([['model_key_stopped', undefined]])
})

// --- somebody model-key-service does not know ---

test('a key that was shown and is unknown there: an error once, and never "suspended"', async () => {
  await enabled()
  await set('status', 'revoked')
  service.suspendModelUser.mockResolvedValue('unknown')
  expect(await reconcileModelAccess(ANN)).toBe('none')
  expect(await access()).toMatchObject({ enabled_at: null, suspend_requested_at: null, suspended_at: null })
  await reconcileAllModelAccess()
  expect(service.suspendModelUser).toHaveBeenCalledTimes(1)
  expect(console.error).toHaveBeenCalledTimes(1)
  expect(await audit()).toEqual([])
})

test('a key that may still be under way is looked for again, quietly, and not for ever', async () => {
  service.requestModelKey.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  await enableModelAccess(ANN)
  vi.mocked(console.error).mockClear()
  await set('status', 'revoked')
  service.suspendModelUser.mockResolvedValue('unknown')
  await reconcileAllModelAccess()
  service.suspendModelUser.mockResolvedValueOnce('stopped') // it has arrived
  await reconcileAllModelAccess()
  expect((await access()).suspended_at).toBeInstanceOf(Date)

  await pool.query('UPDATE model_access SET suspended_at = NULL')
  await later(11)
  await reconcileAllModelAccess()
  await reconcileAllModelAccess()
  expect(service.suspendModelUser).toHaveBeenCalledTimes(3)
  expect(console.error).not.toHaveBeenCalled()
})

// --- several at once ---

test('approval that is lost while the key is being restored: the next run stops it', async () => {
  await enabled()
  await set('status', 'revoked')
  await reconcileModelAccess(ANN)
  await set('status', 'confirmed')

  const { until, release } = held()
  service.restoreModelUser.mockImplementationOnce(async () => {
    await until
    return 'restored'
  })
  const restore = reconcileModelAccess(ANN)
  await vi.waitFor(() => expect(service.restoreModelUser).toHaveBeenCalled())

  await set('status', 'revoked')
  // The click doesn't wait for the other run, nor does it call that stopped.
  expect(await reconcileModelAccess(ANN)).toBe('failed')
  expect(service.suspendModelUser).toHaveBeenCalledTimes(1)

  release()
  expect(await restore).toBe('restored')
  expect(await listModelKeysNotStopped()).toEqual(new Set([ANN]))
  await reconcileAllModelAccess()
  expect(service.suspendModelUser).toHaveBeenCalledTimes(2)
  expect((await access()).suspended_at).toBeInstanceOf(Date)
})

test('a database connection that is lost during the call ends the run, not the server', async () => {
  await enabled()
  await set('status', 'revoked')
  service.suspendModelUser.mockImplementationOnce(async () => {
    await pool.query(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory'
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    return 'stopped'
  })
  expect(await reconcileModelAccess(ANN)).toBe('failed')
  expect(await reconcileModelAccess(ANN)).toBe('stopped')
})

test('more people at once than there are database connections', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => String(2000 + i))
  for (const id of ids) {
    await addContributor(id, `c${id}`, null)
    await pool.query('INSERT INTO model_access (github_id, enabled_at) VALUES ($1, now())', [id])
  }
  await pool.query("UPDATE contributors SET status = 'blocked'")
  expect(new Set(await Promise.all(ids.map((id) => reconcileModelAccess(id))))).toEqual(new Set(['stopped']))
})

async function blocked(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await addContributor(`200${i}`, `c${i}`, null)
    await pool.query('INSERT INTO model_access (github_id, enabled_at) VALUES ($1, now())', [`200${i}`])
  }
  await pool.query("UPDATE contributors SET status = 'blocked'")
}

test('with an id, only that contributor', async () => {
  await blocked(3)
  await reconcileModelAccess('2001')
  expect(service.suspendModelUser.mock.calls).toEqual([['2001']])
})

test('goes on with the next person after a failure', async () => {
  await blocked(5)
  service.suspendModelUser.mockRejectedValueOnce(new ModelKeyServiceError('refused', 400))
  service.suspendModelUser.mockRejectedValueOnce(new ModelKeyServiceError('gateway away', 502))
  service.suspendModelUser.mockRejectedValueOnce(new ModelKeyServiceError('no answer'))
  await reconcileAllModelAccess()
  expect(service.suspendModelUser).toHaveBeenCalledTimes(5)
})

test('does nothing at all without the two settings', async () => {
  await enabled()
  await set('status', 'blocked')
  service.configured = false
  expect(await reconcileModelAccess(ANN)).toBe('none')
  await reconcileAllModelAccess()
  expect(service.suspendModelUser).not.toHaveBeenCalled()
})

test('never throws, not even without a database', async () => {
  const query = vi.spyOn(pool, 'query').mockRejectedValue(new Error('db away') as never)
  const connect = vi.spyOn(pool, 'connect').mockRejectedValue(new Error('db away') as never)
  expect(await reconcileModelAccess(ANN)).toBe('failed')
  await expect(reconcileAllModelAccess()).resolves.toBeUndefined()
  query.mockRestore()
  connect.mockRestore()
})
