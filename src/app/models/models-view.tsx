'use client'

import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Label,
} from '@gears-frontx/ui-kit'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActionMessage } from '@/app/action-message'
import { formatCreatedAt } from '@/app/api-key-control'
import { CopyButton } from '@/app/copy-button'
import type { KnownModelUser } from '@/lib/model-key-service'
import { enableModelsAction, replaceModelKeyAction, type ModelKeyActionResult } from './actions'
import { MODEL_KEY_MESSAGES, USED_UP_MESSAGE } from './messages'

export type ModelsState =
  | { kind: 'enable' }
  | { kind: 'message'; message: string }
  | { kind: 'enabled'; user: KnownModelUser; expiryWarning: string | null }

/**
 * IDEA-175 — the new key lives only in `revealed`, so a reload is enough to
 * lose it, on purpose. The reveal sits above whatever state the page is in:
 * after a key is made the page is refreshed for the new details, and a
 * failure of that refresh must not take away the only sight of the key.
 */
export function ModelsView({ state }: { state: ModelsState }) {
  const router = useRouter()
  const [revealed, setRevealed] = useState<{ key: string; endpoint: string }>()
  const [pending, setPending] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [failure, setFailure] = useState<{ message: string; reauthRequired?: boolean }>()
  const reveal = useRef<HTMLDivElement>(null)

  // Replace key is far below the reveal, and the key is shown only once.
  useEffect(() => {
    if (revealed) reveal.current?.focus()
  }, [revealed])

  async function run(action: () => Promise<ModelKeyActionResult>, lost = 'Something went wrong. Please try again in a moment.') {
    setPending(true)
    setFailure(undefined)
    try {
      const result = await action()
      if (result.ok && result.key && result.endpoint) {
        setRevealed({ key: result.key, endpoint: result.endpoint })
      } else {
        // The key shown above may be the one that has just stopped.
        if (result.message === MODEL_KEY_MESSAGES['replace-failed']) setRevealed(undefined)
        setFailure({
          message: result.message ?? lost,
          reauthRequired: result.reauthRequired,
        })
      }
      // After a refusal too: "you already have a key" needs Replace key in sight.
      router.refresh()
    } catch (error) {
      // The action itself never throws: the connection to this app is gone.
      console.error('Constructor Models action failed:', error)
      if (lost === MODEL_KEY_MESSAGES['replace-failed']) setRevealed(undefined)
      setFailure({ message: lost })
    } finally {
      setPending(false)
      setConfirming(false)
    }
  }

  const problem = <ActionMessage message={failure?.message} reauthRequired={failure?.reauthRequired} />

  return (
    <div className="admin-tiles">
      {revealed ? (
        <Card ref={reveal} tabIndex={-1} role="status">
          <CardHeader>
            <CardTitle>Your access credentials</CardTitle>
          </CardHeader>
          <CardContent>
            <Label>Copy the key now</Label>
            <div className="api-key-reveal">
              {/* Small, so that a key fits on one line. */}
              <code>
                <small>{revealed.key}</small>
              </code>
              <CopyButton value={revealed.key} label="Copy the key" />
            </div>
            <Note>This is the only time it&apos;s shown in full. If you lose it, replace it.</Note>
            <Label>Address</Label>
            <div className="api-key-reveal">
              <code>
                <small>{revealed.endpoint}</small>
              </code>
              <CopyButton value={revealed.endpoint} label="Copy the address" />
            </div>
          </CardContent>
        </Card>
      ) : null}

      {state.kind === 'message' ? <p role="status">{state.message}</p> : null}

      {state.kind === 'enable' && !revealed ? (
        <Card>
          <CardContent>
            <p className="subtitle">
              You get a personal key with a number of tokens for each month, and a limit on how many requests you can
              send. This page shows both, and what you have used.
            </p>
            <Button onClick={() => run(enableModelsAction)} loading={pending}>
              Enable access to Constructor Models
            </Button>
            {problem}
          </CardContent>
        </Card>
      ) : null}

      {state.kind === 'enabled' ? (
        <>
          {state.user.status === 'used_up' ? <Notice>{USED_UP_MESSAGE}</Notice> : null}
          {state.expiryWarning ? <Notice>{state.expiryWarning}</Notice> : null}
          <Usage user={state.user} />
          <Access user={state.user}>
            <Dialog open={confirming} onOpenChange={(open) => !pending && setConfirming(open)}>
              <DialogTrigger render={<Button variant="outline" />}>Replace key</DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Replace your key?</DialogTitle>
                  <DialogDescription>
                    The old key stops working right away, in every tool that uses it. This can take up to a minute.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline" disabled={pending} />}>Cancel</DialogClose>
                  <Button loading={pending} onClick={() => run(replaceModelKeyAction, MODEL_KEY_MESSAGES['replace-failed'])}>
                    Replace key
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            {problem}
          </Access>
          <Example user={state.user} />
        </>
      ) : null}
    </div>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="home-warning" role="status">
      <p>{children}</p>
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="subtitle">
      <small>{children}</small>
    </p>
  )
}

