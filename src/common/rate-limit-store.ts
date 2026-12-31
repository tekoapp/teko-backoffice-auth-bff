import {
  MemoryRateLimitStore,
  type RateLimitStore,
  type RedisCounterLike,
  RedisRateLimitStore,
} from '@konnectere/bff-kit';

/** Cupo en Redis (compartido entre réplicas y reinicios) si el cliente cuenta; si no, en memoria. */
export function rateLimitStore(redis: unknown): RateLimitStore {
  const client = redis as Partial<RedisCounterLike> | null | undefined;
  return typeof client?.incr === 'function'
    ? new RedisRateLimitStore(client as RedisCounterLike)
    : new MemoryRateLimitStore();
}
