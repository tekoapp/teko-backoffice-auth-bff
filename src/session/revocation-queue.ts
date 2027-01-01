import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { REDIS_CLIENT } from '@konnectere/bff-kit';
import { SecurityAudit } from '../audit/security-audit.service.js';
import { createRetryStore, type PendingEntry } from '../common/retry-outbox.store.js';
import { DEFAULT_OUTBOX_OPTIONS, RetryOutbox } from '../common/retry-outbox.js';
import { uuidV7 } from '../common/uuid-v7.js';
import { ProviderRegistry } from '../providers/provider.registry.js';

export const REVOCATION_OUTBOX_KEY = 'knx:revoke-outbox';
export const REVOCATION_DEAD_LETTER_KEY = 'knx:revoke-outbox:dead';
const REVOKE_TIMEOUT_MS = 5000;

/** Token del IdP que hay que revocar. */
export interface IdpToken {
  provider: string;
  token: string;
  hint: 'refresh_token' | 'access_token';
}

/** `token`: revocar en el IdP. `user`: repetir el borrado de sesiones que falló. */
export type RevocationEntry = PendingEntry &
  (({ kind: 'token'; userId: string } & IdpToken) | { kind: 'user'; userId: string });

/** Refresh token de la sesión (o, sin él, el access token). `null` en sesiones sin tokens de IdP. */
export function idpTokenOf(session: unknown): (IdpToken & { userId: string }) | null {
  const s = session as {
    userId?: unknown;
    provider?: unknown;
    authMethod?: unknown;
    tokens?: { accessToken?: string; refreshToken?: string };
  } | null;
  if (s?.authMethod !== 'oidc' || typeof s.provider !== 'string') return null;
  const refresh = s.tokens?.refreshToken;
  const token = refresh ?? s.tokens?.accessToken;
  if (!token) return null;
  return {
    userId: typeof s.userId === 'string' ? s.userId : 'unknown',
    provider: s.provider,
    token,
    hint: refresh ? 'refresh_token' : 'access_token',
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Revocaciones con reintentos (mismo outbox que `login_event`): la revocación en el IdP (RFC 7009, con el cliente
 * OAuth del propio proveedor) nunca bloquea ni hace fallar la acción que la origina.
 */
@Injectable()
export class RevocationQueue implements OnModuleInit, OnModuleDestroy {
  private readonly outbox: RetryOutbox<RevocationEntry>;
  private revokeUser: ((userId: string) => Promise<unknown>) | undefined;

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly audit: SecurityAudit,
    @Optional() @Inject(REDIS_CLIENT) redis?: unknown,
  ) {
    const store = createRetryStore<RevocationEntry>(redis, {
      pending: REVOCATION_OUTBOX_KEY,
      dead: REVOCATION_DEAD_LETTER_KEY,
    });
    this.outbox = new RetryOutbox(store, (entry) => this.deliver(entry), DEFAULT_OUTBOX_OPTIONS, {
      logger: 'RevocationOutbox',
      name: 'Outbox de revocación',
      subject: 'evento de revocación',
      describe: (entry) => ({ kind: entry.kind, userId: entry.userId }),
      // El token no se guarda en la cola de descartados.
      toDeadLetter: (entry) => (entry.kind === 'token' ? { ...entry, token: '' } : entry),
      onDead: (entry) =>
        this.audit.emit({
          code: 'SESSION_REVOKED',
          outcome: 'failure',
          resource: `user:${entry.userId}`,
          detail: { reason: entry.kind === 'token' ? 'idp_revocation_failed' : 'store_failed' },
        }),
    });
  }

  onModuleInit(): void {
    this.outbox.start();
  }

  onModuleDestroy(): Promise<void> {
    return this.outbox.stop();
  }

  /** Quién borra las sesiones de un usuario al reintentar (lo registra `SessionRevoker`). */
  onUserRevocation(handler: (userId: string) => Promise<unknown>): void {
    this.revokeUser = handler;
  }

  /** Anota y hace el primer intento. Nunca lanza. */
  revokeToken(token: IdpToken & { userId: string }): Promise<void> {
    return this.outbox.push({ ...this.pending(), kind: 'token', ...token });
  }

  retryUser(userId: string): Promise<void> {
    return this.outbox.push({ ...this.pending(), kind: 'user', userId });
  }

  /** Reintenta ahora las vencidas (lo hace también el temporizador). */
  flushPending(now?: number): Promise<void> {
    return this.outbox.flush(now);
  }

  private pending(): PendingEntry {
    const now = Date.now();
    return { id: uuidV7(now), attempts: 0, nextAttemptAt: now };
  }

  private async deliver(entry: RevocationEntry): Promise<void> {
    if (entry.kind === 'user') {
      await this.revokeUser?.(entry.userId);
      return;
    }
    const { port } = this.registry.oidc(entry.provider);
    await withTimeout(port.revoke(entry.token, entry.hint), REVOKE_TIMEOUT_MS);
  }
}
