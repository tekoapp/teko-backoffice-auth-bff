import { Logger } from '@nestjs/common';
import type { LoginOutboxStore, OutboxEntry } from './login-outbox.store.js';

export interface OutboxOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  maxPending: number;
  intervalMs: number;
}

/** Con 5 min de espera máxima, 300 intentos cubren algo más de un día de base caída. */
export const DEFAULT_OUTBOX_OPTIONS: OutboxOptions = {
  maxAttempts: 300,
  baseDelayMs: 1000,
  maxDelayMs: 5 * 60_000,
  maxPending: 10_000,
  intervalMs: 5000,
};

/** Fallos seguidos que cortan una pasada: si la base está caída no se recorre toda la cola. */
const FAILURES_PER_PASS = 3;

export interface OutboxStats {
  delivered: number;
  failed: number;
  dead: number;
}

/**
 * Entrega con reintentos: cada evento se anota en el outbox, se intenta enseguida y, si falla, se reintenta con
 * espera exponencial. `deliver` tiene que ser idempotente por `entry.id` (puede repetirse tras un corte).
 */
export class LoginOutbox {
  private readonly logger = new Logger('LoginOutbox');
  private readonly inFlight = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private flushing = false;
  readonly stats: OutboxStats = { delivered: 0, failed: 0, dead: 0 };

  constructor(
    private readonly store: LoginOutboxStore,
    private readonly deliver: (entry: OutboxEntry) => Promise<void>,
    private readonly options: OutboxOptions = DEFAULT_OUTBOX_OPTIONS,
  ) {}

  start(): void {
    this.timer ??= setInterval(() => void this.flush(), this.options.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const pending = await this.store.size().catch(() => 0);
    if (pending > 0) this.logger.warn(`Se detiene con ${pending} evento(s) de login pendientes`);
  }

  /** Anota el evento y hace el primer intento. Nunca lanza. */
  async push(entry: OutboxEntry): Promise<void> {
    this.inFlight.add(entry.id);
    try {
      const full = (await this.store.size()) >= this.options.maxPending;
      if (!full) await this.store.put(entry);
      await this.attempt(entry, full);
    } catch (error) {
      this.logger.error(`Outbox de login: ${messageOf(error)} (evento ${entry.id})`);
    } finally {
      this.inFlight.delete(entry.id);
    }
  }

  /** Reintenta los vencidos, del más antiguo al más nuevo. */
  async flush(now: number = Date.now()): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const due = (await this.store.list())
        .filter((entry) => entry.nextAttemptAt <= now && !this.inFlight.has(entry.id))
        .sort((a, b) => a.id.localeCompare(b.id));
      let failures = 0;
      for (const entry of due) {
        if (failures >= FAILURES_PER_PASS) break;
        this.inFlight.add(entry.id);
        try {
          failures = (await this.attempt(entry, false, now)) ? 0 : failures + 1;
        } finally {
          this.inFlight.delete(entry.id);
        }
      }
    } catch (error) {
      this.logger.warn(`Outbox de login: ${messageOf(error)}`);
    } finally {
      this.flushing = false;
    }
  }

  private async attempt(entry: OutboxEntry, full: boolean, now = Date.now()): Promise<boolean> {
    try {
      await this.deliver(entry);
    } catch (error) {
      await this.reschedule(entry, full, now, messageOf(error));
      return false;
    }
    this.stats.delivered += 1;
    await this.store.remove(entry.id);
    return true;
  }

  private async reschedule(
    entry: OutboxEntry,
    full: boolean,
    now: number,
    reason: string,
  ): Promise<void> {
    const attempts = entry.attempts + 1;
    this.stats.failed += 1;
    if (full || attempts >= this.options.maxAttempts) {
      this.stats.dead += 1;
      await this.store.deadLetter({ ...entry, attempts });
      await this.store.remove(entry.id);
      const { type, subject, provider } = entry.event;
      // Sin IP ni user agent: el log no es el lugar para esos datos.
      const cause = full ? 'outbox lleno' : attempts + ' intentos';
      this.logger.error(
        `login_event descartado (${cause}): ${reason} ` +
          JSON.stringify({ id: entry.id, type, subject, provider, occurredAt: entry.occurredAt }),
      );
      return;
    }
    const delay = Math.min(this.options.baseDelayMs * 2 ** (attempts - 1), this.options.maxDelayMs);
    await this.store.put({ ...entry, attempts, nextAttemptAt: now + delay });
    this.logger.error(
      `No se pudo registrar login_event (intento ${attempts}, evento ${entry.id}): ${reason} ` +
        JSON.stringify(this.stats),
    );
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'error');
