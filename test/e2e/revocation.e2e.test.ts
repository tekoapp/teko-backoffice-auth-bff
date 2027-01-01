import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRepository } from '../../src/admin/admin.repository.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { INTERNAL_KEYS } from '../../src/internal/service-token.verifier.js';
import { HTTP_FETCH } from '../../src/permissions/permissions.service.js';
import { OidcPortFactory } from '../../src/providers/oidc.port.js';
import { AuthRepository } from '../../src/repository/auth.repository.js';
import { RevocationQueue } from '../../src/session/revocation-queue.js';
import { JWT_KEY, testEnv } from '../support/env.js';
import {
  fakeJwt,
  FakeOidcPortFactory,
  FakeRedis,
  InMemoryAdminRepository,
  InMemoryAuthRepository,
} from '../support/fakes.js';
import {
  ADMIN_CLIENT,
  internalEnv,
  SCOPE_ADMIN,
  serviceToken,
  testKeyResolver,
} from '../support/service-auth.js';

const B = '/api/auth/v1';
const REVOKED = [{ token: 'refresh-1', hint: 'refresh_token' }];
const PENDING = 'knx:revoke-outbox';

async function boot(strategy: 'redis' | 'jwt') {
  const env = testEnv({
    ...internalEnv(),
    RATE_LIMIT_AUTH_MAX: '1000',
    ...(strategy === 'jwt'
      ? { SESSION_STRATEGY: 'jwt', SESSION_JWT_KEYS: `k1:${JWT_KEY}`, REDIS_URL: '' }
      : {}),
  });
  const auth = new InMemoryAuthRepository();
  const redis = new FakeRedis();
  const ports = new FakeOidcPortFactory(() => ({
    accessToken: fakeJwt({ resource_access: { crm: { roles: ['crm:contacts.read'] } } }),
    refreshToken: 'refresh-1',
    idToken: 'id-token-1',
    expiresIn: 300,
    idClaims: { sub: 'sub-1', email: 'ana@example.test', email_verified: true, name: 'Ana' },
  }));
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot({ env, redis })],
  })
    .overrideProvider(INTERNAL_KEYS)
    .useValue(await testKeyResolver())
    .overrideProvider(AuthRepository)
    .useValue(auth)
    .overrideProvider(AdminRepository)
    .useValue(new InMemoryAdminRepository(auth))
    .overrideProvider(OidcPortFactory)
    .useValue(ports)
    .overrideProvider(HTTP_FETCH)
    .useValue(vi.fn(async () => new Response('{}')))
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, 'test');
  await app.init();
  return { app, auth, redis, ports };
}

describe.each(['redis', 'jwt'] as const)(
  'revocación en el IdP (sesión %s con Redis)',
  (strategy) => {
    let h: Awaited<ReturnType<typeof boot>>;
    let http: ReturnType<typeof request>;
    let authorization: string;

    beforeEach(async () => {
      authorization = `Bearer ${await serviceToken({ clientId: ADMIN_CLIENT, scope: SCOPE_ADMIN })}`;
      h = await boot(strategy);
      http = request(h.app.getHttpServer());
    });
    afterEach(async () => {
      await h.app.close();
    });

    const cookiesOf = (res: request.Response): string =>
      ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
        .map((raw) => raw.split(';')[0] as string)
        .filter((pair) => !pair.endsWith('='))
        .join('; ');

    async function login(): Promise<{ cookie: string; userId: string }> {
      const start = await http.get(`${B}/login/keycloak`);
      const state = new URL(start.headers.location as string).searchParams.get('state') as string;
      const res = await http
        .get(`${B}/callback/keycloak`)
        .query({ code: 'abc', state })
        .set('Cookie', cookiesOf(start))
        .expect(302);
      const cookie = cookiesOf(res);
      const session = await http.get(`${B}/session`).set('Cookie', cookie).expect(200);
      return { cookie, userId: session.body.userId as string };
    }

    const admin = (path: string) =>
      http.post(`${B}/internal/users/${path}`).set('Authorization', authorization);
    const revoked = () => h.ports.ports.get('keycloak')!.state.revoked;

    it('deshabilitar revoca una vez en el IdP y la cookie anterior deja de servir', async () => {
      const { cookie, userId } = await login();

      const res = await admin(`${userId}/disable`).expect(200);

      expect(res.body).toEqual({ sessionsRevoked: 1 });
      await vi.waitFor(() => expect(revoked()).toEqual(REVOKED));
      await http.get(`${B}/session`).set('Cookie', cookie).expect(401);
      if (strategy === 'jwt') {
        expect([...h.redis.data.keys()].some((k) => k.startsWith('knx:sess:deny:'))).toBe(true);
      }
      await vi.waitFor(async () => expect(await h.redis.hlen(PENDING)).toBe(0));
    });

    it('revocar sesiones también revoca en el IdP', async () => {
      const { cookie, userId } = await login();

      await admin(`${userId}/sessions/revoke`).expect(200, { revoked: 1 });

      await vi.waitFor(() => expect(revoked()).toEqual(REVOKED));
      await http.get(`${B}/session`).set('Cookie', cookie).expect(401);
    });

    it('con el IdP caído la acción no se bloquea y la revocación se reintenta', async () => {
      const { cookie, userId } = await login();
      const port = h.ports.ports.get('keycloak')!;
      port.state.revokeError = new Error('IdP caído');

      await admin(`${userId}/disable`).expect(200);
      await http.get(`${B}/session`).set('Cookie', cookie).expect(401);
      await vi.waitFor(() => expect(revoked()).toHaveLength(1));
      expect(await h.redis.hlen(PENDING)).toBe(1);

      delete port.state.revokeError;
      await h.app.get(RevocationQueue).flushPending(Date.now() + 60_000);

      expect(revoked()).toHaveLength(2);
      expect(await h.redis.hlen(PENDING)).toBe(0);
    });
  },
);
