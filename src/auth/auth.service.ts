import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ForbiddenException,
} from '@nestjs/common';
import { SessionStore, type SessionHandle } from '@konnectere/bff-kit';
import { resolveReturnTo } from '../common/return-to.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { SecurityAudit } from '../audit/security-audit.service.js';
import { SessionRevoker } from '../admin/session-revoker.js';
import { LoginEventsService, type RequestMeta } from '../events/login-events.service.js';
import { InvalidCredentialsError } from '../providers/local.provider.js';
import { ProviderRegistry } from '../providers/provider.registry.js';
import type { PublicProvider } from '../providers/provider.types.js';
import { SecurityEvents } from '../security/security-events.service.js';
import type { SessionTtl } from '../session/session-policy.js';
import { SecuritySettings } from '../config/security-settings.js';
import { type AuthSession, toPublicSession, type PublicSession } from './auth-session.js';
import { SessionPermissions } from './session-permissions.js';
import { SessionWrites } from './session-writes.service.js';
import { buildLoginSession } from './login-session.js';
import { IdentityService } from './identity.service.js';
import { LoginStateService } from './login-state.service.js';
import { isProviderUnavailable, LoginError, type LoginErrorCode } from './login-error.js';

export interface LoginResult {
  handle: SessionHandle;
  session: PublicSession;
  returnTo: string;
}

export interface OidcCallbackInput {
  providerId: string;
  search: string;
  stateCookie: string | undefined;
  previousSid: string | undefined;
  meta: RequestMeta;
}

export interface LocalLoginInput {
  providerId: string | undefined;
  identifier: string;
  password: string;
  returnTo: string | undefined;
  previousSid: string | undefined;
  meta: RequestMeta;
}

export interface SessionResult {
  handle: SessionHandle;
  session: PublicSession;
}

/** Código de pantalla para el `error` que devuelve el IdP en el callback. */
function idpErrorCode(error: string): LoginErrorCode {
  if (error === 'access_denied') return 'access_denied';
  if (error === 'temporarily_unavailable' || error === 'server_error') {
    return 'provider_unavailable';
  }
  return 'login_failed';
}

