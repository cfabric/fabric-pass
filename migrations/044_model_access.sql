-- IDEA-175. Who has asked for access to Constructor Models. The keys, their
-- limits and their usage are in model-key-service, which issues them and knows
-- a person by GitHub id; this table has no key and no email.
--
-- requested_at: an Enable is under way, or its answer was lost. Written before
-- the key is asked for, so that no key can exist that this app doesn't know
-- about. NULL again once the key is shown, or surely was not made.
-- enabled_at: the key was shown. With both NULL there is no key.
-- replaced_at limits how often a contributor can replace the key.
--
-- This app suspends the key of a contributor who may not have it any more:
-- suspend_requested_at is written before model-key-service is asked,
-- suspended_at only when it has said that the key is stopped.
CREATE TABLE model_access (
  github_id            bigint PRIMARY KEY REFERENCES contributors (github_id) ON DELETE CASCADE,
  requested_at         timestamptz,
  enabled_at           timestamptz,
  replaced_at          timestamptz,
  suspend_requested_at timestamptz,
  suspended_at         timestamptz
);
