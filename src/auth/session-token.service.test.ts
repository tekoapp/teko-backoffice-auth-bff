import { UnauthorizedException } from '@nestjs/common';
import type { SessionStore } from '@konnectere/bff-kit';
import { describe, expect, it, vi } from 'vitest';
import type { SecurityAudit } from '../audit/security-audit.service.js';
import { loadConfig } from '../config/app-config.js';
import { testEnv } from '../../test/support/env.js';
import type { AuthSession } from './auth-session.js';
import type { AuthService } from './auth.service.js';
import { SESSION_TOKEN_REFRESHED, SessionTokenService } from './session-token.service.js';

const config = loadConfig(testEnv({ TOKEN_REFRESH_SKEW_SECONDS: '60' }));

function session(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    sid: 's',
    userId: 'u1',
    provider: 'keycloak',
    authMethod: 'oidc',
    username: 'ana',
    subject: 'sub',
    roles: [],
    permissions: [],
    createdAt: Date.now(),
    expiresAt: Date.now() + 3_600_000,
    tokens: {
      accessToken: 'old',
      refreshToken: 'r1',
      accessTokenExpiresAt: Date.now() + 30_000,
    },
    ...overrides,
  } as AuthSession;
}

function setup(stored: AuthSession | null, refresh?: () => Promise<AuthSession>) {
  const store = { get: vi.fn(async () => stored), touch: vi.fn(async () => ({})) };
  const auth = { refreshTokens: vi.fn(refresh ?? (async () => stored as AuthSession)) };
  const audit = { emit: vi.fn() };
  const service = new SessionTokenService(
    config,
    store as unknown as SessionStore,
    auth as unknown as AuthService,
    audit as unknown as SecurityAudit,
  );
  return { service, store, auth, audit };
}

describe('SessionTokenService', () => {
  it('vence dentro del skew: delega el refresh (que persiste) y audita sin el token', async () => {
    const current = session();
    const refreshed = session({
      tokens: { accessToken: 'new', refreshToken: 'r2', accessTokenExpiresAt: 9e12 },
    });
    const { service, store, audit } = setup(current, async () => refreshed);
    const result = await service.forService('sid-0123456789abcdef', 'u1', 'acme-bff', {
      ip: '10.0.0.1',
    });
    expect(result).toEqual({ accessToken: 'new', accessTokenExpiresAt: 9e12 });
    // Persiste AuthService dentro del lock de la sesión: este servicio no escribe.
    expect(store.touch).not.toHaveBeenCalled();
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        code: SESSION_TOKEN_REFRESHED,
        outcome: 'success',
        actor: 'service:acme-bff',
        resource: 'user:u1',
        detail: { channel: 'm2m', provider: 'keycloak', refreshed: true },
      }),
    );
    expect(JSON.stringify(audit.emit.mock.calls)).not.toMatch(/new|r2|sid-0123/);
  });

  it('token vigente: lo devuelve sin refrescar ni escribir', async () => {
    const current = session({
      tokens: { accessToken: 'ok', refreshToken: 'r1', accessTokenExpiresAt: Date.now() + 600_000 },
    });
    const { service, store, auth } = setup(current);
    expect((await service.forService('x', 'u1', 'acme-bff', {})).accessToken).toBe('ok');
    expect(auth.refreshTokens).not.toHaveBeenCalled();
    expect(store.touch).not.toHaveBeenCalled();
  });

  it('usuario distinto al de la sesión: como si no existiera y sin refrescar', async () => {
    const { service, auth, audit } = setup(session());
    await expect(service.forService('x', 'u2', 'a', {})).rejects.toMatchObject({
      code: 'SESSION_NOT_FOUND',
    });
    expect(auth.refreshTokens).not.toHaveBeenCalled();
    expect(audit.emit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied' }));
  });

  it('errores con code: sin sesión, local, 401 sin refresh token o con refresh rechazado', async () => {
    await expect(setup(null).service.forService('x', 'u1', 'a', {})).rejects.toMatchObject({
      code: 'SESSION_NOT_FOUND',
    });
    await expect(
      setup(session({ authMethod: 'local' })).service.forService('x', 'u1', 'a', {}),
    ).rejects.toMatchObject({ code: 'SESSION_WITHOUT_IDP_TOKEN' });
    await expect(
      setup(session({ tokens: { accessToken: 'a', accessTokenExpiresAt: 0 } })).service.forService(
        'x',
        'u1',
        'a',
        {},
      ),
    ).rejects.toMatchObject({ code: 'SESSION_NO_REFRESH_TOKEN' });
    const rejected = setup(session(), async () => {
      throw new UnauthorizedException('No se pudo refrescar la sesión');
    });
    await expect(rejected.service.forService('x', 'u1', 'a', {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(rejected.store.touch).not.toHaveBeenCalled();
    expect(rejected.audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'failure',
        detail: expect.objectContaining({ reason: 'refresh_failed' }),
      }),
    );
  });
});
