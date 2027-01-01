import { describe, expect, it, vi } from 'vitest';
import { SessionRevoker } from '../admin/session-revoker.js';
import type { SecurityAudit } from '../audit/security-audit.service.js';
import type { AppConfig } from '../config/app-config.js';
import type { ProviderRegistry } from '../providers/provider.registry.js';
import { FakeRedis } from '../../test/support/fakes.js';
import {
  idpTokenOf,
  REVOCATION_DEAD_LETTER_KEY,
  REVOCATION_OUTBOX_KEY,
  RevocationQueue,
} from './revocation-queue.js';

const token = { userId: 'u1', provider: 'guardian', token: 'r-1', hint: 'refresh_token' as const };
const DAY = 24 * 3600 * 1000;

function queue(revoke: () => Promise<void>) {
  const redis = new FakeRedis();
  const emit = vi.fn();
  const registry = { oidc: () => ({ port: { revoke } }) } as unknown as ProviderRegistry;
  return {
    redis,
    emit,
    sut: new RevocationQueue(registry, { emit } as unknown as SecurityAudit, redis),
  };
}

describe('idpTokenOf', () => {
  it('prefiere el refresh token e ignora las sesiones sin tokens de IdP', () => {
    const base = { userId: 'u1', provider: 'guardian', authMethod: 'oidc' };
    expect(idpTokenOf({ ...base, tokens: { accessToken: 'a', refreshToken: 'r-1' } })).toEqual(
      token,
    );
    expect(idpTokenOf({ ...base, tokens: { accessToken: 'a' } })?.hint).toBe('access_token');
    expect(idpTokenOf({ ...base, authMethod: 'local', tokens: { accessToken: '' } })).toBeNull();
    expect(idpTokenOf(null)).toBeNull();
  });
});

describe('RevocationQueue', () => {
  it('al agotar los intentos aparta la entrada sin el token y audita el fallo', async () => {
    const { sut, redis, emit } = queue(() => Promise.reject(new Error('IdP caído')));

    await sut.revokeToken(token);
    for (let i = 1; i <= 300; i += 1) await sut.flushPending(Date.now() + i * DAY);

    expect(await redis.hlen(REVOCATION_OUTBOX_KEY)).toBe(0);
    const [dead] = await redis.hvals(REVOCATION_DEAD_LETTER_KEY);
    expect(dead).not.toContain('r-1');
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SESSION_REVOKED', outcome: 'failure' }),
    );
  });

  it('un borrado de sesiones fallido se repite hasta que el almacén responde', async () => {
    const { sut, redis } = queue(() => Promise.resolve());
    const handler = vi.fn().mockRejectedValueOnce(new Error('redis')).mockResolvedValue(1);
    sut.onUserRevocation(handler);

    await sut.retryUser('u1');
    await sut.flushPending(Date.now() + 60_000);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(await redis.hlen(REVOCATION_OUTBOX_KEY)).toBe(0);
  });

  it('el borrado durante la ventana sin índice también manda a revocar el token', async () => {
    const redis = new FakeRedis();
    const revokeToken = vi.fn().mockResolvedValue(undefined);
    const config = { session: { strategy: 'redis', absoluteTtlSeconds: 60 } } as AppConfig;
    const revoker = new SessionRevoker(config, redis, undefined, {
      revokeToken,
      onUserRevocation: vi.fn(),
    } as unknown as RevocationQueue);
    redis.data.set(
      'knx:sess:old',
      JSON.stringify({
        userId: 'u1',
        provider: 'guardian',
        authMethod: 'oidc',
        tokens: { refreshToken: 'r-1' },
      }),
    );

    await expect(revoker.revokeUser('u1')).resolves.toBe(1);

    expect(revokeToken).toHaveBeenCalledWith(token);
  });
});
