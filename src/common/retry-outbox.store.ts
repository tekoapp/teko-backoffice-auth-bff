import { Logger } from '@nestjs/common';

/** Mínimo de una entrada pendiente. `id` es su clave de idempotencia. */
export interface PendingEntry {
  id: string;
  attempts: number;
  nextAttemptAt: number;
}

export interface OutboxStore<E extends PendingEntry> {
  /** Inserta o reemplaza por `id`. */
  put(entry: E): Promise<void>;
  remove(id: string): Promise<void>;
  list(): Promise<E[]>;
  size(): Promise<number>;
  /** Aparta una entrada que ya no se va a reintentar. */
  deadLetter(entry: E): Promise<void>;
}

/** En memoria del proceso: sobrevive a una caída de la base, no a un reinicio del BFF. */
export class MemoryOutboxStore<E extends PendingEntry> implements OutboxStore<E> {
  private readonly entries = new Map<string, E>();

  async put(entry: E): Promise<void> {
    this.entries.set(entry.id, entry);
  }
  async remove(id: string): Promise<void> {
    this.entries.delete(id);
  }
  async list(): Promise<E[]> {
    return [...this.entries.values()];
  }
  async size(): Promise<number> {
    return this.entries.size;
  }
  async deadLetter(_entry?: E): Promise<void> {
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

export interface OutboxKeys {
  pending: string;
  dead: string;
}

const DEAD_LETTER_TTL_SECONDS = 7 * 24 * 3600;

/** Outbox en Redis: independiente de Postgres y compartido entre réplicas y reinicios. */
export class RedisOutboxStore<E extends PendingEntry> implements OutboxStore<E> {
  constructor(
    private readonly redis: HashRedis,
    private readonly keys: OutboxKeys,
  ) {}

  async put(entry: E): Promise<void> {
    await this.redis.hset(this.keys.pending, entry.id, JSON.stringify(entry));
  }
  async remove(id: string): Promise<void> {
    await this.redis.hdel(this.keys.pending, id);
  }
  async list(): Promise<E[]> {
    const raw = await this.redis.hvals(this.keys.pending);
    return raw.map((value) => JSON.parse(value) as E);
  }
  size(): Promise<number> {
    return this.redis.hlen(this.keys.pending);
  }
  async deadLetter(entry: E): Promise<void> {
    await this.redis.hset(this.keys.dead, entry.id, JSON.stringify(entry));
    await this.redis.expire(this.keys.dead, DEAD_LETTER_TTL_SECONDS);
  }
}

/** Usa `primary` y, si no responde, guarda en memoria para no perder el evento. */
export class FallbackOutboxStore<E extends PendingEntry> implements OutboxStore<E> {
  private readonly logger = new Logger('OutboxStore');
  private readonly memory = new MemoryOutboxStore<E>();

  constructor(private readonly primary: OutboxStore<E>) {}

  async put(entry: E): Promise<void> {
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
  async list(): Promise<E[]> {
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
  async deadLetter(entry: E): Promise<void> {
    await this.primary.deadLetter(entry).catch((error: unknown) => this.warn(error));
  }

  private warn(error: unknown): void {
    this.logger.warn(
      `Redis no disponible para el outbox: ${error instanceof Error ? error.message : 'error'}`,
    );
  }
}

/** Redis si el cliente soporta hashes; si no (sesión `jwt` sin Redis), memoria. */
export function createRetryStore<E extends PendingEntry>(
  redis: unknown,
  keys: OutboxKeys,
): OutboxStore<E> {
  const client = redis as Partial<HashRedis> | null | undefined;
  return typeof client?.hset === 'function'
    ? new FallbackOutboxStore(new RedisOutboxStore<E>(client as HashRedis, keys))
    : new MemoryOutboxStore<E>();
}