const REVOKE_TIMEOUT_MS = 5000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly registry: ProviderRegistry,
    private readonly store: SessionStore,
    private readonly identities: IdentityService,
    private readonly events: LoginEventsService,
    private readonly loginState: LoginStateService,
    private readonly sessionPerms: SessionPermissions,
    private readonly revoker: SessionRevoker,
    private readonly security: SecuritySettings,
    private readonly securityEvents: SecurityEvents,
    private readonly audit: SecurityAudit,
    private readonly writes: SessionWrites,
  ) {}

  /** TTL de sesión vigente: la inactividad máxima de admin-bff (si está) acotada por el TTL absoluto. */
  private async policy(): Promise<SessionTtl> {
    const { absoluteTtlSeconds, idleTtlSeconds } = this.config.session;
    const idle = (await this.security.idleTtlSeconds()) ?? idleTtlSeconds;
    return { idleTtlSeconds: Math.min(idle, absoluteTtlSeconds), absoluteTtlSeconds };
  }

  listProviders(): PublicProvider[] {
    return this.registry.list();
  }

  private returnTo(raw: string | undefined): string {
    return resolveReturnTo(raw, {
      appBaseUrl: this.config.appBaseUrl,
      allowedOrigins: this.config.allowedReturnOrigins,
    });
  }

  // ---------------------------------------------------------------- OIDC

  /** Inicia Authorization Code + PKCE. Devuelve la URL del IdP y el valor sellado de la cookie de estado. */
  async beginOidcLogin(providerId: string, rawReturnTo: string | undefined) {
    const provider = this.registry.oidc(providerId);
    const returnTo = this.returnTo(rawReturnTo);
    const auth = await provider.begin();
    const cookie = await this.loginState.seal({
      providerId,
      state: auth.state,
      nonce: auth.nonce,
      codeVerifier: auth.codeVerifier,
      returnTo,
    });
    return { redirectUrl: auth.url.toString(), stateCookie: cookie };
  }

  async completeOidcLogin(input: OidcCallbackInput): Promise<LoginResult> {
    const { providerId, search, stateCookie, previousSid, meta } = input;
    const provider = this.registry.oidc(providerId);
    const fail = (code: LoginErrorCode, reason: string, subject = 'anonymous'): never => {
      this.recordFailure(providerId, 'oidc', subject, meta);
      throw new LoginError(code, reason);
    };
    const state = await this.loginState.open(stateCookie);
    if (!state || state.providerId !== providerId)
      return fail('invalid_state', 'Estado de login inválido o expirado');
    const params = new URLSearchParams(search);
    const idpError = params.get('error');
    if (idpError)
      return fail(idpErrorCode(idpError), `El proveedor rechazó el login (${idpError})`);
    if (params.get('state') !== state.state)
      return fail('invalid_state', 'Estado de login inválido o expirado');

    const result = await provider
      .complete(search, {
        codeVerifier: state.codeVerifier,
        state: state.state,
        nonce: state.nonce,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Callback ${providerId} falló: ${error instanceof Error ? error.message : 'error'}`,
        );
        const code = isProviderUnavailable(error) ? 'provider_unavailable' : 'login_failed';
        return fail(code, 'No se pudo completar el login');
      });
    const user = await this.identities
      .resolveUser(provider.config, result.identity, meta)
      .catch((error: unknown) => {
        if (error instanceof ForbiddenException) {
          this.recordFailure(providerId, 'oidc', result.identity.subject, meta);
        }
        throw error;
      });
    const resolution = await this.sessionPerms
      .resolve(
        {
          provider: provider.config,
          userId: user.id,
          subject: result.identity.subject,
          email: result.identity.email,
          claims: result.claims,
          accessToken: result.tokens.accessToken,
        },
        'all',
        undefined,
        { atLogin: true },
      )
      .catch(() => fail('login_failed', 'No se pudieron resolver los permisos', user.id));

    const now = Date.now();
    const data = buildLoginSession({
      userId: user.id,
      provider: providerId,
      authMethod: 'oidc',
      username: result.identity.username ?? result.identity.email ?? result.identity.subject,
      subject: result.identity.subject,
      email: result.identity.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      resolution,
      policy: await this.policy(),
      tokens: {
        accessToken: result.tokens.accessToken,
        ...(result.tokens.refreshToken ? { refreshToken: result.tokens.refreshToken } : {}),
        ...(result.tokens.idToken ? { idToken: result.tokens.idToken } : {}),
        accessTokenExpiresAt: now + result.tokens.expiresIn * 1000,
      },
    });
    const handle = await this.store.rotate(previousSid, data);
    await this.revoker.track(user.id, handle.sid);
    this.recordOidcLogin(user.id, { providerId, config: provider.config, result }, meta);
    return { handle, session: toPublicSession(handle.session), returnTo: state.returnTo };
  }

  private recordOidcLogin(
    userId: string,
    login: {
      providerId: string;
      config: { hierarchyClaimPaths?: { tenant?: string; group?: string; unit?: string } };
      result: { identity: { email?: string | undefined }; claims: unknown };
    },
    meta: RequestMeta,
  ): void {
    this.events.record({
      subject: userId,
      type: 'LOGIN',
      provider: login.providerId,
      method: 'oidc',
      ...meta,
    });
    this.securityEvents.afterLogin(userId, login.result.identity.email, meta, {
      config: login.config,
      claims: login.result.claims,
    });
  }

  private recordFailure(
    provider: string,
    method: 'oidc' | 'local',
    subject: string,
    meta: RequestMeta,
  ): void {
    this.events.record({ subject, type: 'LOGIN_FAILED', provider, method, ...meta });
  }

  // ---------------------------------------------------------------- local

  async loginLocal(input: LocalLoginInput): Promise<LoginResult> {
    const { identifier, password, previousSid, meta } = input;
    const returnTo = this.returnTo(input.returnTo);
    const provider = this.registry.local(input.providerId);
    const id = provider.config.id;
    const user = await provider.authenticate(identifier, password).catch((error: unknown) => {
      const subject =
        error instanceof InvalidCredentialsError ? (error.userId ?? 'anonymous') : 'anonymous';
      this.recordFailure(id, 'local', subject, meta);
      if (error instanceof InvalidCredentialsError && error.lock) {
        this.audit.loginLocked(error.userId, id, error.lock, meta);
      }
      throw error;
    });
    const resolution = await this.sessionPerms
      .resolve(
        {
          provider: provider.config,
          userId: user.id,
          subject: user.id,
          email: user.email ?? undefined,
        },
        'all',
        undefined,
        { atLogin: true },
      )
      .catch(() => {
        this.recordFailure(id, 'local', user.id, meta);
        throw new ForbiddenException('No se pudieron resolver los permisos');
      });
    const data = buildLoginSession({
      userId: user.id,
      provider: id,
      authMethod: 'local',
      username: user.username ?? user.email ?? user.id,
      subject: user.id,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      resolution,
      policy: await this.policy(),
      // Sin tokens de IdP: contrato de StoredSession cumplido con valores vacíos.
      tokens: { accessToken: '', accessTokenExpiresAt: 0 },
    });
    const handle = await this.store.rotate(previousSid, data);
    await this.revoker.track(user.id, handle.sid);
    this.events.record({ subject: user.id, type: 'LOGIN', provider: id, method: 'local', ...meta });
    this.securityEvents.afterLogin(user.id, user.email ?? undefined, meta);
    return { handle, session: toPublicSession(handle.session), returnTo };
  }

  async requestPasswordReset(
    providerId: string | undefined,
    identifier: string,
    meta: RequestMeta = {},
  ): Promise<void> {
    const provider = this.registry.local(providerId);
    const userId = await provider.requestPasswordReset(identifier);
    // Solo se audita si el usuario existe; la respuesta HTTP sigue sin revelarlo.
    if (userId) {
      this.audit.passwordResetRequested(userId, provider.config.id, meta);
    }
  }

  async resetPassword(
    providerId: string | undefined,
    token: string,
    password: string,
    meta: RequestMeta,
  ): Promise<void> {
    const provider = this.registry.local(providerId);
    const userId = await provider.resetPassword(token, password);
    void this.securityEvents.passwordChanged(userId);
    this.audit.passwordChanged(userId, provider.config.id, meta);
    this.events.record({
      subject: userId,
      type: 'PASSWORD_RESET',
      provider: provider.config.id,
      method: 'local',
      ...meta,
    });
  }

  // ---------------------------------------------------------------- sesión

  /** Devuelve la sesión vigente, refrescando tokens/permisos si hace falta y deslizando el vencimiento. */
  async currentSession(
    sid: string,
    stored: AuthSession,
    meta: RequestMeta,
  ): Promise<SessionResult> {
    let session = stored;
    const skewMs = this.config.session.tokenRefreshSkewSeconds * 1000;
    const canRefresh = session.authMethod === 'oidc' && Boolean(session.tokens.refreshToken);
    if (canRefresh && session.tokens.accessTokenExpiresAt - skewMs <= Date.now()) {
      session = await this.refreshTokens(sid, session, meta);
    } else {
      session = await this.sessionPerms.reloadStale(session);
    }
    return this.writes.slide(sid, session, await this.policy());
  }

  /** Refresh explícito: siempre usa el refresh token. 400 si la sesión no lo tiene. */
  async refresh(sid: string, stored: AuthSession, meta: RequestMeta): Promise<SessionResult> {
    if (stored.authMethod !== 'oidc' || !stored.tokens.refreshToken) {
      throw new BadRequestException('La sesión no tiene refresh token (sólo aplica a OIDC)');
    }
    const session = await this.refreshTokens(sid, stored, meta);
    return this.writes.slide(sid, session, await this.policy());
  }

  /** Recarga forzada de permisos (base de datos y endpoint). */
  async refreshPermissions(sid: string, stored: AuthSession): Promise<SessionResult> {
    const session = await this.sessionPerms.apply(stored, 'reload');
    return this.writes.slide(sid, session, await this.policy());
  }

  async logout(sid: string, stored: AuthSession, meta: RequestMeta): Promise<string | null> {
    const session = await this.writes.destroy(sid, stored);
    this.events.record({
      subject: session.userId,
      type: 'LOGOUT',
      provider: session.provider,
      method: session.authMethod,
      ...meta,
    });
    if (session.authMethod !== 'oidc') return null;
    await this.revokeAtIdp(session);
    try {
      const provider = this.registry.oidc(session.provider);
      if (!provider.config.endSession) return null;
      const url = await provider.port.endSessionUrl({
        ...(session.tokens.idToken ? { idTokenHint: session.tokens.idToken } : {}),
        postLogoutRedirectUri: this.config.postLogoutRedirectUri,
      });
      return url ? url.toString() : null;
    } catch (error) {
      this.logger.warn(
        `No se pudo armar endSessionUrl: ${error instanceof Error ? error.message : 'error'}`,
      );
      return null;
    }
  }

  /** Revoca en el IdP el refresh token (o, sin él, el access token). Best-effort: el logout local ya está hecho. */
  private async revokeAtIdp(session: AuthSession): Promise<void> {
    const { refreshToken, accessToken } = session.tokens;
    const token = refreshToken ?? accessToken;
    if (!token) return;
    try {
      const { port } = this.registry.oidc(session.provider);
      await withTimeout(
        port.revoke(token, refreshToken ? 'refresh_token' : 'access_token'),
        REVOKE_TIMEOUT_MS,
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo revocar el token en ${session.provider}: ${error instanceof Error ? error.message : 'error'}`,
      );
    }
  }

  /** Refresh de tokens de la sesión (lo usa también la API interna); persiste lo refrescado. */
  refreshTokens(sid: string, session: AuthSession, meta: RequestMeta): Promise<AuthSession> {
    return this.writes.refresh(sid, session, meta);
  }
}
