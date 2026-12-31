import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { generateKeyPair } from 'jose';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AdminRepository } from '../../src/admin/admin.repository.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { INTERNAL_KEYS } from '../../src/internal/service-token.verifier.js';
import { AuthRepository } from '../../src/repository/auth.repository.js';
import { testEnv } from '../support/env.js';
import { FakeRedis, InMemoryAdminRepository, InMemoryAuthRepository } from '../support/fakes.js';
import {
  ADMIN_CLIENT,
  internalEnv,
  SCOPE_ADMIN,
  SCOPE_SESSION,
  serviceToken,
  testKeyResolver,
  type ServiceTokenOptions,
} from '../support/service-auth.js';

const B = '/api/auth/v1/internal';
const UUID = '00000000-0000-4000-8000-000000000099';
const SID = 'sid-0123456789abcdef';

let app: NestExpressApplication | undefined;

async function boot(env: Record<string, string> = internalEnv(), keys?: unknown) {
  const auth = new InMemoryAuthRepository();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot({ env: testEnv(env), redis: new FakeRedis() })],
  })
    .overrideProvider(AuthRepository)
    .useValue(auth)
    .overrideProvider(AdminRepository)
    .useValue(new InMemoryAdminRepository(auth))
    .overrideProvider(INTERNAL_KEYS)
    .useValue(keys === undefined ? await testKeyResolver() : keys)
    .compile();
  app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, 'test');
  await app.init();
  return request(app.getHttpServer());
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const bearer = async (options?: ServiceTokenOptions) => `Bearer ${await serviceToken(options)}`;
const admin = (scope: string) => bearer({ clientId: ADMIN_CLIENT, scope });

describe('autenticación de /internal/* con tokens de guardian', () => {
  it.each<[string, () => Promise<string>]>([
    ['sin Bearer', async () => 'Basic abc'],
    ['que no es un JWT', async () => 'Bearer no-es-un-jwt'],
    [
      'firmado por otra clave',
      async () => bearer({ key: (await generateKeyPair('ES256')).privateKey }),
    ],
    ['de otro emisor', () => bearer({ issuer: 'http://otro.test' })],
    ['de otra audiencia', () => bearer({ audience: 'urn:tekoapp:admin' })],
    ['de otro tenant', () => bearer({ claims: { tid: UUID } })],
    ['vencido', () => bearer({ expiresAt: Math.floor(Date.now() / 1000) - 60 })],
    ['de un usuario (sub distinto del cliente)', () => bearer({ claims: { sub: UUID } })],
    ['delegado (con act)', () => bearer({ claims: { act: { sub: 'x' } } })],
    ['ligado a una clave DPoP', () => bearer({ claims: { cnf: { jkt: 'x' } } })],
  ])('rechaza con 401 un token %s', async (_caso, header) => {
    const http = await boot();

    const res = await http
      .post(`${B}/session/refresh`)
      .set('Authorization', await header())
      .send({ sid: SID, userId: 'u1' })
      .expect(401);

    expect(res.body).toMatchObject({ code: 'INVALID_SERVICE_TOKEN' });
  });

  it('403 a un cliente fuera de la allowlist aunque tenga el scope', async () => {
    const http = await boot();

    await http
      .get(`${B}/users`)
      .set('Authorization', await bearer({ clientId: 'cl_otro', scope: SCOPE_ADMIN }))
      .expect(403);
  });

  it('el scope de refresh no administra usuarios, roles ni permisos', async () => {
    const http = await boot();
    const token = await bearer({ scope: SCOPE_SESSION });

    for (const path of ['/users', '/login-events', '/roles', '/permissions']) {
      await http.get(`${B}${path}`).set('Authorization', token).expect(403);
    }
  });

  it('cada área exige su propio scope', async () => {
    const http = await boot();
    const users = await admin('auth-bff:users.manage');
    const roles = await admin('auth-bff:roles.manage');

    await http.get(`${B}/users`).set('Authorization', users).expect(200);
    await http.get(`${B}/roles`).set('Authorization', users).expect(403);
    await http.get(`${B}/roles`).set('Authorization', roles).expect(200);
    await http.get(`${B}/permissions`).set('Authorization', roles).expect(200);
    await http.get(`${B}/users`).set('Authorization', roles).expect(403);
  });

  it('asignar roles a usuarios exige además roles.manage', async () => {
    const http = await boot();
    const users = await admin('auth-bff:users.manage');
    const both = await admin(SCOPE_ADMIN);

    await http.put(`${B}/users/${UUID}/roles/${UUID}`).set('Authorization', users).expect(403);
    await http.delete(`${B}/users/${UUID}/roles/${UUID}`).set('Authorization', users).expect(403);
    await http
      .post(`${B}/users`)
      .set('Authorization', users)
      .send({ email: 'a@example.test', password: 'Correcta-123456!', roleIds: [UUID] })
      .expect(403);
    await http.put(`${B}/users/${UUID}/roles/${UUID}`).set('Authorization', both).expect(404);
    await http
      .post(`${B}/users`)
      .set('Authorization', users)
      .send({ email: 'a@example.test', password: 'Correcta-123456!' })
      .expect(201);
  });

  it('sin delegación de sesión no entrega el token aunque tenga el scope', async () => {
    const http = await boot();

    const res = await http
      .post(`${B}/session/refresh`)
      .set('Authorization', await bearer({ clientId: ADMIN_CLIENT, scope: SCOPE_SESSION }))
      .send({ sid: SID, userId: 'u1' })
      .expect(403);

    expect(res.body).toMatchObject({ code: 'SERVICE_FORBIDDEN' });
  });

  it('sin configurar, la API interna queda cerrada', async () => {
    const http = await boot({});

    await http
      .get(`${B}/users`)
      .set('Authorization', await admin(SCOPE_ADMIN))
      .expect(401);
  });

  it('503 si las claves del emisor no se pueden obtener', async () => {
    const http = await boot(internalEnv(), () => {
      throw new TypeError('fetch failed');
    });

    const res = await http
      .post(`${B}/session/refresh`)
      .set('Authorization', await bearer())
      .send({ sid: SID, userId: 'u1' })
      .expect(503);

    expect(res.body).toMatchObject({ code: 'SERVICE_AUTH_UNAVAILABLE' });
  });

  it('las API keys ya no sirven', async () => {
    const http = await boot();

    await http.get(`${B}/users`).set('X-Api-Key', 'cualquiera').expect(401);
  });
});
