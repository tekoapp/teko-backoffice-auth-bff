import {
  type DynamicModule,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  type Provider,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  ProblemDetailsFilter,
  RATE_LIMIT_STORE,
  RateLimitGuard,
  REDIS_CLIENT,
  RequestIdMiddleware,
  SessionModule,
  TelemetryModule,
  type RedisLike,
} from '@konnectere/bff-kit';
import { createRemoteJWKSet } from 'jose';
import { LoggerModule } from 'nestjs-pino';
import {
  pinoHttpOptions,
  notifierProvider,
  providerRegistryFactory,
  sessionModuleOptions,
  throttlerOptions,
} from './app.module-options.js';
import { auditWiring } from './audit/audit-wiring.js';
import { AdminRepository } from './admin/admin.repository.js';
import { AdminService } from './admin/admin.service.js';
import { InternalRbacController } from './admin/internal-rbac.controller.js';
import { InternalUsersController } from './admin/internal-users.controller.js';
import { PrismaAdminRepository } from './admin/prisma-admin.repository.js';
import { SessionRevoker } from './admin/session-revoker.js';
import { RevocationQueue } from './session/revocation-queue.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { InternalSessionController } from './auth/internal-session.controller.js';
import { SessionTokenService } from './auth/session-token.service.js';
import { SessionPermissions } from './auth/session-permissions.js';
import { SessionWrites } from './auth/session-writes.service.js';
import { IdentityService } from './auth/identity.service.js';
import { LoginStateService } from './auth/login-state.service.js';
import { APP_CONFIG, type AppConfig, loadConfig } from './config/app-config.js';
import { rateLimitStore } from './common/rate-limit-store.js';
import { LoginEventsService } from './events/login-events.service.js';
import { createOutboxStore, LOGIN_OUTBOX_STORE } from './events/login-outbox.store.js';
import { MeController } from './events/me.controller.js';
import { ServiceJwtGuard } from './internal/service-jwt.guard.js';
import { INTERNAL_KEYS, ServiceTokenVerifier } from './internal/service-token.verifier.js';
import { HealthController } from './health/health.controller.js';
import {
  HTTP_FETCH,
  PERMISSION_MAPPER,
  PermissionsService,
  type FetchLike,
} from './permissions/permissions.service.js';
import { SecuritySettings } from './config/security-settings.js';
import { SecurityEvents } from './security/security-events.service.js';
import { ContentSecurityClient } from './security/content-security.client.js';
import { Notifier, PasswordService } from './providers/local.provider.js';
import { OidcPortFactory, OpenIdClientPortFactory } from './providers/oidc.port.js';
import { ProviderRegistry } from './providers/provider.registry.js';
import { AuthRepository } from './repository/auth.repository.js';
import { PRISMA_CLIENT, PrismaAuthRepository } from './repository/prisma-auth.repository.js';
import type { PrismaClient } from './generated/prisma/client.js';

export interface AppModuleOptions {
  env?: Record<string, string | undefined>;
  /** Cliente Redis ya creado (tests); si falta se crea desde `REDIS_URL`. */
  redis?: RedisLike;
}

/** Ciclo de vida de la sesión: permisos, escrituras serializadas y casos de uso. */
const SESSION_PROVIDERS = [
  SessionPermissions,
  SessionWrites,
  AuthService,
  SessionTokenService,
  SessionRevoker,
  RevocationQueue,
];

/** `/internal/*`: JWKS del emisor cacheado por jose (no se consulta a guardian en cada pedido), verificador y guard. */
function internalApiProviders({ internalAuth }: AppConfig): Provider[] {
  const keys = internalAuth ? createRemoteJWKSet(new URL(internalAuth.jwksUri)) : null;
  return [{ provide: INTERNAL_KEYS, useValue: keys }, ServiceTokenVerifier, ServiceJwtGuard];
}

/** `@RateLimit` por ruta y outbox de `login_event`, ambos sobre Redis cuando lo hay. */
function hardeningProviders(): Provider[] {
  const inject = [{ token: REDIS_CLIENT, optional: true }];
  return [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: RATE_LIMIT_STORE, inject, useFactory: rateLimitStore },
    { provide: LOGIN_OUTBOX_STORE, inject, useFactory: createOutboxStore },
  ];
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions = {}): DynamicModule {
    const env = options.env ?? process.env;
    const config: AppConfig = loadConfig(env);
    const audit = auditWiring(env, config.databaseUrl);
    return {
      module: AppModule,
      imports: [
        // OpenTelemetry opcional (OTEL_ENABLED): lee el env de la app, no process.env (modo allinone).
        TelemetryModule.forRoot({ env, serviceName: 'auth-bff' }),
        LoggerModule.forRoot({ pinoHttp: pinoHttpOptions(config) }),
        SessionModule.forRoot(sessionModuleOptions(config, options.redis)),
        ...audit.imports,
        ThrottlerModule.forRoot(throttlerOptions(config)),
        TerminusModule.forRoot({ errorLogStyle: 'json' }),
      ],
      controllers: [
        AuthController,
        MeController,
        InternalUsersController,
        InternalRbacController,
        InternalSessionController,
        HealthController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        ...hardeningProviders(),
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: HTTP_FETCH, useValue: globalThis.fetch.bind(globalThis) },
        { provide: PERMISSION_MAPPER, useValue: config.permissionMapper ?? null },
        ...audit.providers,
        ...internalApiProviders(config),
        {
          provide: AuthRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaAuthRepository(client),
        },
        {
          provide: AdminRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaAdminRepository(client),
        },
        { provide: OidcPortFactory, useClass: OpenIdClientPortFactory },
        notifierProvider(config),
        {
          provide: ContentSecurityClient,
          inject: [HTTP_FETCH],
          useFactory: (fetchImpl: FetchLike) =>
            new ContentSecurityClient(config.notifier, config.contentSecurityEvents, fetchImpl),
        },
        {
          provide: SecuritySettings,
          inject: [HTTP_FETCH],
          useFactory: (fetchImpl: FetchLike) =>
            new SecuritySettings(config.adminSettings, fetchImpl),
        },
        {
          provide: PasswordService,
          inject: [SecuritySettings],
          useFactory: (settings: SecuritySettings) =>
            new PasswordService(config.argon2, () => settings.passwordMinLength()),
        },
        {
          provide: LoginStateService,
          useFactory: () => new LoginStateService(config.loginStateSecret),
        },
        {
          provide: ProviderRegistry,
          inject: [OidcPortFactory, AuthRepository, PasswordService, Notifier],
          useFactory: providerRegistryFactory(config),
        },
        SecurityEvents,
        PermissionsService,
        IdentityService,
        LoginEventsService,
        ...SESSION_PROVIDERS,
        AdminService,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
