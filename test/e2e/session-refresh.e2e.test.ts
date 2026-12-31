import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIT_EVENT_SINK,
  DataAuditService,
  type AuditEventDraft,
  type AuditEventSink,
} from '@konnectere/bff-kit';
import { AppModule } from '../../src/app.module.js';
import { SESSION_TOKEN_REFRESHED } from '../../src/auth/session-token.service.js';
import { INTERNAL_KEYS } from '../../src/internal/service-token.verifier.js';
import { configureApp } from '../../src/bootstrap.js';
import { Notifier, PasswordService } from '../../src/providers/local.provider.js';
import { OidcPortFactory } from '../../src/providers/oidc.port.js';
import { AuthRepository } from '../../src/repository/auth.repository.js';
import { JWT_KEY, testEnv } from '../support/env.js';
import {
  FakeOidcPortFactory,
  FakeRedis,
  InMemoryAuthRepository,
  fakeJwt,
  rejectedByIdp,
} from '../support/fakes.js';
import { internalEnv, serviceToken, testKeyResolver } from '../support/service-auth.js';

const B = '/api/auth/v1';
const REFRESH = `${B}/internal/session/refresh`;
const GOOD = 'Correcta-123456!';

class RecordingSink implements AuditEventSink {
  readonly events: AuditEventDraft[] = [];
  emit(event: AuditEventDraft): void {
    this.events.push(event);
  }
}

interface Harness {
  app: NestExpressApplication;
  repo: InMemoryAuthRepository;
  ports: FakeOidcPortFactory;
  sink: RecordingSink;
}

async function boot(strategy: 'redis' | 'jwt'): Promise<Harness> {
  const env = testEnv({
    RATE_LIMIT_AUTH_MAX: '1000',
    ...internalEnv(),
    ...(strategy === 'jwt'
      ? { SESSION_STRATEGY: 'jwt', SESSION_JWT_KEYS: `k1:${JWT_KEY}`, REDIS_URL: '' }
      : {}),
  });
  const repo = new InMemoryAuthRepository();
  const sink = new RecordingSink();
  const ports = new FakeOidcPortFactory((cfg) => ({
    accessToken: fakeJwt({ resource_access: { crm: { roles: ['crm:contacts.read'] } } }),
    refreshToken: 'refresh-1',
    idToken: 'id-token-1',
    expiresIn: 300,
    idClaims: { sub: `${cfg.id}-sub-1`, email: 'ana@example.test', email_verified: true },
  }));
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.forRoot({ env, ...(strategy === 'redis' ? { redis: new FakeRedis() } : {}) }),
    ],
  })
    .overrideProvider(INTERNAL_KEYS)
    .useValue(await testKeyResolver())
    .overrideProvider(AuthRepository)
    .useValue(repo)
    .overrideProvider(OidcPortFactory)
    .useValue(ports)
    .overrideProvider(Notifier)
    .useValue({ sendPasswordReset: async () => ({ delivered: true }) })
    .overrideProvider(AUDIT_EVENT_SINK)
    .useValue(sink)
    .overrideProvider(DataAuditService)
    .useValue({ list: async () => ({ items: [] }), source: 'auth-bff' })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, 'test');
  await app.init();
  return { app, repo, ports, sink };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

function cookieValue(res: request.Response, name: string): string {
  const raw = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
  const found = raw.map((c) => c.split(';')[0] as string).find((c) => c.startsWith(`${name}=`));
  if (!found) throw new Error(`sin cookie ${name}`);
  return found.slice(name.length + 1);
}

