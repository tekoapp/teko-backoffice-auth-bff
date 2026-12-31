import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { SessionStore } from '@konnectere/bff-kit';
import { SecurityAudit } from '../audit/security-audit.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import type { RequestMeta } from '../events/login-events.service.js';
import type { AuthSession } from './auth-session.js';
import { AuthService } from './auth.service.js';
import { SessionError, sessionNotFound } from './session-error.js';

/** Token del IdP de una sesión, para un BFF con delegación (refresh M2M). */
export interface SessionTokenResult {
  accessToken: string;
  /** Vencimiento del access token (epoch ms). */
  accessTokenExpiresAt: number;
}

/** Código de auditoría del refresh M2M del token de sesión (fuera del catálogo base de contracts). */
export const SESSION_TOKEN_REFRESHED = 'SESSION_TOKEN_REFRESHED';

type Outcome = 'success' | 'failure' | 'denied';

/**
 * Refresh M2M del token de sesión (`POST /internal/session/refresh`). El `userId` que afirma el llamador tiene que
 * ser el de la sesión; si no, responde igual que si no existiera.
 * Devuelve el access token vigente; si venció o vence dentro de `TOKEN_REFRESH_SKEW_SECONDS` lo refresca con el
 * refresh token del IdP (misma lógica y lock por sesión que `/session`, que persiste sin deslizar su
 * vencimiento (la actividad del usuario la desliza el shell, no un servicio). Con `SESSION_STRATEGY=jwt` la
 * escritura no llega al navegador (la cookie es el estado): el proxy cachea el token por sesión.
 * Errores sin detalles del IdP, con `code` estable (`SessionErrorCode`): 400 sesión local; 401 sin sesión, sin
 * refresh token o refresh rechazado (en ese caso la sesión se destruye, igual que en `/refresh`).
 */
@Injectable()
export class SessionTokenService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly store: SessionStore,
    private readonly auth: AuthService,
    private readonly audit: SecurityAudit,
  ) {}

  async forService(
    sid: string,
    userId: string,
    serviceId: string | undefined,
    meta: RequestMeta,
  ): Promise<SessionTokenResult> {
    const record = (
      outcome: Outcome,
      detail: Record<string, string | boolean>,
      session?: AuthSession,
    ): void => this.record({ serviceId, meta, outcome, detail, session });

    const stored = (await this.store.get(sid)) as AuthSession | null;
    if (!stored) {
      record('failure', { reason: 'not_found' });
      throw sessionNotFound();
    }
    if (stored.userId !== userId) {
      record('denied', { reason: 'user_mismatch' }, stored);
      throw sessionNotFound();
    }
    if (stored.authMethod !== 'oidc') {
      record('denied', { reason: 'local_session' }, stored);
      throw new SessionError(
        'SESSION_WITHOUT_IDP_TOKEN',
        'La sesión es de un proveedor local: no tiene token de IdP para reenviar',
        HttpStatus.BAD_REQUEST,
      );
    }
    const skewMs = this.config.session.tokenRefreshSkewSeconds * 1000;
    const { tokens } = stored;
    if (tokens.accessToken && tokens.accessTokenExpiresAt - skewMs > Date.now()) {
      record('success', { refreshed: false }, stored);
      return { accessToken: tokens.accessToken, accessTokenExpiresAt: tokens.accessTokenExpiresAt };
    }
    if (!tokens.refreshToken) {
      record('denied', { reason: 'no_refresh_token' }, stored);
      throw new SessionError('SESSION_NO_REFRESH_TOKEN', 'La sesión no tiene refresh token');
    }
    let session: AuthSession;
    try {
      session = await this.auth.refreshTokens(sid, stored, meta);
    } catch (error) {
      record('failure', { reason: 'refresh_failed' }, stored);
      throw error;
    }
    record('success', { refreshed: true }, session);
    return {
      accessToken: session.tokens.accessToken,
      accessTokenExpiresAt: session.tokens.accessTokenExpiresAt,
    };
  }

  /** Nunca lleva el token ni el `sid`: solo servicio, usuario, proveedor y motivo. */
  private record(event: {
    serviceId: string | undefined;
    meta: RequestMeta;
    outcome: Outcome;
    detail: Record<string, string | boolean>;
    session: AuthSession | undefined;
  }): void {
    const { serviceId, meta, outcome, detail, session } = event;
    this.audit.emit({
      code: SESSION_TOKEN_REFRESHED,
      outcome,
      ...(serviceId ? { actor: `service:${serviceId}` } : {}),
      ...(session ? { resource: `user:${session.userId}` } : {}),
      meta,
      detail: { channel: 'm2m', ...(session ? { provider: session.provider } : {}), ...detail },
    });
  }
}
