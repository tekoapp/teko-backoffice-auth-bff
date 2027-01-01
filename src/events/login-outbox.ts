import {
  DEFAULT_OUTBOX_OPTIONS,
  type OutboxOptions,
  type OutboxProfile,
  RetryOutbox,
} from '../common/retry-outbox.js';
import type { LoginOutboxStore, OutboxEntry } from './login-outbox.store.js';

export {
  DEFAULT_OUTBOX_OPTIONS,
  type OutboxOptions,
  type OutboxStats,
} from '../common/retry-outbox.js';

const LOGIN_PROFILE: OutboxProfile<OutboxEntry> = {
  logger: 'LoginOutbox',
  name: 'Outbox de login',
  subject: 'login_event',
  // Sin IP ni user agent: el log no es el lugar para esos datos.
  describe: ({ event: { type, subject, provider }, occurredAt }) => ({
    type,
    subject,
    provider,
    occurredAt,
  }),
};

/** Outbox de `login_event`; `deliver` tiene que ser idempotente por `entry.id`. */
export class LoginOutbox extends RetryOutbox<OutboxEntry> {
  constructor(
    store: LoginOutboxStore,
    deliver: (entry: OutboxEntry) => Promise<void>,
    options: OutboxOptions = DEFAULT_OUTBOX_OPTIONS,
  ) {
    super(store, deliver, options, LOGIN_PROFILE);
  }
}
