/** Next.js calls this once when the server starts (its "instrumentation"
 * convention). IDEA-175 — it starts the retries for model keys that could not
 * be suspended or restored. Imported only here and not at the top: this file
 * is also loaded where there is no database. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return
  const { startModelAccessRetries } = await import('@/lib/model-access-retries')
  startModelAccessRetries()
}
