import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { SecurityAudit } from '../audit/security-audit.service.js';
import { uuidV7 } from '../common/uuid-v7.js';
import { AuthRepository, type LoginEventInput } from '../repository/auth.repository.js';
import { LoginOutbox } from './login-outbox.js';
import {
  LOGIN_OUTBOX_STORE,
  type LoginOutboxStore,
  MemoryOutboxStore,
  type OutboxEntry,
} from './login-outbox.store.js';

/** Tipo de `login_event` -> código del catálogo de auditoría (§1.A). */
const AUDIT_CODE: Record<
  LoginEventInput['type'],
  { code: string; outcome: 'success' | 'failure' }
> = {
  LOGIN: { code: 'LOGIN_SUCCEEDED', outcome: 'success' },
  LOGOUT: { code: 'LOGOUT', outcome: 'success' },
  LOGIN_FAILED: { code: 'LOGIN_FAILED', outcome: 'failure' },
  REFRESH_FAILED: { code: 'SESSION_EXPIRED', outcome: 'failure' },
  PASSWORD_RESET: { code: 'PASSWORD_RESET_COMPLETED', outcome: 'success' },
};

export interface RequestMeta {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
  /** Id de dispositivo de la cookie `knx_did` (no se persiste en login_event). */
  deviceId?: string | undefined;
  /** La cookie de dispositivo no existía: primer login visto desde este navegador. */
  newDevice?: boolean | undefined;
}

/**
 * Auditoría append-only. No bloquea el login: cada evento pasa por un outbox (Redis, o memoria sin Redis) y se
 * reintenta hasta que la base lo acepta. El id del evento es la clave de idempotencia.
 */
@Injectable()
export class LoginEventsService implements OnModuleInit, OnModuleDestroy {
  private readonly outbox: LoginOutbox;

  constructor(
    private readonly repo: AuthRepository,
    @Optional() private readonly audit?: SecurityAudit,
    @Optional() @Inject(LOGIN_OUTBOX_STORE) store?: LoginOutboxStore,
  ) {
    this.outbox = new LoginOutbox(store ?? new MemoryOutboxStore(), (entry) => this.deliver(entry));
  }

  onModuleInit(): void {
    this.outbox.start();
  }

  onModuleDestroy(): Promise<void> {
    return this.outbox.stop();
  }

  record(event: LoginEventInput & Pick<RequestMeta, 'deviceId' | 'newDevice'>): void {
    const { deviceId: _deviceId, newDevice, ...rest } = event;
    const now = Date.now();
    void this.outbox.push({
      id: uuidV7(now),
      event: { ...rest, userAgent: event.userAgent?.slice(0, 512) },
      occurredAt: new Date(now).toISOString(),
      ...(event.type === 'LOGIN' && newDevice ? { newDeviceEventId: uuidV7(now) } : {}),
      attempts: 0,
      nextAttemptAt: now,
    });
  }

  /** Reintenta ahora los eventos vencidos (lo hace también el temporizador). */
  flushPending(now?: number): Promise<void> {
    return this.outbox.flush(now);
  }

  private async deliver(entry: OutboxEntry): Promise<void> {
    await this.repo.recordLoginEvent({
      ...entry.event,
      id: entry.id,
      createdAt: new Date(entry.occurredAt),
    });
    this.emitAudit(entry);
  }

  /** Además de `login_event`, el mismo hecho viaja al centro de auditoría (outbox del kit). */
  private emitAudit(entry: OutboxEntry): void {
    const { event, id, occurredAt, newDeviceEventId } = entry;
    const mapped = AUDIT_CODE[event.type];
    const known = event.subject !== 'anonymous' && event.subject.length > 0;
    this.audit?.emit({
      eventId: id,
      occurredAt,
      code: mapped.code,
      outcome: mapped.outcome,
      ...(known ? { userId: event.subject } : {}),
      meta: event,
      detail: {
        ...(event.provider ? { provider: event.provider } : {}),
        ...(event.method ? { method: event.method } : {}),
        ...(event.type === 'LOGIN_FAILED' ? { reason: 'rejected' } : {}),
        ...(event.type === 'REFRESH_FAILED' ? { reason: 'refresh_failed' } : {}),
      },
    });
    if (newDeviceEventId) {
      this.audit?.emit({
        eventId: newDeviceEventId,
        occurredAt,
        code: 'NEW_DEVICE',
        outcome: 'success',
        userId: event.subject,
        meta: event,
        detail: { ...(event.provider ? { provider: event.provider } : {}) },
      });
    }
  }
}
