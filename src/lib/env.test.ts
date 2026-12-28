import { expect, test } from 'vitest'
import { envSchema } from './env.ts'

// A minimal object satisfying every required field, so each test below only
// has to vary the LinkedIn pair or ROOT_GITHUB_ID it's actually checking.
const baseEnv = {
  DATABASE_URL: 'postgresql://localhost:5432/test',
  SESSION_PASSWORD: 'test-password-at-least-32-characters-long',
  APP_URL: 'http://localhost:3000',
  GITHUB_CLIENT_ID: 'github-id',
  GITHUB_CLIENT_SECRET: 'github-secret',
  DISCORD_CLIENT_ID: 'discord-id',
  DISCORD_CLIENT_SECRET: 'discord-secret',
  TELEGRAM_CLIENT_ID: 'telegram-id',
  TELEGRAM_CLIENT_SECRET: 'telegram-secret',
  CONTRIBUTORS_EXPORT_SECRET: 'export-secret',
  CONTRIBUTORS_SYNC_SECRET: 'sync-secret',
  TRACKS_SYNC_SECRET: 'tracks-sync-secret',
  ARTIFACT_LINKS_SYNC_SECRET: 'artifact-links-sync-secret',
  TRACK_PAGE_TEMPLATE_SYNC_SECRET: 'track-page-template-sync-secret',
  CONFIG_SYNC_SECRET: 'config-sync-secret',
  TRACK_MEMBERS_EXPORT_SECRET: 'track-members-export-secret',
}

test('parses with both LinkedIn credentials unset', () => {
  expect(() => envSchema.parse(baseEnv)).not.toThrow()
})

test('parses with both LinkedIn credentials set', () => {
  expect(() =>
    envSchema.parse({ ...baseEnv, LINKEDIN_CLIENT_ID: 'linkedin-id', LINKEDIN_CLIENT_SECRET: 'linkedin-secret' }),
  ).not.toThrow()
})

test('rejects LINKEDIN_CLIENT_ID set without LINKEDIN_CLIENT_SECRET', () => {
  expect(() => envSchema.parse({ ...baseEnv, LINKEDIN_CLIENT_ID: 'linkedin-id' })).toThrow()
})

test('rejects LINKEDIN_CLIENT_SECRET set without LINKEDIN_CLIENT_ID', () => {
  expect(() => envSchema.parse({ ...baseEnv, LINKEDIN_CLIENT_SECRET: 'linkedin-secret' })).toThrow()
})

test('parses with both GitLab credentials set', () => {
  expect(() =>
    envSchema.parse({ ...baseEnv, GITLAB_CLIENT_ID: 'gitlab-id', GITLAB_CLIENT_SECRET: 'gitlab-secret' }),
  ).not.toThrow()
})

test('rejects GITLAB_CLIENT_ID set without GITLAB_CLIENT_SECRET', () => {
  expect(() => envSchema.parse({ ...baseEnv, GITLAB_CLIENT_ID: 'gitlab-id' })).toThrow()
})

test('rejects GITLAB_CLIENT_SECRET set without GITLAB_CLIENT_ID', () => {
  expect(() => envSchema.parse({ ...baseEnv, GITLAB_CLIENT_SECRET: 'gitlab-secret' })).toThrow()
})

test('parses with ROOT_GITHUB_ID unset', () => {
  expect(() => envSchema.parse(baseEnv)).not.toThrow()
})

test('parses with a numeric ROOT_GITHUB_ID', () => {
  expect(() => envSchema.parse({ ...baseEnv, ROOT_GITHUB_ID: '12345' })).not.toThrow()
})

test('rejects a non-numeric ROOT_GITHUB_ID', () => {
  expect(() => envSchema.parse({ ...baseEnv, ROOT_GITHUB_ID: 'not-a-number' })).toThrow()
})

test('treats a blank ROOT_GITHUB_ID as unset', () => {
  const result = envSchema.parse({ ...baseEnv, ROOT_GITHUB_ID: '' })
  expect(result.ROOT_GITHUB_ID).toBeUndefined()
})

// Every optional variable the way .env.example and the setup guide ship it —
// `KEY=`, which the env loader delivers as '' — must still let the app boot.
const OPTIONAL_KEYS = [
  'RESEND_API_KEY',
  'RESEND_FROM_ADDRESS',
  'LINKEDIN_CLIENT_ID',
  'LINKEDIN_CLIENT_SECRET',
  'GITLAB_CLIENT_ID',
  'GITLAB_CLIENT_SECRET',
  'ROOT_GITHUB_ID',
  'DO_API_TOKEN',
  'DO_DROPLET_ID',
  'GITHUB_ORG_TOKEN',
  'DISCORD_BOT_TOKEN',
  'MODEL_KEY_SERVICE_URL',
  'MODEL_KEY_SERVICE_API_SECRET',
] as const

