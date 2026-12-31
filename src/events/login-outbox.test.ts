import { describe, expect, it, vi } from 'vitest';
import { LoginOutbox, DEFAULT_OUTBOX_OPTIONS } from './login-outbox.js';
import {
  createOutboxStore,
  FallbackOutboxStore,
  MemoryOutboxStore,
  type OutboxEntry,
  RedisOutboxStore,
} from './login-outbox.store.js';
import { FakeRedis } from '../../test/support/fakes.js';
import { uuidV7 } from '../common/uuid-v7.js';

const entry = (id = uuidV7()): OutboxEntry => ({
  id,
  event: { subject: 'u', type: 'LOGIN', ip: '203.0.113.7' },
  occurredAt: new Date(0).toISOString(),
  attempts: 0,
  nextAttemptAt: 0,
});

describe('uuidV7', () => {
  it('es un UUID versión 7 que ordena por tiempo', () => {
    const older = uuidV7(1_000);
    expect(older).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(older < uuidV7(2_000)).toBe(true);
  });
});

describe('LoginOutbox', () => {
  it('con la base caída conserva el evento y lo entrega una vez al volver', async () => {
    const store = new MemoryOutboxStore();
    let down = true;
    const delivered: string[] = [];
    const outbox = new LoginOutbox(store, async ({ id }) => {
      if (down) throw new Error('db caída');
      delivered.push(id);
    });
    const pending = entry();

    await outbox.push(pending);
    await outbox.flush(Date.now() + 10_000);
    down = false;
    await outbox.flush(Date.now() + 60_000);
    await outbox.flush(Date.now() + 120_000);

    expect(delivered).toEqual([pending.id]);
    expect(await store.size()).toBe(0);
    expect(outbox.stats).toEqual({ delivered: 1, failed: 2, dead: 0 });
  });

  it('respeta la espera entre reintentos', async () => {
    const deliver = vi.fn().mockRejectedValue(new Error('db caída'));
    const outbox = new LoginOutbox(new MemoryOutboxStore(), deliver);
    await outbox.push({ ...entry(), attempts: 3 });

    await outbox.flush(Date.now() + 1_000);

    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('al agotar los intentos lo aparta como dead-letter', async () => {
    const redis = new FakeRedis();
    const store = new RedisOutboxStore(redis);
    const outbox = new LoginOutbox(store, () => Promise.reject(new Error('db caída')), {
      ...DEFAULT_OUTBOX_OPTIONS,
      maxAttempts: 2,
    });

    await outbox.push(entry());
    await outbox.flush(Date.now() + 60_000);

    expect(await store.size()).toBe(0);
    expect(await redis.hlen('knx:login-outbox:dead')).toBe(1);
    expect(outbox.stats.dead).toBe(1);
  });

  it('una pasada corta tras tres fallos seguidos', async () => {
    const store = new MemoryOutboxStore();
    for (let i = 0; i < 10; i += 1) await store.put(entry(uuidV7(i)));
    const deliver = vi.fn().mockRejectedValue(new Error('db caída'));

    await new LoginOutbox(store, deliver).flush(Date.now());

    expect(deliver).toHaveBeenCalledTimes(3);
  });

  it('si Redis no responde guarda en memoria y entrega igual', async () => {
    const down = () => Promise.reject(new Error('redis caído'));
    const store = new FallbackOutboxStore(
      new RedisOutboxStore({ hset: down, hdel: down, hvals: down, hlen: down, expire: down }),
    );
    let fail = true;
    const delivered: string[] = [];
    const outbox = new LoginOutbox(store, async ({ id }) => {
      if (fail) throw new Error('db caída');
      delivered.push(id);
    });

    await outbox.push(entry());
    fail = false;
    await outbox.flush(Date.now() + 60_000);

    expect(delivered).toHaveLength(1);
    expect(await store.size()).toBe(0);
  });

  it('elige Redis solo si el cliente soporta hashes', () => {
    expect(createOutboxStore(new FakeRedis())).toBeInstanceOf(FallbackOutboxStore);
    expect(createOutboxStore(undefined)).toBeInstanceOf(MemoryOutboxStore);
  });
});
