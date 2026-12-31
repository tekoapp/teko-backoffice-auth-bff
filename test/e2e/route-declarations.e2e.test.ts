import { type INestApplication, RequestMethod, type Type } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ALLOW_ANY_SESSION_KEY, IS_PUBLIC, SessionGuard } from '@konnectere/bff-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { SCOPES, ServiceJwtGuard } from '../../src/internal/service-jwt.guard.js';
import { testEnv } from '../support/env.js';
import { FakeRedis } from '../support/fakes.js';

type Access = 'public' | 'session' | 'service' | 'undeclared';

interface Route {
  route: string;
  access: Access;
  guards: unknown[];
}

function routesOf(app: INestApplication): Route[] {
  const reflector = app.get(Reflector);
  return app
    .get(DiscoveryService)
    .getControllers()
    .flatMap((wrapper) => {
      const controller = wrapper.metatype as Type;
      const prototype = controller.prototype as Record<string, () => unknown>;
      const base = reflector.get<string>(PATH_METADATA, controller);
      return new MetadataScanner().getAllMethodNames(prototype).flatMap((name) => {
        const handler = prototype[name]!;
        const method = reflector.get<RequestMethod | undefined>(METHOD_METADATA, handler);
        if (method === undefined) return [];
        const targets = [handler, controller];
        const declared: Access[] = [];
        if (reflector.getAllAndOverride(IS_PUBLIC, targets)) declared.push('public');
        if (reflector.getAllAndOverride(ALLOW_ANY_SESSION_KEY, targets)) declared.push('session');
        if (reflector.getAllAndOverride<string[]>(SCOPES, targets)?.length)
          declared.push('service');
        const path = [base, reflector.get<string>(PATH_METADATA, handler)]
          .filter((part) => part && part !== '/')
          .join('/');
        return [
          {
            route: `${RequestMethod[method]} /${path}`,
            access: declared.length === 1 ? declared[0]! : 'undeclared',
            guards: targets.flatMap(
              (target) => (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [],
            ),
          },
        ];
      });
    });
}

describe('declaración de acceso de cada ruta', () => {
  let app: INestApplication;
  let routes: Route[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule, AppModule.forRoot({ env: testEnv(), redis: new FakeRedis() })],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    routes = routesOf(app);
  });
  afterAll(() => app.close());

  it('toda ruta declara exactamente un tipo de acceso', () => {
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.filter((r) => r.access === 'undeclared').map((r) => r.route)).toEqual([]);
  });

  it('la declaración coincide con el guard aplicado', () => {
    const mismatched = routes.filter(({ access, guards }) => {
      if (access === 'session') return !guards.includes(SessionGuard);
      if (access === 'service') return !guards.includes(ServiceJwtGuard);
      return guards.includes(SessionGuard) || guards.includes(ServiceJwtGuard);
    });

    expect(mismatched.map((r) => r.route)).toEqual([]);
  });

  it('las rutas sin sesión y las de sesión son las esperadas', () => {
    const list = (access: Access) =>
      routes
        .filter((r) => r.access === access)
        .map((r) => r.route)
        .sort();

    expect(list('public')).toEqual([
      'GET /callback/:providerId',
      'GET /health',
      'GET /health/ready',
      'GET /login/:providerId',
      'GET /providers',
      'POST /login/local',
      'POST /password/forgot',
      'POST /password/reset',
    ]);
    expect(list('session')).toEqual([
      'GET /me/login-events',
      'GET /session',
      'POST /logout',
      'POST /refresh',
      'POST /session/permissions/refresh',
    ]);
    expect(list('service').every((route) => route.includes(' /internal/'))).toBe(true);
  });
});
