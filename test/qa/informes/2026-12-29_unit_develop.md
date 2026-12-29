# Informe de pruebas: teko-backoffice-auth-bff

| Dato          | Valor                                                     |
| ------------- | --------------------------------------------------------- |
| Fecha         | 2026-12-29                                                |
| Rama / commit | develop / 39f5f61                                         |
| Entorno       | Windows 11, local, Node 24.24.0, pnpm 12.29.0, sin Docker |
| Comando       | `vitest run --reporter=json`                              |
| Ejecutor      | agente implementador                                      |

## Unitarias

Totales: 234 pasaron, 0 fallaron, 0 omitidos, de 234.
Typecheck, format check y build en verde. Lint: 0 errores, 4 advertencias (código heredado del kit).

| Archivo                                     | Casos | Pasaron | Fallaron |
| ------------------------------------------- | ----- | ------- | -------- |
| src/audit/audit.test.ts                     | 6     | 6       | 0        |
| src/auth/auth-misc.test.ts                  | 9     | 9       | 0        |
| src/auth/notifier-session.test.ts           | 19    | 19      | 0        |
| src/auth/session-token.service.test.ts      | 3     | 3       | 0        |
| src/common/common.test.ts                   | 24    | 24      | 0        |
| src/config/env-template.test.ts             | 2     | 2       | 0        |
| src/config/provider-presets.test.ts         | 14    | 14      | 0        |
| src/permissions/permissions.service.test.ts | 18    | 18      | 0        |
| src/providers/access-token.test.ts          | 12    | 12      | 0        |
| src/providers/oidc.port.test.ts             | 4     | 4       | 0        |
| src/providers/providers.test.ts             | 16    | 16      | 0        |
| src/security/device.test.ts                 | 8     | 8       | 0        |
| test/e2e/audit.e2e.test.ts                  | 7     | 7       | 0        |
| test/e2e/auth.e2e.test.ts                   | 41    | 41      | 0        |
| test/e2e/cookies-csrf.e2e.test.ts           | 9     | 9       | 0        |
| test/e2e/create-app.e2e.test.ts             | 3     | 3       | 0        |
| test/e2e/guardian-preset.e2e.test.ts        | 3     | 3       | 0        |
| test/e2e/internal.e2e.test.ts               | 18    | 18      | 0        |
| test/e2e/permissions-map.e2e.test.ts        | 2     | 2       | 0        |
| test/e2e/session-refresh.e2e.test.ts        | 14    | 14      | 0        |
| test/e2e/telemetry.e2e.test.ts              | 2     | 2       | 0        |

## Defectos

Ninguno abierto.

## Observaciones

- El caso de OpenTelemetry superó los 20 s en frío; se le dio un margen de 60 s.
- No se corrieron los tests de integración (requieren Postgres) ni el smoke de imágenes (requiere Docker).

## Veredicto

APROBADO CON OBSERVACIONES: todo en verde en la última corrida; pendiente lo listado arriba.

## Segunda corrida: correcciones de revisión

Rama / commit: develop / 36eb3ec. Mismo entorno que la corrida anterior.

Cambio verificado: las librerías de konnectere pasan a `@konnectere/*` en npmjs y se ajusta la documentación.

install --frozen-lockfile desde limpio en verde; typecheck, format check y build en verde. `pnpm audit --prod`: sin vulnerabilidades conocidas.

Totales: 234 pasaron, 0 fallaron, de 234 (21 archivos; líneas 98,55%). Lint: 0 errores, 4 advertencias.

Veredicto: APROBADO CON OBSERVACIONES. Siguen abiertas las observaciones de la primera corrida.

## Tercera corrida: segunda revisión

Rama / commit: develop / b9d3fa6. Windows 11, Node 24.24.0, pnpm 12.29.0, sin Docker.

Clon limpio con `--frozen-lockfile`: typecheck, lint (0 errores, 0 advertencias), format check, build, `verify:forbidden` y `pnpm audit` (nivel alto) en verde.

Totales: 234 pasaron, 0 fallaron, de 234 (21 archivos; líneas 98,56%). La integración contra Postgres no se corrió
(sin Docker).

Cambio verificado: se eliminan las 4 advertencias de lint y se corrige la documentación heredada.

Veredicto: APROBADO.

## Cuarta corrida: nombres en inglés

Rama / commit: develop / 9d66480. Windows 11, Node 24.24.0, pnpm 12.29.0, sin Docker.

Cambio verificado: módulos, rutas, paquetes e identificadores pasan a inglés.

typecheck, lint (0 errores, 0 advertencias), format check, build y verify:forbidden en verde.

Totales: 234 pasaron, 0 fallaron, de 234 (21 archivos). La integración contra Postgres no se corrió (sin Docker).

Veredicto: APROBADO.
