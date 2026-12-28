import { z } from 'zod'
import { env } from '@/lib/env'

/**
 * IDEA-175 — the client of model-key-service, which issues the keys for
 * Constructor Models and keeps their limits. It knows a person by their GitHub
 * id, which never changes; the email goes along only for its admins to read.
 *
 * A key is in the results of requestModelKey and replaceModelKey and nowhere
 * else: not in a log, and not in an error either — a JSON.parse or zod error can quote the answer it
 * failed on, so neither is ever attached as a `cause`.
 */
export const MODEL_KEY_SERVICE_CONFIGURED = Boolean(env.MODEL_KEY_SERVICE_URL && env.MODEL_KEY_SERVICE_API_SECRET)

export class ModelKeyServiceError extends Error {
  /** `undefined`: no answer came at all. */
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'ModelKeyServiceError'
    this.status = status
  }
}

interface Person {
  id: string
  email?: string
}

const person = (githubId: string, email?: string): Person => ({ id: `github:${githubId}`, email })

async function call(path: string, who: Person, timeoutMs: number): Promise<{ status: number; text: string }> {
  if (!env.MODEL_KEY_SERVICE_URL || !env.MODEL_KEY_SERVICE_API_SECRET) {
    throw new ModelKeyServiceError('model-key-service is not configured')
  }

  try {
    const response = await fetch(new URL(`/keys/v2${path}`, env.MODEL_KEY_SERVICE_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-keys-token': env.MODEL_KEY_SERVICE_API_SECRET },
      body: JSON.stringify(who),
      // fetch would send the secret's header on to wherever a redirect points.
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: response.status, text: await response.text() }
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown error'
    throw new ModelKeyServiceError(`model-key-service ${path}: no answer (${name})`)
  }
}

function parse<T>(schema: z.ZodType<T>, path: string, { status, text }: { status: number; text: string }): T {
  if (status !== 200) throw new ModelKeyServiceError(`model-key-service ${path}: HTTP ${status}`, status)

  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new ModelKeyServiceError(`model-key-service ${path}: the answer is not JSON`, status)
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new ModelKeyServiceError(`model-key-service ${path}: an answer of an unknown shape`, status)
  return parsed.data
}

const userSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unknown') }),
  z
    .object({
      status: z.enum(['active', 'used_up', 'suspended', 'revoked']),
      endpoint: z.string(),
      key_hint: z.string().nullable(),
      key_expires_at: z.string().nullable(),
      models: z.array(z.string()),
      requests_per_minute: z.number().nullable(),
      parallel_requests: z.number().nullable(),
      tokens_per_month: z.number(),
      tokens_used: z.number().nullable(),
      tokens_left: z.number().nullable(),
      updated_at: z.string().nullable(),
    })
    .transform((user) => ({
      status: user.status,
      endpoint: user.endpoint,
      keyHint: user.key_hint,
      keyExpiresAt: user.key_expires_at,
      models: user.models,
      requestsPerMinute: user.requests_per_minute,
      parallelRequests: user.parallel_requests,
      tokensPerMonth: user.tokens_per_month,
      tokensUsed: user.tokens_used,
      tokensLeft: user.tokens_left,
      updatedAt: user.updated_at,
    })),
])

export type ModelUser = z.output<typeof userSchema>
export type KnownModelUser = Exclude<ModelUser, { status: 'unknown' }>

const given = { key: z.string().min(1), endpoint: z.string() }

const keySchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('created'), ...given }),
  z.object({ status: z.enum(['exists', 'limit_reached']) }),
])
const replacedSchema = z.object(given)
const suspendedSchema = z.object({ ok: z.literal(true), stopped: z.boolean() })
const restoredSchema = z.object({ ok: z.literal(true), suspended: z.boolean().optional() })

export type KeyAnswer = z.output<typeof keySchema>
/** A key in full, to be shown once. */
export type GivenKey = z.output<typeof replacedSchema>

/** What the person has, without the key. Never makes one. The page waits for
 * this call, so it gives up early. */
export async function getModelUser(githubId: string, email?: string): Promise<ModelUser> {
  return parse<ModelUser>(userSchema as z.ZodType<ModelUser>, '/user', await call('/user', person(githubId, email), 5_000))
}

/** Makes the person's first key. A key is in one answer only, so a lost answer
 * means a lost key: from then on it is `exists`, and only replaceModelKey helps.
 *
 * This and replaceModelKey must stay below the 100 seconds a proxy in front of
 * this app may wait: a contributor who is cut off never sees the new key. */
export async function requestModelKey(githubId: string, email?: string): Promise<KeyAnswer> {
  return parse(keySchema, '/key', await call('/key', person(githubId, email), 90_000))
}

/** Makes a new key and stops the old one. */
export async function replaceModelKey(githubId: string, email?: string): Promise<GivenKey> {
  return parse(replacedSchema, '/user/replace-key', await call('/user/replace-key', person(githubId, email), 90_000))
}

function saysNoSuchUser(text: string): boolean {
  try {
    return JSON.parse(text).error === 'no such user'
  } catch {
    return false
  }
}

/** model-key-service writes a change down and the gateway follows, so an answer
 * is quick, and an Admin's click waits for it. `null`: no such user there.
 * Any other 404 is an error. */
async function change<T>(schema: z.ZodType<T>, path: string, githubId: string): Promise<T | null> {
  const answer = await call(path, person(githubId), 10_000)
  if (answer.status === 404 && saysNoSuchUser(answer.text)) return null
  return parse(schema, path, answer)
}

/** `accepted`: the key will stop, but the gateway has not confirmed it yet.
 * Safe to repeat. */
export async function suspendModelUser(githubId: string): Promise<'stopped' | 'accepted' | 'unknown'> {
  const answer = await change(suspendedSchema, '/user/suspend', githubId)
  if (!answer) return 'unknown'
  return answer.stopped ? 'stopped' : 'accepted'
}

/** Takes back this app's own suspension. `still-suspended`: an admin of
 * model-key-service has suspended the person too, and that stays. */
export async function restoreModelUser(githubId: string): Promise<'restored' | 'still-suspended' | 'unknown'> {
  const answer = await change(restoredSchema, '/user/restore', githubId)
  if (!answer) return 'unknown'
  return answer.suspended ? 'still-suspended' : 'restored'
}
