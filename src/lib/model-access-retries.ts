import { reconcileAllModelAccess } from '@/lib/model-access'
import { MODEL_KEY_SERVICE_CONFIGURED } from '@/lib/model-key-service'

// Short, because stopping a key is often confirmed only by the next run.
const INTERVAL_MS = 60 * 1000

// On globalThis, because `next dev` loads a changed module again, and the old
// one's timer would go on.
const globals = globalThis as { modelAccessRetries?: NodeJS.Timeout }

/** IDEA-175 — does every minute what is still to be done after somebody
 * lost or regained approval. The next run is planned only when one has ended,
 * so two never overlap. */
export function startModelAccessRetries(): void {
  if (!MODEL_KEY_SERVICE_CONFIGURED || globals.modelAccessRetries) return
  plan()
}

function plan(): void {
  globals.modelAccessRetries = setTimeout(run, INTERVAL_MS)
  // Must not keep a server alive that is shutting down.
  globals.modelAccessRetries.unref()
}

async function run(): Promise<void> {
  try {
    await reconcileAllModelAccess()
  } catch (error) {
    console.error('model access retries: a run failed:', error)
  }
  plan()
}
