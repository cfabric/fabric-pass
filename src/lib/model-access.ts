import type { PoolClient } from 'pg'
import { apiKeyIneligibility, type ApiKeyIneligibility } from '@/lib/api-keys'
import { logAdminAction } from '@/lib/audit-log'
import { findByGithubId, type Contributor } from '@/lib/contributors'
import { pool } from '@/lib/db'
import {
  type GivenKey,
  getModelUser,
  replaceModelKey,
  requestModelKey,
  restoreModelUser,
  MODEL_KEY_SERVICE_CONFIGURED,
  ModelKeyServiceError,
  suspendModelUser,
} from '@/lib/model-key-service'

/**
 * IDEA-175 — who may use Constructor Models: whoever may hold a Pass API key
 * (api-keys.ts), except through an alias account: the person has their main
 * account for that, and must not get a second key.
 */
export type ModelsIneligibility = ApiKeyIneligibility | 'alias'
type Applicant = Pick<Contributor, 'status' | 'profileCompleteness' | 'aliasOfGithubId'>

export function modelsIneligibility(contributor: Applicant): ModelsIneligibility | null {
  const ineligibility = apiKeyIneligibility(contributor)
  if (ineligibility === 'not-approved') return ineligibility
  // Before "complete your profile", which would not help an alias.
  return contributor.aliasOfGithubId ? 'alias' : ineligibility
}

export function canUseModels(contributor: Applicant): boolean {
  return modelsIneligibility(contributor) === null
}

export type ModelKeyFailure =
  | 'not-eligible'
  | 'already-enabled'
  | 'being-made'
  | 'answer-lost'
  | 'not-enabled'
  | 'too-soon'
  | 'stopped'
  | 'limit-reached'
  | 'replace-failed'
  | 'unavailable'

export type ModelKeyResult = ({ ok: true } & GivenKey) | { ok: false; reason: ModelKeyFailure }

const refuse = (reason: ModelKeyFailure): ModelKeyResult => ({ ok: false, reason })

/** The email of a contributor who may be given a key, `null` for anybody else.
 * The confirmation is looked at here too: profile_completeness follows it only
 * a moment later. */
async function eligibleEmail(githubId: string): Promise<string | null> {
  const contributor = await findByGithubId(githubId)
  return contributor?.email && contributor.emailConfirmedAt && canUseModels(contributor) ? contributor.email : null
}

/** Whether a key was shown to them. */
export async function hasModelKey(githubId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    'SELECT 1 FROM model_access WHERE github_id = $1 AND enabled_at IS NOT NULL',
    [githubId],
  )
  return Boolean(rowCount)
}

/** A refusal (HTTP 4xx) has changed nothing. After anything else the work may
 * have been done, or may still be going on. */
function changedNothing(error: ModelKeyServiceError): boolean {
  return error.status !== undefined && error.status >= 400 && error.status < 500
}

/** Turns a failure of model-key-service into a result; any other error is the
 * caller's. */
async function orRefuse(
  what: string,
  reason: (error: ModelKeyServiceError) => ModelKeyFailure,
  work: () => Promise<ModelKeyResult>,
): Promise<ModelKeyResult> {
  try {
    return await work()
  } catch (error) {
    if (!(error instanceof ModelKeyServiceError)) throw error
    console.error(`${what} failed: ${error.message}`)
    return refuse(reason(error))
  }
}

/** The last check before a key is shown. Making it can take a minute, and
 * approval may be gone by now: then the key is suspended and nobody sees it. */
async function mayBeShown(githubId: string): Promise<boolean> {
  await reconcileModelAccess(githubId)
  return (await eligibleEmail(githubId)) !== null
}

/**
 * The first key. It is shown only from the answer that made it, so a key whose
 * answer was lost is replaced by a new one. That must never happen to a key
 * which another tab is just about to show: hence one attempt at a time, none
 * for 2 minutes after a lost answer, and an attempt that was overtaken even so
 * shows nothing.
 */
