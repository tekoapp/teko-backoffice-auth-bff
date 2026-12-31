# Informe de pruebas: teko-backoffice-auth-bff

| Dato          | Valor                                                         |
| ------------- | ------------------------------------------------------------- |
| Fecha         | 2026-12-31                                                    |
| Rama / commit | feat/m2m-guardian / bafc75f                                   |
| Entorno       | Windows 11, local, Node 22.16.0, pnpm 12.29.0, Docker 29.10.1 |
| Comando       | `pnpm test (unit + e2e con cobertura)`                        |
| Ejecutor      | ejecución local automatizada                                  |

## Unitarias y e2e en proceso

AppModule real con repositorios en memoria y tokens de servicio firmados con una clave de prueba (ES256).

Totales: 283 pasaron, 0 fallaron, 0 omitidos, de 283 (25 archivos).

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
| src/permissions/permissions.service.test.ts | 18    | 18      | 0        |
| src/providers/access-token.test.ts          | 12    | 12      | 0        |
| src/providers/oidc.port.test.ts             | 9     | 9       | 0        |
| src/providers/providers.test.ts             | 16    | 16      | 0        |
| src/security/device.test.ts                 | 8     | 8       | 0        |
| test/e2e/audit.e2e.test.ts                  | 7     | 7       | 0        |
| test/e2e/auth.e2e.test.ts                   | 41    | 41      | 0        |
| test/e2e/cookies-csrf.e2e.test.ts           | 9     | 9       | 0        |
| test/e2e/create-app.e2e.test.ts             | 3     | 3       | 0        |
| test/e2e/guardian-preset.e2e.test.ts        | 7     | 7       | 0        |
| test/e2e/internal-auth.e2e.test.ts          | 18    | 18      | 0        |
| test/e2e/internal.e2e.test.ts               | 18    | 18      | 0        |
| test/e2e/permissions-map.e2e.test.ts        | 2     | 2       | 0        |
| test/e2e/session-lock.e2e.test.ts           | 2     | 2       | 0        |
| test/e2e/session-refresh.e2e.test.ts        | 18    | 18      | 0        |
| test/e2e/telemetry.e2e.test.ts              | 2     | 2       | 0        |

Cobertura: líneas 98,39 %, ramas 87,2 % (`src/internal`: líneas 98,46 %). Lint, typecheck, format check, build y
`verify:forbidden` en verde.

## Defectos

Ninguno abierto.

## Observaciones

- Una corrida intermedia tuvo dos `Hook timed out in 10000ms` con la máquina cargada; la repetición pasó completa.
- No se corrió `test:integration` (no cambió nada de persistencia).

## Veredicto

APROBADO.