describe.each(['redis', 'jwt'] as const)(
  'POST /internal/session/refresh (sesión %s)',
  (strategy) => {
    let h: Harness;
    let http: ReturnType<typeof request>;
    let token: string;
    let userId: string;
    const call = (body: unknown, bearer: string | null = token) => {
      const req = http.post(REFRESH);
      return (bearer ? req.set('Authorization', `Bearer ${bearer}`) : req).send(body as object);
    };
    /** Pide el token de `sid` afirmando el usuario logueado. */
    const refresh = (sid: string) => call({ sid, userId });

    beforeEach(async () => {
      h = await boot(strategy);
      token = await serviceToken();
      http = request(h.app.getHttpServer());
    });
    afterEach(async () => {
      await h.app.close();
    });

    async function loginOidc(): Promise<string> {
      const start = await http.get(`${B}/login/keycloak`).expect(302);
      const state = new URL(start.headers.location as string).searchParams.get('state') as string;
      const stateCookie = cookieValue(start, 'knx_login');
      const res = await http
        .get(`${B}/callback/keycloak`)
        .query({ code: 'abc', state })
        .set('Cookie', `knx_login=${stateCookie}`);
      expect(res.status).toBe(302);
      const sid = cookieValue(res, 'knx_sid');
      userId = [...h.repo.users.keys()][0] as string;
      return sid;
    }

    const keycloak = () => h.ports.ports.get('keycloak')!;
    const expiring = () => {
      keycloak().state.tokens = { ...keycloak().state.tokens, expiresIn: 5 };
      keycloak().state.refreshTokens = {
        accessToken: 'access-2',
        refreshToken: 'refresh-2',
        expiresIn: 300,
        idClaims: { sub: 'keycloak-sub-1' },
      };
    };

    it('exige token de servicio (sin cookie ni CSRF) y valida el cuerpo', async () => {
      const sid = await loginOidc();
      await call({ sid, userId }, null).expect(401);
      await call({ sid, userId }, 'otra-cosa').expect(401);
      await call({}).expect(400);
      await call({ sid }).expect(400);
      await call({ sid, userId, extra: 1 }).expect(400);
      await call({ sid: 'corto', userId }).expect(400);
    });

    it('no entrega el token si el usuario afirmado no es el de la sesión', async () => {
      const sid = await loginOidc();

      const res = await call({ sid, userId: 'otro-usuario' }).expect(401);

      expect(res.body).toMatchObject({ code: 'SESSION_NOT_FOUND' });
      expect(res.body).not.toHaveProperty('accessToken');
      await tick();
      expect(h.sink.events.find((e) => e.code === SESSION_TOKEN_REFRESHED)).toMatchObject({
        outcome: 'denied',
        detail: { reason: 'user_mismatch' },
      });
    });

    it('token vigente: lo devuelve sin refrescar, no-store y sin otros tokens', async () => {
      const sid = await loginOidc();
      const before = Date.now();
      const res = await refresh(sid).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(Object.keys(res.body).sort()).toEqual(['accessToken', 'accessTokenExpiresAt']);
      expect(res.body.accessToken).toBe(keycloak().state.tokens.accessToken);
      expect(res.body.accessTokenExpiresAt).toBeGreaterThan(before + 200_000);
      expect(keycloak().state.refreshCalls).toBe(0);
      await tick();
      const event = h.sink.events.find((e) => e.code === SESSION_TOKEN_REFRESHED);
      expect(event).toMatchObject({
        outcome: 'success',
        actor: 'service:cl_core-bff',
        detail: { channel: 'm2m', provider: 'keycloak', refreshed: false },
      });
      expect(JSON.stringify(h.sink.events)).not.toContain(res.body.accessToken as string);
    });

    it('token por vencer: refresca con el refresh token del IdP y lo persiste (redis)', async () => {
      expiring();
      const sid = await loginOidc();
      const res = await refresh(sid).expect(200);
      expect(res.body.accessToken).toBe('access-2');
      expect(keycloak().state.refreshCalls).toBe(1);
      await refresh(sid).expect(200);
      // redis persiste el token nuevo; con jwt la cookie es el estado y no se puede reescribir.
      expect(keycloak().state.refreshCalls).toBe(strategy === 'redis' ? 1 : 2);
      await tick();
      expect(
        h.sink.events.some(
          (e) =>
            e.code === SESSION_TOKEN_REFRESHED &&
            e.outcome === 'success' &&
            e.detail?.refreshed === true,
        ),
      ).toBe(true);
    });

    it('cada error es problem+json con un code estable según la causa', async () => {
      const missing = await refresh(randomBytes(24).toString('base64url')).expect(401);
      expect(missing.headers['content-type']).toContain('application/problem+json');
      expect(missing.body).toMatchObject({ status: 401, code: 'SESSION_NOT_FOUND' });
      const noKey = await call({}, null).expect(401);
      expect(noKey.body).toMatchObject({ code: 'INVALID_SERVICE_TOKEN' });
      const wrong = await call({}, 'otra-cosa').expect(401);
      expect(wrong.body).toMatchObject({ code: 'INVALID_SERVICE_TOKEN' });
      const badBody = await call({}).expect(400);
      expect(badBody.body).toMatchObject({ code: 'INVALID_REQUEST' });

      expiring();
      const sid = await loginOidc();
      keycloak().state.refreshError = rejectedByIdp();
      const rejected = await refresh(sid).expect(401);
      expect(rejected.body).toMatchObject({ code: 'SESSION_REFRESH_REJECTED' });
      expect(JSON.stringify(rejected.body)).not.toContain('invalid_grant');
    });

    it('IdP sin responder: 503 IDP_UNAVAILABLE, la sesión y sus tokens quedan para reintentar', async () => {
      expiring();
      const sid = await loginOidc();
      for (const failure of [
        new TypeError('fetch failed'),
        Object.assign(new Error('bad gateway'), { status: 502 }),
        Object.assign(new Error('operation timed out'), { code: 'OAUTH_TIMEOUT' }),
        new Error('respuesta inesperada'),
      ]) {
        keycloak().state.refreshError = failure;
        const res = await refresh(sid).expect(503);
        expect(res.body).toMatchObject({ status: 503, code: 'IDP_UNAVAILABLE' });
      }
      const session = await http.get(`${B}/session`).set('Cookie', `knx_sid=${sid}`).expect(503);
      expect(session.body).toMatchObject({ code: 'IDP_UNAVAILABLE' });

      delete keycloak().state.refreshError;
      const retry = await refresh(sid).expect(200);
      expect(retry.body.accessToken).toBe('access-2');
      await tick();
      expect(h.repo.events.map((e) => e.type)).not.toContain('REFRESH_FAILED');
    });

    it('400 sesión de proveedor local', async () => {
      const user = await h.repo.createUser({ email: 'lu@example.test', username: 'lu' });
      await h.repo.setPassword(user.id, await h.app.get(PasswordService).hash(GOOD));
      const login = await http
        .post(`${B}/login/local`)
        .send({ identifier: 'lu', password: GOOD })
        .expect(200);
      const res = await call({ sid: cookieValue(login, 'knx_sid'), userId: user.id }).expect(400);
      expect(res.body.detail).toMatch(/local/);
      expect(res.body.code).toBe('SESSION_WITHOUT_IDP_TOKEN');
    });

    it('401 sin refresh token cuando el access token venció', async () => {
      keycloak().state.tokens = {
        accessToken: 'solo-access',
        expiresIn: 5,
        idClaims: { sub: 'keycloak-sub-1', email: 'ana@example.test', email_verified: true },
      };
      const sid = await loginOidc();
      await refresh(sid).expect(401);
      expect(keycloak().state.refreshCalls).toBe(0);
    });

    it('401 sin filtrar detalles si el IdP rechaza el refresh; la sesión se destruye', async () => {
      expiring();
      const sid = await loginOidc();
      keycloak().state.refreshError = rejectedByIdp();
      const res = await refresh(sid).expect(401);
      expect(JSON.stringify(res.body)).not.toContain('invalid_grant');
      await tick();
      expect(h.repo.events.map((e) => e.type)).toContain('REFRESH_FAILED');
      expect(
        h.sink.events.some((e) => e.code === SESSION_TOKEN_REFRESHED && e.outcome === 'failure'),
      ).toBe(true);
      if (strategy === 'redis') {
        const gone = await refresh(sid).expect(401);
        expect(gone.body).toMatchObject({ code: 'SESSION_NOT_FOUND' });
      }
    });
  },
);