export async function enableModelAccess(githubId: string): Promise<ModelKeyResult> {
  const email = await eligibleEmail(githubId)
  if (!email) return refuse('not-eligible')

  // One statement, so that of two requests at the same time only one passes.
  await pool.query('INSERT INTO model_access (github_id) VALUES ($1) ON CONFLICT DO NOTHING', [githubId])
  const { rows } = await pool.query<{ previous: string | null; mine: string; shown: boolean }>(
    `UPDATE model_access m SET requested_at = now()
       FROM (SELECT * FROM model_access WHERE github_id = $1 FOR UPDATE) old
      WHERE m.github_id = old.github_id
        AND (old.requested_at IS NULL OR old.requested_at < now() - interval '2 minutes')
      RETURNING old.requested_at::text AS previous, m.requested_at::text AS mine, old.enabled_at IS NOT NULL AS shown`,
    [githubId],
  )
  if (!rows[0]) return refuse('being-made')
  const { previous, mine, shown } = rows[0]

  let asked = false
  const result = await orRefuse(
    `enableModelAccess(${githubId})`,
    (error) => {
      if (asked && !changedNothing(error)) return 'answer-lost'
      asked = false
      return error.status === 409 ? 'stopped' : 'unavailable'
    },
    async () => {
      const user = await getModelUser(githubId, email)
      if (user.status === 'suspended' || user.status === 'revoked') return refuse('stopped')
      if (user.status !== 'unknown' && shown) return refuse('already-enabled')

      asked = true
      let given: GivenKey
      if (user.status === 'unknown') {
        const answer = await requestModelKey(githubId, email)
        if (answer.status !== 'created') {
          asked = answer.status !== 'limit_reached'
          // `exists`: an earlier request has just come through after all. The
          // next attempt replaces that key; now it could take too long for the
          // browser.
          return refuse(asked ? 'being-made' : 'limit-reached')
        }
        given = answer
      } else {
        given = await replaceModelKey(githubId, email)
      }
      await logAdminAction({ actorGithubId: githubId, action: 'model_key_enabled', targetGithubId: githubId })

      if (!(await mayBeShown(githubId))) return refuse('not-eligible')
      const { rowCount } = await pool.query(
        `UPDATE model_access SET enabled_at = now(), requested_at = NULL
          WHERE github_id = $1 AND requested_at = $2::timestamptz`,
        [githubId, mine],
      )
      return rowCount ? { ok: true, key: given.key, endpoint: given.endpoint } : refuse('already-enabled')
    },
  )
  if (!asked) {
    // Nothing was made: no waiting then.
    await pool.query(
      'UPDATE model_access SET requested_at = $2::timestamptz WHERE github_id = $1 AND requested_at = $3::timestamptz',
      [githubId, previous, mine],
    )
  }
  return result
}

/** A new key; the old one stops working. At most once in 5 minutes. */
export async function replaceModelAccessKey(githubId: string): Promise<ModelKeyResult> {
  const what = `replaceModelAccessKey(${githubId})`
  return orRefuse(what, () => 'unavailable', async () => {
    const email = await eligibleEmail(githubId)
    if (!email) return refuse('not-eligible')
    if (!(await hasModelKey(githubId))) return refuse('not-enabled')

    const user = await getModelUser(githubId, email)
    if (user.status === 'unknown') return refuse('not-enabled')
    if (user.status === 'suspended' || user.status === 'revoked') return refuse('stopped')

    // One statement, so that of two requests at the same time only one passes.
    const { rows } = await pool.query<{ previous: Date | null }>(
      `UPDATE model_access m SET replaced_at = now()
         FROM (SELECT github_id, replaced_at FROM model_access WHERE github_id = $1 FOR UPDATE) old
        WHERE m.github_id = old.github_id
          AND (old.replaced_at IS NULL OR old.replaced_at < now() - interval '5 minutes')
        RETURNING old.replaced_at AS previous`,
      [githubId],
    )
    if (!rows[0]) return refuse('too-soon')

    const reason = (error: ModelKeyServiceError): ModelKeyFailure => {
      if (!changedNothing(error)) return 'replace-failed' // the old key may be gone
      return error.status === 409 ? 'stopped' : 'unavailable'
    }
    return orRefuse(what, reason, async () => {
      let shown = false
      try {
        const given = await replaceModelKey(githubId, email)
        await logAdminAction({ actorGithubId: githubId, action: 'model_key_replaced', targetGithubId: githubId })
        shown = await mayBeShown(githubId)
        return shown ? { ok: true, ...given } : refuse('not-eligible')
      } finally {
        // No new key was shown: no waiting then.
        if (!shown) {
          await pool.query('UPDATE model_access SET replaced_at = $2 WHERE github_id = $1', [githubId, rows[0].previous])
        }
      }
    })
  })
}

