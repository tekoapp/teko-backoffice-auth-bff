import type { LoginEventInput } from '../repository/auth.repository.js';
import {
  createRetryStore,
  FallbackOutboxStore as GenericFallbackStore,
  type HashRedis,
  MemoryOutboxStore as GenericMemoryStore,
  type OutboxKeys,
  type OutboxStore,
  type PendingEntry,
  RedisOutboxStore as GenericRedisStore,
} from '../common/retry-outbox.store.js';

/** Evento pendiente de guardar. `id` es la clave de idempotencia (la misma de `login_event`). */
export interface OutboxEntry extends PendingEntry {
  event: Omit<LoginEventInput, 'id' | 'createdAt'>;
  /** Instante del hecho en ISO 8601 (no el de la entrega). */
  occurredAt: string;
  /** Id del evento de auditoría `NEW_DEVICE`, si el login vino de un dispositivo nuevo. */
  newDeviceEventId?: string;
}

export type LoginOutboxStore = OutboxStore<OutboxEntry>;

export const LOGIN_OUTBOX_STORE = Symbol('LOGIN_OUTBOX_STORE');

export const OUTBOX_KEY = 'knx:login-outbox';
export const DEAD_LETTER_KEY = 'knx:login-outbox:dead';
const LOGIN_KEYS: OutboxKeys = { pending: OUTBOX_KEY, dead: DEAD_LETTER_KEY };

/** Almacenes tipados para `login_event` (mismas clases que usa `createOutboxStore`). */
export const MemoryOutboxStore = GenericMemoryStore<OutboxEntry>;
export const FallbackOutboxStore = GenericFallbackStore<OutboxEntry>;

export class RedisOutboxStore extends GenericRedisStore<OutboxEntry> {
  constructor(redis: HashRedis) {
    super(redis, LOGIN_KEYS);
  }
}

export function createOutboxStore(redis: unknown): LoginOutboxStore {
  return createRetryStore<OutboxEntry>(redis, LOGIN_KEYS);
}
