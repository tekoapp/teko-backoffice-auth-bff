import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { Notifier } from '../../src/providers/local.provider.js';
import { OidcPortFactory, type OidcTokenSet } from '../../src/providers/oidc.port.js';
import { INTERNAL_KEYS } from '../../src/internal/service-token.verifier.js';
import { AuthRepository } from '../../src/repository/auth.repository.js';
import { testEnv } from '../support/env.js';
import {
  FakeOidcPortFactory,
  FakeRedis,
  InMemoryAuthRepository,
  fakeJwt,
} from '../support/fakes.js';
import { internalEnv, serviceToken, testKeyResolver } from '../support/service-auth.js';

const B = '/api/auth/v1';
const ORIGIN = 'http://localhost:5173';
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

interface Harness {
  app: NestExpressApplication;
  redis: FakeRedis;
  ports: FakeOidcPortFactory;
}

async function boot(): Promise<Harness> {
  const env = testEnv({
    RATE_LIMIT_AUTH_MAX: '1000',
    // Mayor que la vigencia del token: cada lectura de la sesión necesita refrescar.
    TOKEN_REFRESH_SKEW_SECONDS: '600',
    ...internalEnv(),
  });
  const redis = new FakeRedis();
  const ports = new FakeOidcPortFactory((cfg) => ({
    accessToken: fakeJwt({}),
    refreshToken: 'refresh-1',
    idToken: 'id-token-1',
    expiresIn: 300,
    idClaims: { sub: `${cfg.id}-sub-1` },
  }));
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot({ env, redis })],
  })
    .overrideProvider(INTERNAL_KEYS)
    .useValue(await testKeyResolver())
    .overrideProvider(AuthRepository)
    .useValue(new InMemoryAuthRepository())
    .overrideProvider(OidcPortFactory)
    .useValue(ports)
    .overrideProvider(Notifier)
    .useValue({ sendPasswordReset: async () => ({ delivered: true }) })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, 'test');
  await app.init();
  return { app, redis, ports };
}

describe('refresh, deslizamiento y logout de una misma sesión', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;
  let cookies: string;
  let csrf: string;
  let sid: string;
  /** El IdP responde recién cuando se libera: deja el refresh "en vuelo". */
  let release: () => void;
  let used: string[];

  beforeEach(async () => {
    h = await boot();
    await h.app.listen(0);
    http = request(h.app.getHttpServer());
    const start = await http.get(`${B}/login/keycloak`);
    const loginCookie = (start.headers['set-cookie'] as unknown as string[])
      .map((c) => c.split(';')[0] as string)
      .join('; ');
    const state = new URL(start.headers.location as string).searchParams.get('state') as string;
    const callback = await http
      .get(`${B}/callback/keycloak`)
      .query({ code: 'x', state })
      .set('Cookie', loginCookie);
    const pairs = (callback.headers['set-cookie'] as unknown as string[])
      .map((c) => c.split(';')[0] as string)
      .filter((c) => !c.endsWith('='));
    cookies = pairs.join('; ');
    sid = (pairs.find((c) => c.startsWith('knx_sid=')) as string).split('=')[1] as string;
    csrf = (pairs.find((c) => c.startsWith('knx_csrf=')) as string).split('=')[1] as string;

    const port = h.ports.ports.get('keycloak')!;
    const gate = new Promise<void>((resolve) => (release = resolve));
    used = [];
    port.refresh = async (token: string): Promise<OidcTokenSet> => {
      used.push(token);
      await gate;
      return {
        accessToken: fakeJwt({ n: used.length }),
        refreshToken: `refresh-${used.length + 1}`,
        expiresIn: 900,
        idClaims: { sub: 'keycloak-sub-1' },
      };
    };
  });
  afterEach(async () => {
    await h.app.close();
  });

  const stored = () => {
    const [key] = h.redis.sessionKeys();
    return key
      ? (JSON.parse(h.redis.data.get(key) as string) as { tokens: { refreshToken: string } })
      : null;
  };
  const session = () =>
    http
      .get(`${B}/session`)
      .set('Cookie', cookies)
      .then((r) => r);
  const serviceRefresh = async () => {
    const [key] = h.redis.sessionKeys();
    const { userId } = JSON.parse(h.redis.data.get(key as string) as string) as { userId: string };
    return http
      .post(`${B}/internal/session/refresh`)
      .set('Authorization', `Bearer ${await serviceToken()}`)
      .send({ sid, userId });
  };

  it('pedidos simultáneos usan el refresh token una sola vez y queda persistido el nuevo', async () => {
    const pending = [session(), serviceRefresh()];
    await pause();

    release();
    const results = await Promise.all(pending);

    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(used).toEqual(['refresh-1']);
    expect(stored()?.tokens.refreshToken).toBe('refresh-2');
  });

  it('un logout durante el refresh espera su turno y la sesión no reaparece', async () => {
    const refreshing = serviceRefresh();
    await pause();
    const logout = http
      .post(`${B}/logout`)
      .set('Cookie', cookies)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', csrf)
      .then((r) => r);
    await pause();

    release();
    const [, out] = await Promise.all([refreshing, logout]);
    await pause();

    expect(out.status).toBe(200);
    expect(h.redis.sessionKeys()).toHaveLength(0);
  });
});
