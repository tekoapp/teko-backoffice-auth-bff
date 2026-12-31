# Informe de pruebas: teko-backoffice-auth-bff

| Dato          | Valor                                         |
| ------------- | --------------------------------------------- |
| Fecha         | 2026-12-31                                    |
| Rama / commit | feat/bff-kit-2-login-outbox / 717c86b         |
| Entorno       | Windows 11, local, Node 22.16.0, pnpm 12.29.0 |
| Comando       | `vitest run --maxWorkers=2`                   |
| Ejecutor      | ejecución local automatizada                  |

## Resumen

Totales: 299 pasaron, 0 fallaron, 0 omitidos, de 299 (27 archivos).

Unitarias y e2e en proceso (AppModule real, repositorios y Redis en memoria). Cubre: declaración de acceso de cada ruta, outbox de login_event (base caída y recuperada: se guarda una sola vez; reintentos; dead-letter; Redis caído), revocación en el logout, denylist jwt y cupo de refresh. Lint, typecheck, format check, build y `verify:forbidden` en verde.

## Resultados por suite

| Archivo                                     | Casos | Pasaron | Fallaron |
| ------------------------------------------- | ----- | ------- | -------- |
| src/audit/audit.test.ts                     | 6     | 6       | 0        |
| src/auth/auth-misc.test.ts                  | 9     | 9       | 0        |
| src/auth/notifier-session.test.ts           | 19    | 19      | 0        |
| src/auth/session-token.service.test.ts      | 4     | 4       | 0        |
| src/common/common.test.ts                   | 24    | 24      | 0        |
| src/common/keyed-lock.test.ts               | 2     | 2       | 0        |
| src/config/env-template.test.ts             | 4     | 4       | 0        |
| src/config/internal-auth.test.ts            | 8     | 8       | 0        |
| src/config/provider-presets.test.ts         | 17    | 17      | 0        |
| src/events/login-outbox.test.ts             | 7     | 7       | 0        |
| src/permissions/permissions.service.test.ts | 18    | 18      | 0        |
| src/providers/access-token.test.ts          | 12    | 12      | 0        |
| src/providers/oidc.port.test.ts             | 9     | 9       | 0        |
| src/providers/providers.test.ts             | 16    | 16      | 0        |
| src/security/device.test.ts                 | 8     | 8       | 0        |
| test/e2e/audit.e2e.test.ts                  | 7     | 7       | 0        |
| test/e2e/auth.e2e.test.ts                   | 47    | 47      | 0        |
| test/e2e/cookies-csrf.e2e.test.ts           | 9     | 9       | 0        |
| test/e2e/create-app.e2e.test.ts             | 3     | 3       | 0        |
| test/e2e/guardian-preset.e2e.test.ts        | 7     | 7       | 0        |
| test/e2e/internal-auth.e2e.test.ts          | 18    | 18      | 0        |
| test/e2e/internal.e2e.test.ts               | 18    | 18      | 0        |
| test/e2e/permissions-map.e2e.test.ts        | 2     | 2       | 0        |
| test/e2e/route-declarations.e2e.test.ts     | 3     | 3       | 0        |
| test/e2e/session-lock.e2e.test.ts           | 2     | 2       | 0        |
| test/e2e/session-refresh.e2e.test.ts        | 18    | 18      | 0        |
| test/e2e/telemetry.e2e.test.ts              | 2     | 2       | 0        |

## Defectos

Ninguno abierto.

## Observaciones

- La integración contra Postgres (idempotencia de `createMany` con `skipDuplicates`) no se corre en local: la ejecuta el workflow de integración del CI.

## Veredicto

APROBADO.
