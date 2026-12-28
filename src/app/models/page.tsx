import Link from 'next/link'
import { notFound } from 'next/navigation'
import { HOME_BREADCRUMB } from '@/app/breadcrumb'
import { PageHeader } from '@/app/page-header'
import { SignInPrompt } from '@/app/sign-in-prompt'
import { findByGithubId } from '@/lib/contributors'
import { hasModelKey, modelsIneligibility } from '@/lib/model-access'
import { getSession } from '@/lib/session'
import { getModelUser, MODEL_KEY_SERVICE_CONFIGURED, ModelKeyServiceError } from '@/lib/model-key-service'
import { expiryWarning, MODEL_KEY_MESSAGES, MODELS_INELIGIBILITY_MESSAGES } from './messages'
import { ModelsView, type ModelsState } from './models-view'

const TITLE = 'Constructor Models'

/**
 * IDEA-175 — a contributor's access to Constructor Models: Enable, and from
 * then on where to send requests, the limits and this month's usage, all as
 * model-key-service reports them at this moment. Looking never makes or renews
 * a key, and a key is never among the data of this page: the one-time reveal
 * lives in ModelsView's client state only, like the Pass API key's.
 */
export default async function ModelsPage() {
  if (!MODEL_KEY_SERVICE_CONFIGURED) notFound()

  const session = await getSession()
  if (!session.github) return <SignInPrompt />

  const contributor = await findByGithubId(session.github.id)
  if (!contributor) return <SignInPrompt />

  const ineligibility = modelsIneligibility(contributor)
  if (ineligibility || !contributor.email || !contributor.emailConfirmedAt) {
    const reason = ineligibility ?? 'incomplete-profile'
    return (
      <>
        <PageHeader title={TITLE} breadcrumb={[HOME_BREADCRUMB]} />
        <p className="subtitle">{MODELS_INELIGIBILITY_MESSAGES[reason]}</p>
        {reason === 'incomplete-profile' ? (
          <p>
            <Link href="/profile">Complete your profile</Link>
          </p>
        ) : null}
      </>
    )
  }

  return (
    <>
      <PageHeader title={TITLE} breadcrumb={[HOME_BREADCRUMB]} />
      <p className="subtitle">
        AI models for your work on Constructor Fabric. With your key, any tool that can use an OpenAI-compatible API can
        use them. The key is yours alone: don&apos;t share it.
      </p>
      <ModelsView state={await loadState(contributor.githubId, contributor.email)} />
    </>
  )
}

async function loadState(githubId: string, email: string): Promise<ModelsState> {
  try {
    const user = await getModelUser(githubId, email)
    if (user.status === 'unknown') return { kind: 'enable' }
    if (user.status === 'suspended' || user.status === 'revoked') {
      return { kind: 'message', message: MODEL_KEY_MESSAGES.stopped }
    }
    if (!(await hasModelKey(githubId))) return { kind: 'enable' }
    return { kind: 'enabled', user, expiryWarning: expiryWarning(user.keyExpiresAt, new Date()) }
  } catch (error) {
    if (!(error instanceof ModelKeyServiceError)) throw error
    console.error(`Constructor Models page: ${error.message}`)
    return { kind: 'message', message: MODEL_KEY_MESSAGES.unavailable }
  }
}