// --- losing and regaining approval ---

/** What became of a contributor's key when their approval changed. `none`:
 * there was nothing to do. `accepted`: it will stop, but that isn't confirmed
 * yet. `failed`: not done; the next run repeats it. */
export type ModelKeyOutcome = 'none' | 'stopped' | 'accepted' | 'restored' | 'failed'

interface AccessRow {
  githubId: string
  /** The person's key may work. An incomplete profile alone takes nothing
   * away: it closes the page until it is complete, but a typo in a company
   * name should not stop anybody's work. */
  may: boolean
  /** A key was shown to them. */
  shown: boolean
  /** A key exists, or may exist: see migrations/044_model_access.sql. */
  hasKey: boolean
  /** This app has asked for the suspension, and may have to take it back. */
  asked: boolean
  stopped: boolean
}

async function readAccess(db: Pick<PoolClient, 'query'>, githubId?: string): Promise<AccessRow[]> {
  const { rows } = await db.query<Omit<AccessRow, 'may'> & Applicant>(
    `SELECT m.github_id AS "githubId", c.status, c.profile_completeness AS "profileCompleteness",
            c.alias_of_github_id AS "aliasOfGithubId", m.enabled_at IS NOT NULL AS shown,
            (m.enabled_at IS NOT NULL OR m.requested_at IS NOT NULL) AS "hasKey",
            m.suspend_requested_at IS NOT NULL AS asked, m.suspended_at IS NOT NULL AS stopped
       FROM model_access m JOIN contributors c USING (github_id)
      WHERE $1::bigint IS NULL OR m.github_id = $1
      ORDER BY m.github_id`,
    [githubId ?? null],
  )
  return rows.map(({ githubId: id, shown, hasKey, asked, stopped, ...applicant }) => {
    const ineligibility = modelsIneligibility(applicant)
    const may = ineligibility === null || ineligibility === 'incomplete-profile'
    return { githubId: id, may, shown, hasKey, asked, stopped }
  })
}

type Step = 'suspend' | 'restore' | null

function nextStep({ may, hasKey, asked, stopped }: AccessRow): Step {
  if (may) return asked ? 'restore' : null
  return hasKey && !stopped ? 'suspend' : null
}

/** For the Members page: who may not have a key, but has one that isn't
 * confirmed as stopped. */
export async function listModelKeysNotStopped(): Promise<Set<string>> {
  return new Set((await readAccess(pool)).filter((row) => nextStep(row) === 'suspend').map((row) => row.githubId))
}

async function suspend(db: PoolClient, { githubId, shown }: AccessRow): Promise<ModelKeyOutcome> {
  // First, so that a suspension whose answer is lost is taken back later too.
  await db.query(
    'UPDATE model_access SET suspend_requested_at = COALESCE(suspend_requested_at, now()) WHERE github_id = $1',
    [githubId],
  )
  const answer = await suspendModelUser(githubId)
  if (answer === 'unknown') return forget(db, githubId, shown)
  if (answer === 'accepted') return 'accepted'
  await db.query('UPDATE model_access SET suspended_at = now() WHERE github_id = $1', [githubId])
  return 'stopped'
}

