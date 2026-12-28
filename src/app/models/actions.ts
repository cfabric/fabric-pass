'use server'

import { findByGithubId } from '@/lib/contributors'
import { enableModelAccess, modelsIneligibility, replaceModelAccessKey, type ModelKeyResult } from '@/lib/model-access'
import { getSession } from '@/lib/session'
import { MODEL_KEY_MESSAGES, MODELS_INELIGIBILITY_MESSAGES } from './messages'

export interface ModelKeyActionResult {
  ok: boolean
  /** The full key, in the clear — set only on success, for the one-time
   * reveal. This app stores it nowhere. */
  key?: string
  /** The address the key works at, set together with it. */
  endpoint?: string
  message?: string
  reauthRequired?: boolean
}

const SIGNED_OUT: ModelKeyActionResult = {
  ok: false,
  message: 'Please sign in with GitHub first.',
  reauthRequired: true,
}

/** What both buttons share. The page shows them only to those who may use
 * them, but an action is a plain HTTP endpoint, so `work` checks everything
 * again. */
async function giveKey(work: (githubId: string) => Promise<ModelKeyResult>): Promise<ModelKeyActionResult> {
  const session = await getSession()
  if (!session.github) return SIGNED_OUT
  const githubId = session.github.id

  try {
    const result = await work(githubId)
    if (result.ok) return { ok: true, key: result.key, endpoint: result.endpoint }
    if (result.reason !== 'not-eligible') return { ok: false, message: MODEL_KEY_MESSAGES[result.reason] }
    return (await refusalFor(githubId)) ?? { ok: false, message: MODEL_KEY_MESSAGES.unavailable }
  } catch (error) {
    console.error(`Constructor Models action for ${githubId} failed:`, error)
    return { ok: false, message: 'Something went wrong. Please try again in a moment.' }
  }
}

async function refusalFor(githubId: string): Promise<ModelKeyActionResult | null> {
  const contributor = await findByGithubId(githubId)
  if (!contributor) return SIGNED_OUT
  const ineligibility = modelsIneligibility(contributor)
  return ineligibility && { ok: false, message: MODELS_INELIGIBILITY_MESSAGES[ineligibility] }
}

export async function enableModelsAction(): Promise<ModelKeyActionResult> {
  return giveKey(enableModelAccess)
}

export async function replaceModelKeyAction(): Promise<ModelKeyActionResult> {
  return giveKey(replaceModelAccessKey)
}
