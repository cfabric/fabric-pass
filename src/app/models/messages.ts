import type { ModelKeyFailure, ModelsIneligibility } from '@/lib/model-access'

/** IDEA-175 — every sentence the Constructor Models page and its actions say
 * about a refusal, in one place. Imported by the browser code too, so only
 * types come from the server's modules. */
export const MODELS_INELIGIBILITY_MESSAGES: Record<ModelsIneligibility, string> = {
  'not-approved':
    "Constructor Models are only available to approved contributors. Your account hasn't been approved yet.",
  'incomplete-profile':
    'Constructor Models are only available once your profile is complete: Full Name, Email, Company and Discord filled in, and your email confirmed.',
  alias: 'This account is linked to your main account. Sign in with that one to use Constructor Models.',
}

export const MODEL_KEY_MESSAGES: Record<Exclude<ModelKeyFailure, 'not-eligible'>, string> = {
  'already-enabled': "You already have a key. If you've lost it, replace it.",
  'being-made': 'Your key is being made. Please try again in 2 minutes.',
  'answer-lost': "Couldn't get your key. Please try again in 2 minutes.",
  'too-soon': 'You can replace the key once every 5 minutes. Please try again a little later.',
  stopped: 'Your access to Constructor Models was stopped. Please contact an admin.',
  'limit-reached': 'No more keys are available right now. Please contact an admin.',
  'replace-failed':
    'Something went wrong while your key was being replaced. The old key may have stopped working. Press Replace key again to get a new one.',
  'not-enabled': "You don't have a key yet. Enable access first.",
  unavailable:
    "Couldn't reach Constructor Models right now. Please try again in a moment. If you already have a key, it keeps working.",
}

export const USED_UP_MESSAGE = "You've used all your tokens for this month. The key works again next month."

const WARNING_MS = 30 * 24 * 60 * 60 * 1000

export function expiryWarning(expiresAt: string | null, now: Date): string | null {
  if (!expiresAt) return null
  const left = new Date(expiresAt).getTime() - now.getTime()
  if (left > WARNING_MS) return null
  return left <= 0
    ? 'Your key has expired. Replace it to get a new one.'
    : 'Your key expires in less than 30 days. Replace it before then.'
}