async function restore(db: PoolClient, { githubId, shown }: AccessRow): Promise<ModelKeyOutcome> {
  // Written first, in case the answer is lost.
  await db.query('UPDATE model_access SET suspended_at = NULL WHERE github_id = $1', [githubId])
  let answer: Awaited<ReturnType<typeof restoreModelUser>> | 'revoked'
  try {
    answer = await restoreModelUser(githubId)
  } catch (error) {
    // Revoked in model-key-service, for good: there is nothing to give back.
    if (!(error instanceof ModelKeyServiceError) || error.status !== 409) throw error
    answer = 'revoked'
  }
  if (answer === 'unknown') return forget(db, githubId, shown)
  await db.query('UPDATE model_access SET suspend_requested_at = NULL WHERE github_id = $1', [githubId])
  return answer === 'restored' ? 'restored' : 'none'
}

/** model-key-service has no such user, so there is no key — unless an Enable
 * is still under way: then the next run looks again. */
async function forget(db: PoolClient, githubId: string, shown: boolean): Promise<ModelKeyOutcome> {
  if (shown) console.error(`model access: ${githubId} was given a key, but model-key-service does not know them`)
  await db.query(
    `UPDATE model_access SET enabled_at = NULL, suspend_requested_at = NULL, suspended_at = NULL,
            requested_at = CASE WHEN requested_at > now() - interval '10 minutes' THEN requested_at END
      WHERE github_id = $1`,
    [githubId],
  )
  return 'none'
}

/** One person's turn. Two runs at once could undo each other, one restoring
 * while the other suspends, so there is a lock for each person. A status that
 * changes during the call is left to the next run. */
async function bringInLine(githubId: string): Promise<ModelKeyOutcome> {
  const [row] = await readAccess(pool, githubId)
  if (!row || (row.may && !row.asked) || (!row.may && !row.hasKey)) return 'none'

  let outcome: ModelKeyOutcome | undefined
  const db = await pool.connect()
  // A connection that breaks while model-key-service is asked would otherwise
  // end the whole server; here the next query fails instead.
  db.on('error', (error) => console.error('model access: lost the database connection:', error.message))
  try {
    const { rows } = await db.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
      [`model_access:${githubId}`],
    )
    if (!rows[0].locked) return 'failed'
    // Read again: another run may have done it in the meantime.
    const [now] = await readAccess(db, githubId)
    const step = now ? nextStep(now) : null
    if (step) outcome = step === 'suspend' ? await suspend(db, now) : await restore(db, now)
  } finally {
    // Closing the connection gives the lock back in every case.
    db.release(true)
  }
  if (outcome === 'stopped') await logAdminAction({ action: 'model_key_stopped', targetGithubId: githubId })
  if (outcome === 'restored') await logAdminAction({ action: 'model_key_restored', targetGithubId: githubId })
  return outcome ?? (row.may ? 'none' : 'stopped')
}

/**
 * Suspends the key of a contributor who may not have one any more, and gives
 * it back to one who may again: called right after their status changed. Never
 * throws, so that the status change itself always goes through; `failed` is
 * repeated by reconcileAllModelAccess.
 *
 * The person is known by their GitHub id.
 */
export async function reconcileModelAccess(githubId: string): Promise<ModelKeyOutcome> {
  if (!MODEL_KEY_SERVICE_CONFIGURED) return 'none'
  try {
    return await bringInLine(githubId)
  } catch (error) {
    report(githubId, error)
    return 'failed'
  }
}

/** The same for everybody, every minute (model-access-retries.ts): changes
 * that came with the registry file, and what is not done yet. Never throws
 * either. */
export async function reconcileAllModelAccess(): Promise<void> {
  if (!MODEL_KEY_SERVICE_CONFIGURED) return
  try {
    for (const row of await readAccess(pool)) {
      if (!nextStep(row)) continue
      try {
        await bringInLine(row.githubId)
      } catch (error) {
        report(row.githubId, error)
      }
    }
  } catch (error) {
    console.error('reconcileAllModelAccess failed:', error)
  }
}

function report(githubId: string, error: unknown): void {
  console.error(`model access: ${githubId} failed:`, error instanceof ModelKeyServiceError ? error.message : error)
}
