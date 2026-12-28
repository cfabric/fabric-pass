import { Button, Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@gears-frontx/ui-kit'
import { findByGithubId } from '@/lib/contributors'
import { formatEventDates, isPastEvent, listEvents } from '@/lib/events'
import { getSession } from '@/lib/session'
import { HOME_BREADCRUMB } from '@/app/breadcrumb'
import { DISCORD_SERVER_URL } from '@/app/community-links'
import { PageHeader } from '@/app/page-header'
import { SignInPrompt } from '@/app/sign-in-prompt'

/**
 * IDEA-174 — community events, one tile each, styled the same as
 * numbers/page.tsx and courses/page.tsx. Confirmed contributors only, as
 * IDEA-165 set for the Home section this page replaces: Home doesn't show a
 * Stranger the tile, and opening the URL directly gets them a message.
 *
 * Recordings are never linked — a past event points to Discord instead,
 * where they're shared on request.
 */
export default async function EventsPage() {
  const session = await getSession()
  if (!session.github) return <SignInPrompt />

  const contributor = await findByGithubId(session.github.id)
  if (!contributor) return <SignInPrompt />

  const isConfirmed = contributor.status === 'confirmed' || contributor.status === 'revoke_pending'
  if (!isConfirmed) {
    return (
      <>
        <PageHeader title="Events" breadcrumb={[HOME_BREADCRUMB]} />
        <p className="subtitle">Events are available to confirmed contributors.</p>
      </>
    )
  }

  const events = await listEvents()
  const today = new Date().toISOString().slice(0, 10)

  return (
    <>
      <PageHeader title="Events" breadcrumb={[HOME_BREADCRUMB]} />
      <p className="subtitle">Constructor Fabric community workshops and meetups.</p>
      {events.length === 0 ? <p>No events yet.</p> : null}
      <div className="admin-tiles">
        {events.map((event) => (
          <Card size="sm" key={event.id}>
            <CardHeader>
              <CardTitle>
                <h3 className="card-heading">{event.title}</h3>
              </CardTitle>
              <CardDescription>
                {formatEventDates(event.startsOn, event.endsOn)}
                {event.place ? ` · ${event.place}` : null}
                {isPastEvent(event, today) ? (
                  <>
                    <br />
                    Recordings:{' '}
                    <a href={DISCORD_SERVER_URL} target="_blank" rel="noreferrer">
                      Available by request
                    </a>
                  </>
                ) : null}
              </CardDescription>
            </CardHeader>
            {event.agendaUrl ? (
              <CardFooter>
                <Button render={<a href={event.agendaUrl} target="_blank" rel="noreferrer" />} nativeButton={false} variant="outline" size="sm">
                  Agenda
                </Button>
              </CardFooter>
            ) : null}
          </Card>
        ))}
      </div>
    </>
  )
}