test('treats every blank optional variable as unset', () => {
  const blanks = Object.fromEntries(OPTIONAL_KEYS.map((key) => [key, '']))
  const result = envSchema.parse({ ...baseEnv, ...blanks })
  for (const key of OPTIONAL_KEYS) expect(result[key]).toBeUndefined()
})

test.each([
  ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
  ['LINKEDIN_CLIENT_SECRET', 'LINKEDIN_CLIENT_ID'],
  ['GITLAB_CLIENT_ID', 'GITLAB_CLIENT_SECRET'],
  ['GITLAB_CLIENT_SECRET', 'GITLAB_CLIENT_ID'],
  ['DO_API_TOKEN', 'DO_DROPLET_ID'],
  ['DO_DROPLET_ID', 'DO_API_TOKEN'],
  ['MODEL_KEY_SERVICE_API_SECRET', 'MODEL_KEY_SERVICE_URL'],
])('still rejects %s set with %s left blank', (setKey, blankKey) => {
  expect(() => envSchema.parse({ ...baseEnv, [setKey]: 'value', [blankKey]: '' })).toThrow()
})

test('parses with both DO credentials unset', () => {
  expect(() => envSchema.parse(baseEnv)).not.toThrow()
})

test('parses with both DO credentials set', () => {
  expect(() => envSchema.parse({ ...baseEnv, DO_API_TOKEN: 'do-token', DO_DROPLET_ID: '12345' })).not.toThrow()
})

test('rejects DO_API_TOKEN set without DO_DROPLET_ID', () => {
  expect(() => envSchema.parse({ ...baseEnv, DO_API_TOKEN: 'do-token' })).toThrow()
})

test('rejects DO_DROPLET_ID set without DO_API_TOKEN', () => {
  expect(() => envSchema.parse({ ...baseEnv, DO_DROPLET_ID: '12345' })).toThrow()
})

test('parses with both model-key-service settings set', () => {
  expect(() =>
    envSchema.parse({ ...baseEnv, MODEL_KEY_SERVICE_URL: 'https://model-key-service.example', MODEL_KEY_SERVICE_API_SECRET: 'model-key-service-secret' }),
  ).not.toThrow()
})

test.each([{ MODEL_KEY_SERVICE_URL: 'https://model-key-service.example' }, { MODEL_KEY_SERVICE_API_SECRET: 'model-key-service-secret' }])(
  'rejects half of the model-key-service pair: %o',
  (half) => {
    expect(() => envSchema.parse({ ...baseEnv, ...half })).toThrow(
      'MODEL_KEY_SERVICE_URL and MODEL_KEY_SERVICE_API_SECRET must both be set, or both left unset',
    )
  },
)

// The secret goes to this address with every call.
test.each([
  ['nonsense', false],
  ['http://model-key-service.example', false],
  ['http://localhost.example', false],
  ['ftp://localhost', false],
  ['https://model-key-service.example', true],
  ['http://localhost:8099', true],
  ['http://127.0.0.1:8099', true],
])('MODEL_KEY_SERVICE_URL %s: %s', (url, accepted) => {
  const parsed = envSchema.safeParse({ ...baseEnv, MODEL_KEY_SERVICE_URL: url, MODEL_KEY_SERVICE_API_SECRET: 'secret' })
  expect(parsed.success).toBe(accepted)
})

test('rejects a missing CONFIG_SYNC_SECRET', () => {
  const { CONFIG_SYNC_SECRET: _unused, ...withoutConfigSecret } = baseEnv
  expect(() => envSchema.parse(withoutConfigSecret)).toThrow()
})

test('rejects a missing TRACK_MEMBERS_EXPORT_SECRET', () => {
  const { TRACK_MEMBERS_EXPORT_SECRET: _unused, ...withoutSecret } = baseEnv
  expect(() => envSchema.parse(withoutSecret)).toThrow()
})

// Unlike the DO_* pair above, GitHub org invites and Discord role grants
// are independent capabilities — either can be configured without the
// other, so there's no pairing constraint to enforce.
test('parses with GITHUB_ORG_TOKEN set and DISCORD_BOT_TOKEN unset', () => {
  expect(() => envSchema.parse({ ...baseEnv, GITHUB_ORG_TOKEN: 'github-org-token' })).not.toThrow()
})

test('parses with DISCORD_BOT_TOKEN set and GITHUB_ORG_TOKEN unset', () => {
  expect(() => envSchema.parse({ ...baseEnv, DISCORD_BOT_TOKEN: 'discord-bot-token' })).not.toThrow()
})

test('parses with both GITHUB_ORG_TOKEN and DISCORD_BOT_TOKEN unset', () => {
  expect(() => envSchema.parse(baseEnv)).not.toThrow()
})
