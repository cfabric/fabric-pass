import { expect, test } from 'vitest'
import { expiryWarning, MODEL_KEY_MESSAGES, MODELS_INELIGIBILITY_MESSAGES, USED_UP_MESSAGE } from './messages.ts'

test('says why somebody may not use the page', () => {
  expect(MODELS_INELIGIBILITY_MESSAGES).toEqual({
    'not-approved':
      "Constructor Models are only available to approved contributors. Your account hasn't been approved yet.",
    'incomplete-profile':
      'Constructor Models are only available once your profile is complete: Full Name, Email, Company and Discord filled in, and your email confirmed.',
    alias: 'This account is linked to your main account. Sign in with that one to use Constructor Models.',
  })
})

test('says what went wrong with a key', () => {
  expect(MODEL_KEY_MESSAGES).toEqual({
    'already-enabled': "You already have a key. If you've lost it, replace it.",
    'too-soon': 'You can replace the key once every 5 minutes. Please try again a little later.',
    stopped: 'Your access to Constructor Models was stopped. Please contact an admin.',
    'limit-reached': 'No more keys are available right now. Please contact an admin.',
    'being-made': 'Your key is being made. Please try again in 2 minutes.',
    'answer-lost': "Couldn't get your key. Please try again in 2 minutes.",
    'replace-failed':
      'Something went wrong while your key was being replaced. The old key may have stopped working. Press Replace key again to get a new one.',
    'not-enabled': "You don't have a key yet. Enable access first.",
    unavailable:
      "Couldn't reach Constructor Models right now. Please try again in a moment. If you already have a key, it keeps working.",
  })
  expect(USED_UP_MESSAGE).toBe("You've used all your tokens for this month. The key works again next month.")
})

test('warns in the last 30 days of a key', () => {
  const now = new Date('2027-01-01T12:00:00Z')
  expect(expiryWarning('2027-01-31T11:00:00Z', now)).toBe('Your key expires in less than 30 days. Replace it before then.')
  expect(expiryWarning('2027-02-01T12:00:01Z', now)).toBeNull()
  expect(expiryWarning(null, now)).toBeNull()
  expect(expiryWarning('2027-01-01T11:59:59Z', now)).toBe('Your key has expired. Replace it to get a new one.')
})
