import { Logger } from '@nestjs/common';
import type { LoginEventInput } from '../repository/auth.repository.js';

/** Evento pendiente de guardar. `id` es la clave de idempotencia (la misma de `login_event`). */
export interface OutboxEntry {
  id: string;
  event: Omit<LoginEventInput, 'id' | 'createdAt'>;
  /** Instante del hecho en ISO 8601 (no el de la entrega). */
  occurredAt: string;
  /** Id del evento de auditoría `NEW_DEVICE`, si el login vino de un dispositivo nuevo. */
  newDeviceEventId?: string;
  attempts: number;
  nextAttemptAt: number;
}

export interface LoginOutboxStore {
  /** Inserta o reemplaza por `id`. */
  put(entry: OutboxEntry): Promise<void>;
  remove(id: string): Promise<void>;
  list(): Promise<OutboxEntry[]>;
  size(): Promise<number>;
  /** Aparta una entrada que ya no se va a reintentar. */
  deadLetter(entry: OutboxEntry): Promise<void>;
}

export const LOGIN_OUTBOX_STORE = Symbol('LOGIN_OUTBOX_STORE');

/** En memoria del proceso: sobrevive a una caída de la base, no a un reinicio del BFF. */
export class MemoryOutboxStore implements LoginOutboxStore {
  private readonly entries = new Map<string, OutboxEntry>();

  async put(entry: OutboxEntry): Promise<void> {
    this.entries.set(entry.id, entry);
  }
  async remove(id: string): Promise<void> {
    this.entries.delete(id);
  }
  async list(): Promise<OutboxEntry[]> {
    return [...this.entries.values()];
  }
  async size(): Promise<number> {
    return this.entries.size;
  }
  async deadLetter(): Promise<void> {
    // Sin almacén aparte: queda el registro de log que escribe el despachador.
  }
}

/** Subconjunto de ioredis que usa `RedisOutboxStore`. */
export interface HashRedis {
  hset(key: string, field: string, value: string): Promise<unknown>;
  hdel(key: string, ...fields: string[]): Promise<unknown>;
  hvals(key: string): Promise<string[]>;
  hlen(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export const OUTBOX_KEY = 'knx:login-outbox';
export const DEAD_LETTER_KEY = 'knx:login-outbox:dead';
const DEAD_LETTER_TTL_SECONDS = 7 * 24 * 3600;

/** Outbox en Redis: independiente de Postgres y compartido entre réplicas y reinicios. */
export class RedisOutboxStore implements LoginOutboxStore {
  constructor(private readonly redis: HashRedis) {}

  async put(entry: OutboxEntry): Promise<void> {
    await this.redis.hset(OUTBOX_KEY, entry.id, JSON.stringify(entry));
  }
  async remove(id: string): Promise<void> {
    await this.redis.hdel(OUTBOX_KEY, id);
  }
  async list(): Promise<OutboxEntry[]> {
    const raw = await this.redis.hvals(OUTBOX_KEY);
    return raw.map((value) => JSON.parse(value) as OutboxEntry);
  }
  size(): Promise<number> {
    return this.redis.hlen(OUTBOX_KEY);
  }
  async deadLetter(entry: OutboxEntry): Promise<void> {
    await this.redis.hset(DEAD_LETTER_KEY, entry.id, JSON.stringify(entry));
    await this.redis.expire(DEAD_LETTER_KEY, DEAD_LETTER_TTL_SECONDS);
  }
}

/** Usa `primary` y, si no responde, guarda en memoria para no perder el evento. */
export class FallbackOutboxStore implements LoginOutboxStore {
  private readonly logger = new Logger('LoginOutboxStore');
  private readonly memory = new MemoryOutboxStore();

  constructor(private readonly primary: LoginOutboxStore) {}

  async put(entry: OutboxEntry): Promise<void> {
    try {
      await this.primary.put(entry);
      await this.memory.remove(entry.id);
    } catch (error) {
      this.warn(error);
      await this.memory.put(entry);
    }
  }
  async remove(id: string): Promise<void> {
    await this.memory.remove(id);
    await this.primary.remove(id).catch((error: unknown) => this.warn(error));
  }
  async list(): Promise<OutboxEntry[]> {
    const local = await this.memory.list();
    const shared = await this.primary.list().catch((error: unknown) => {
      this.warn(error);
      return [];
    });
    const merged = new Map([...shared, ...local].map((entry) => [entry.id, entry]));
    return [...merged.values()];
  }
  async size(): Promise<number> {
    const shared = await this.primary.size().catch(() => 0);
    return shared + (await this.memory.size());
  }
  async deadLetter(entry: OutboxEntry): Promise<void> {
    await this.primary.deadLetter(entry).catch((error: unknown) => this.warn(error));
  }

  private warn(error: unknown): void {
    this.logger.warn(
      `Redis no disponible para el outbox: ${error instanceof Error ? error.message : 'error'}`,
    );
  }
}

/** Redis si el cliente soporta hashes; si no (sesión `jwt` sin Redis), memoria. */
export function createOutboxStore(redis: unknown): LoginOutboxStore {
  const client = redis as Partial<HashRedis> | null | undefined;
  return typeof client?.hset === 'function'
    ? new FallbackOutboxStore(new RedisOutboxStore(client as HashRedis))
    : new MemoryOutboxStore();
}
