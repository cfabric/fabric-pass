import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  getModelUser,
  replaceModelKey,
  requestModelKey,
  restoreModelUser,
  ModelKeyServiceError,
  suspendModelUser,
} from './model-key-service.ts'

const ANN = '1001'
const EMAIL = 'ann@example.com'
const PERSON = { id: 'github:1001', email: EMAIL }
const KEY = 'sk-very-secret'
const fetchMock = vi.fn<typeof fetch>()

function answer(body: unknown, status = 200): void {
  fetchMock.mockResolvedValueOnce(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
}

async function failure(call: Promise<unknown>): Promise<ModelKeyServiceError> {
  const error = await call.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ModelKeyServiceError)
  return error as ModelKeyServiceError
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test.each([
  ['/key', () => requestModelKey(ANN, EMAIL), { status: 'created', key: KEY, endpoint: 'https://models.example/v1' }, PERSON],
  ['/user', () => getModelUser(ANN, EMAIL), { status: 'unknown' }, PERSON],
  ['/user/replace-key', () => replaceModelKey(ANN, EMAIL), { status: 'replaced', key: KEY, endpoint: 'https://models.example/v1' }, PERSON],
  ['/user/suspend', () => suspendModelUser(ANN), { ok: true, stopped: true }, { id: 'github:1001' }],
  ['/user/restore', () => restoreModelUser(ANN), { ok: true }, { id: 'github:1001' }],
])('asks %s, with the secret in the header and the GitHub id in the body', async (path, call, body, sent) => {
  answer(body)

  await call()

  const [url, init] = fetchMock.mock.calls[0]
  expect(String(url)).toBe(`https://model-key-service.example/keys/v2${path}`)
  expect(init?.method).toBe('POST')
  expect(new Headers(init?.headers).get('x-keys-token')).toBe('test-model-key-service-secret')
  expect(JSON.parse(String(init?.body))).toEqual(sent)
  expect(init?.redirect).toBe('error')
})

test('reads the key', async () => {
  answer({ status: 'created', key: KEY, endpoint: 'https://models.example/v1', key_hint: 'sk-...Ab3d', key_expires_at: null })
  expect(await requestModelKey(ANN, EMAIL)).toEqual({ status: 'created', key: KEY, endpoint: 'https://models.example/v1' })
})

test('reads the key that replaced another', async () => {
  answer({ status: 'replaced', key: KEY, endpoint: 'https://models.example/v1', old_key: 'stopping' })
  expect(await replaceModelKey(ANN, EMAIL)).toEqual({ key: KEY, endpoint: 'https://models.example/v1' })
})

test.each(['exists', 'limit_reached'])('reads the answer %s', async (status) => {
  answer({ status })
  expect(await requestModelKey(ANN, EMAIL)).toEqual({ status })
})

test.each([
  [true, 'stopped'],
  [false, 'accepted'],
])('tells a key that is stopped (%s) from one that will be', async (stopped, outcome) => {
  answer({ ok: true, stopped })
  expect(await suspendModelUser(ANN)).toBe(outcome)
})

test('does not take an answer without "stopped" for a stopped key', async () => {
  answer({ ok: true })
  await failure(suspendModelUser(ANN))
})

const USER = {
  status: 'active',
  suspended: false,
  tokens_per_month: 1000,
  tokens_used: 250,
  tokens_left: 750,
  updated_at: '2026-12-22T09:15:00+00:00',
  models: ['model-a'],
  requests_per_minute: 5,
  parallel_requests: null,
  endpoint: 'https://models.example/v1',
  key_hint: 'sk-...Ab3d',
  key_expires_at: '2027-12-22T09:00:00+00:00',
}

test('reads what a user has', async () => {
  answer(USER)
  expect(await getModelUser(ANN, EMAIL)).toEqual({
    status: 'active',
    endpoint: 'https://models.example/v1',
    keyHint: 'sk-...Ab3d',
    keyExpiresAt: '2027-12-22T09:00:00+00:00',
    models: ['model-a'],
    requestsPerMinute: 5,
    parallelRequests: null,
    tokensPerMonth: 1000,
    tokensUsed: 250,
    tokensLeft: 750,
    updatedAt: '2026-12-22T09:15:00+00:00',
  })
})

test('keeps what is not known yet as null', async () => {
  answer({ ...USER, tokens_used: null, tokens_left: null, updated_at: null, key_hint: null, key_expires_at: null })
  expect(await getModelUser(ANN, EMAIL)).toMatchObject({
    tokensUsed: null,
    tokensLeft: null,
    updatedAt: null,
    keyHint: null,
    keyExpiresAt: null,
  })
})

test('reads an unknown user', async () => {
  answer({ status: 'unknown' })
  expect(await getModelUser(ANN, EMAIL)).toEqual({ status: 'unknown' })
})

test.each([400, 401, 403, 404, 409, 502])('throws with the status on HTTP %i', async (status) => {
  answer({ error: 'no' }, status)
  expect((await failure(requestModelKey(ANN, EMAIL))).status).toBe(status)
})

test.each([['no JSON', '<html>'], ['an unknown status', { status: 'new-one' }]])('throws on %s', async (_, body) => {
  answer(body)
  expect((await failure(getModelUser(ANN, EMAIL))).status).toBe(200)
})

test.each([new TypeError('fetch failed'), new DOMException('timed out', 'TimeoutError')])(
  'throws without a status when no answer comes: %s',
  async (error) => {
    fetchMock.mockRejectedValueOnce(error)
    expect((await failure(getModelUser(ANN, EMAIL))).status).toBeUndefined()
  },
)

test.each([
  [{ ok: true }, 'restored'],
  // An admin of model-key-service has suspended the user too, and that stays.
  [{ ok: true, suspended: true }, 'still-suspended'],
])('reads the answer to a restore: %o', async (body, outcome) => {
  answer(body)
  expect(await restoreModelUser(ANN)).toBe(outcome)
})

test('says so when model-key-service does not have the user', async () => {
  answer({ error: 'no such user' }, 404)
  expect(await suspendModelUser(ANN)).toBe('unknown')
  answer({ error: 'no such user' }, 404)
  expect(await restoreModelUser(ANN)).toBe('unknown')
  answer({ error: 'no' }, 409)
  expect((await failure(restoreModelUser(ANN))).status).toBe(409)
})

test.each([[{ error: 'not found' }], ['<html>404</html>'], ['']])('does not take any other 404 for an unknown user: %o', async (body) => {
  answer(body, 404)
  expect((await failure(suspendModelUser(ANN))).status).toBe(404)
  answer(body, 404)
  expect((await failure(restoreModelUser(ANN))).status).toBe(404)
})

test.each([
  ['a wrong shape', { status: 'created', key: KEY }],
  ['a broken answer', `{"status": "created", "key": "${KEY}"`],
])('never puts a key into the error: %s', async (_, body) => {
  answer(body)
  const error = await failure(requestModelKey(ANN, EMAIL))
  expect(error.cause).toBeUndefined()
  expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toContain(KEY)
})
