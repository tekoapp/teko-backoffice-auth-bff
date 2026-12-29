# Informe de pruebas: teko-backoffice-auth-bff

| Dato          | Valor                                                |
| ------------- | ---------------------------------------------------- |
| Fecha         | 2026-12-29                                           |
| Rama / commit | feat/guardian-login / 038ac56                        |
| Entorno       | Windows 11, local, Node 24.24.0, pnpm 12.29.0        |
| Comando       | `vitest run --coverage --project unit --project e2e` |
| Ejecutor      | agente implementador                                 |

## Unitarias y e2e en memoria

Totales: 245 pasaron, 0 fallaron, 0 omitidos, de 245 (23 archivos).
Cobertura: sentencias 96,73 %, ramas 86,24 %. Lint sin advertencias; typecheck, format check y build en verde.

Casos nuevos: refresh y logout concurrentes de una misma sesión, redirect de errores del callback, método de
autenticación del cliente, `acr_values`, vuelta tras el logout y `code` de la API interna de sesión.

## e2e real

El humo `@real` contra guardian 1.12.1 con este auth-bff pasó 2 de 2 (ver el informe del shell).

## Defectos

Ninguno abierto.

## Observaciones

- No se corrieron los tests de integración (`test:integration`): el cambio no toca los repositorios.

## Veredicto

APROBADO.

## Segunda corrida: IdP sin respuesta y nombre del staff

Rama / commit: feat/guardian-login / 08fc2fc. 253 pasaron de 253 (23 archivos); sentencias 96,79 %, ramas 86,63 %.
Humo `@real` contra guardian 1.12.1: 2 de 2, con el nombre del usuario en el menú. APROBADO.