const number = (value: number) => value.toLocaleString('en-US')

/** One row of `.contact-table`, the public profile's grid of values with a
 * copy button: every row must have exactly four cells. */
function Fact({ label, copy, children }: { label: string; copy?: string; children: ReactNode }) {
  return (
    <>
      <span>{label}</span>
      <span className="contact-identifier">{children}</span>
      {copy ? <CopyButton value={copy} label={`Copy ${copy}`} /> : <span />}
      <span />
    </>
  )
}

function Usage({ user }: { user: KnownModelUser }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Usage this month</CardTitle>
      </CardHeader>
      <CardContent>
        <progress
          style={{ width: '100%', accentColor: 'var(--primary)' }}
          aria-label="Tokens used this month"
          max={user.tokensPerMonth}
          value={user.tokensUsed ?? 0}
        />
        <div className="provider-block">
          <div className="contact-table">
            <Fact label="Tokens used">{user.tokensUsed === null ? 'Not known yet' : number(user.tokensUsed)}</Fact>
            <Fact label="Tokens left">{user.tokensLeft === null ? 'Not known yet' : number(user.tokensLeft)}</Fact>
            <Fact label="Limit">{number(user.tokensPerMonth)}</Fact>
          </div>
          <Note>
            {user.updatedAt ? `As of ${formatCreatedAt(user.updatedAt)} UTC. ` : null}
            Usage appears a few minutes late. Coding tools send the whole conversation again with each request, and all of
            it counts.
          </Note>
        </div>
      </CardContent>
    </Card>
  )
}

function Access({ user, children }: { user: KnownModelUser; children: ReactNode }) {
  const limited = user.requestsPerMinute !== null || user.parallelRequests !== null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your access</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="provider-block">
          <div className="contact-table">
            <Fact label="Address" copy={user.endpoint}>
              {user.endpoint}
            </Fact>
            <Fact label="Key">
              {user.keyHint ?? 'Hidden'}
              {user.keyExpiresAt ? `, expires on ${formatCreatedAt(user.keyExpiresAt)}` : null}
            </Fact>
            {user.models.map((model) => (
              <Fact key={model} label="Model" copy={model}>
                {model}
              </Fact>
            ))}
            {user.requestsPerMinute !== null ? (
              <Fact label="Requests per minute">{number(user.requestsPerMinute)}</Fact>
            ) : null}
            {user.parallelRequests !== null ? (
              <Fact label="Requests at the same time">{number(user.parallelRequests)}</Fact>
            ) : null}
          </div>
          <Note>
            If your tool stops connecting, look here for the current address.
            {limited ? ' Above the limit, a request is refused with error 429: wait a moment and try again.' : null}
          </Note>
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

function Example({ user }: { user: KnownModelUser }) {
  const body = JSON.stringify({ model: user.models[0], messages: [{ role: 'user', content: 'Hello' }] })
  const command =
    `curl ${user.endpoint}/chat/completions -H "Authorization: Bearer YOUR_KEY" ` +
    `-H "Content-Type: application/json" -d '${body}'`
  return (
    <Card>
      <CardHeader>
        <CardTitle>Try it</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="api-key-reveal">
          <code>
            <small>{command}</small>
          </code>
          <CopyButton value={command} label="Copy the example" />
        </div>
      </CardContent>
    </Card>
  )
}
