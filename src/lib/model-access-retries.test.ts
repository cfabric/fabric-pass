import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({ configured: true, run: vi.fn() }))

vi.mock('@/lib/model-key-service', () => ({
  get MODEL_KEY_SERVICE_CONFIGURED() {
    return state.configured
  },
}))
vi.mock('@/lib/model-access', () => ({ reconcileAllModelAccess: state.run }))

const MINUTE = 60_000

async function start(): Promise<void> {
  const { register } = await import('@/instrumentation')
  await register()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('NEXT_PHASE', undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.configured = true
  state.run.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  delete (globalThis as { modelAccessRetries?: unknown }).modelAccessRetries
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test('repeats every minute what is not done yet', async () => {
  await start()
  expect(state.run).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3 * MINUTE)
  expect(state.run).toHaveBeenCalledTimes(3)
})

test('starts once', async () => {
  await start()
  await start()
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(state.run).toHaveBeenCalledTimes(1)
})

test('a failed run does not end it', async () => {
  await start()
  state.run.mockRejectedValueOnce(new Error('unexpected'))
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(state.run).toHaveBeenCalledTimes(2)
})

test('a slow run is not joined by another', async () => {
  let finish = () => {}
  state.run.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
  await start()
  await vi.advanceTimersByTimeAsync(4 * MINUTE)
  expect(state.run).toHaveBeenCalledTimes(1)
  finish()
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(state.run).toHaveBeenCalledTimes(2)
})

test.each([
  ['without the two settings', () => (state.configured = false)],
  ['during a build', () => vi.stubEnv('NEXT_PHASE', 'phase-production-build')],
  ['outside the Node.js server', () => vi.stubEnv('NEXT_RUNTIME', 'edge')],
])('does not start %s', async (_, given) => {
  given()
  await start()
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(state.run).not.toHaveBeenCalled()
})
