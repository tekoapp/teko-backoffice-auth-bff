import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { SessionStore, type SessionHandle } from '@konnectere/bff-kit';
import { KeyedLock } from '../common/keyed-lock.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { LoginEventsService, type RequestMeta } from '../events/login-events.service.js';
import { ProviderRegistry } from '../providers/provider.registry.js';
import { isRefreshRejected } from '../providers/refresh-rejection.js';
import { slidingExpiry, type SessionTtl } from '../session/session-policy.js';
import { type AuthSession, toPublicSession, type PublicSession } from './auth-session.js';
import { SessionPermissions } from './session-permissions.js';
import { SessionError, sessionNotFound, type SessionErrorCode } from './session-error.js';

function tokensChanged(before: AuthSession, after: AuthSession): boolean {
  return (
    before.tokens.accessToken !== after.tokens.accessToken ||
    before.tokens.accessTokenExpiresAt !== after.tokens.accessTokenExpiresAt
  );
}

/**
 * Escrituras sobre una sesión existente. Refresh, deslizamiento y logout de un mismo `sid` leen y escriben de a uno:
 * así el refresh token se usa una sola vez y una escritura atrasada no pisa ni revive la sesión.
 */
@Injectable()
export class SessionWrites {
  private readonly logger = new Logger(SessionWrites.name);
  private readonly refreshing = new Map<string, Promise<AuthSession>>();
  private readonly locks = new KeyedLock();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly registry: ProviderRegistry,
    private readonly store: SessionStore,
    private readonly events: LoginEventsService,
    private readonly sessionPerms: SessionPermissions,
  ) {}

  /**
   * Refresca los tokens del IdP de la sesión, recalcula permisos y persiste sin deslizar el vencimiento, todo con el
   * lock del `sid`: relee lo guardado y, si otro pedido ya refrescó, devuelve eso sin volver a usar el refresh token.
   * Si el IdP lo rechaza destruye la sesión y lanza 401 genérico.
   */
  refresh(sid: string, session: AuthSession, meta: RequestMeta): Promise<AuthSession> {
    const inFlight = this.refreshing.get(sid);
    if (inFlight) return inFlight;
    const promise = this.locks
      .run(sid, async () => {
        const current = await this.requireStored(sid);
        if (tokensChanged(session, current)) return current;
        const updated = await this.doRefresh(sid, current, meta);
        // Una revocación administrativa pudo borrarla mientras respondía el IdP.
        await this.requireStored(sid);
        return (await this.store.touch(sid, updated)).session as AuthSession;
      })
      .finally(() => this.refreshing.delete(sid));
    this.refreshing.set(sid, promise);
    return promise;
  }

  private async doRefresh(
    sid: string,
    session: AuthSession,
    meta: RequestMeta,
  ): Promise<AuthSession> {
    const fail = async (
      reason: string,
      code: SessionErrorCode = 'SESSION_REFRESH_REJECTED',
    ): Promise<never> => {
      await this.store.destroy(sid);
      this.events.record({
        subject: session.userId,
        type: 'REFRESH_FAILED',
        provider: session.provider,
        method: 'oidc',
        ...meta,
      });
      throw new SessionError(code, reason);
    };
    const refreshToken = session.tokens.refreshToken;
    if (!refreshToken) return fail('Sesión sin refresh token', 'SESSION_NO_REFRESH_TOKEN');
    let result;
    try {
      result = await this.registry.oidc(session.provider).refresh(refreshToken);
    } catch (error) {
      this.logger.warn(
        `Refresh falló (${session.provider}): ${error instanceof Error ? error.message : 'error'}`,
      );
      if (isRefreshRejected(error)) return fail('No se pudo refrescar la sesión');
      // El IdP no respondió bien: la sesión y sus tokens quedan como estaban para reintentar.
      throw new SessionError(
        'IDP_UNAVAILABLE',
        'El proveedor de identidad no está disponible',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (result.identity.subject !== session.subject)
      return fail('El token refrescado pertenece a otro sujeto');
    const now = Date.now();
    const updated: AuthSession = {
      ...session,
      tokens: {
        accessToken: result.tokens.accessToken,
        refreshToken: result.tokens.refreshToken ?? refreshToken,
        ...((result.tokens.idToken ?? session.tokens.idToken)
          ? { idToken: (result.tokens.idToken ?? session.tokens.idToken) as string }
          : {}),
        accessTokenExpiresAt: now + result.tokens.expiresIn * 1000,
      },
    };
    const provider = this.registry.get(session.provider);
    const resolution = await this.sessionPerms.resolve(
      {
        provider: provider.config,
        userId: session.userId,
        subject: session.subject,
        email: session.email,
        claims: result.claims,
        accessToken: result.tokens.accessToken,
      },
      'all',
      session,
    );
    return this.sessionPerms.withResolution(updated, resolution);
  }

  /** Desliza el vencimiento sin perder los tokens que otro pedido haya refrescado. */
  slide(
    sid: string,
    session: AuthSession,
    policy: SessionTtl,
  ): Promise<{ handle: SessionHandle; session: PublicSession }> {
    return this.locks.run(sid, async () => {
      const current = await this.requireStored(sid);
      // Con redis manda lo guardado si otro pedido ya refrescó; con jwt el estado vigente es el recibido.
      const base =
        this.config.session.strategy === 'redis' && tokensChanged(session, current)
          ? current
          : session;
      const next: AuthSession = {
        ...base,
        expiresAt: slidingExpiry(base.createdAt, policy, Date.now()),
      };
      const handle = await this.store.touch(sid, next);
      return { handle, session: toPublicSession(handle.session) };
    });
  }

  /** Destruye la sesión y devuelve su último estado (el id token vigente para el logout del IdP). */
  destroy(sid: string, fallback: AuthSession): Promise<AuthSession> {
    return this.locks.run(sid, async () => {
      const latest = (await this.store.get(sid)) as AuthSession | null;
      await this.store.destroy(sid);
      return latest ?? fallback;
    });
  }

  private async requireStored(sid: string): Promise<AuthSession> {
    const stored = (await this.store.get(sid)) as AuthSession | null;
    if (!stored) throw sessionNotFound();
    return stored;
  }
}
