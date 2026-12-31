# teko-backoffice-auth-bff

BFF de autenticación del backoffice de TekoApp. Es el único servicio que **escribe** la sesión: autentica al staff con
**guardian** (OIDC + PKCE), traduce los permisos del access token y emite la cookie `tkb_sid` (httpOnly). core-bff la lee
del mismo Redis; el token de guardian nunca llega al navegador. NestJS 12, Node 24, Prisma 7 (Postgres 18), `openid-client` 6.

Guía del kit (endpoints, variables, troubleshooting): [`docs/guide/README.md`](./docs/guide/README.md).

## Piezas y puertos

| Pieza       | Puerto | Notas                                             |
| ----------- | ------ | ------------------------------------------------- |
| auth-bff    | 3201   | prefijo `/api/auth/v1`                            |
| Postgres 18 | 55433  | `docker-compose.yml`; la migración usa `uuidv7()` |
| Redis       | 56380  | sesión compartida con core-bff                    |
| guardian    | 8090   | se levanta aparte                                 |
| shell (dev) | 5173   | proxea `/api/auth`                                |

Una sola réplica: la deduplicación del refresh es en memoria del proceso.

## Correr en local

```bash
pnpm install --frozen-lockfile
docker compose up -d
cp .env.template .env          # completar AUTH_GUARDIAN_CLIENT_SECRET
pnpm build && pnpm db:migrate
pnpm dev
```

Verificación: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm build`.

## Identidad

- Solo el proveedor `guardian` (preset); recurso/audiencia `urn:tekoapp:admin`; cliente `teko-backoffice` con
  redirect `http://localhost:5173/api/auth/v1/callback/guardian` y MFA obligatorio en guardian.
- `PERMISSIONS_MAP` traduce `recurso:accion` a `teko:recurso.accion`; `admin:all` es `platform:admin`.
- **Autenticación del cliente en el token endpoint: `AUTH_GUARDIAN_CLIENT_AUTH_METHOD=client_secret_post`**; en
  guardian el cliente debe tener el mismo `tokenEndpointAuthMethod`. Sin la variable se usa ese método igual.
- `AUTH_GUARDIAN_ACR_VALUES=urn:guardian:acr:2` pide segundo factor en la autorización.
- Un error del callback vuelve a `/auth/login?error=<código>` (`invalid_state`, `access_denied`, `forbidden`,
  `rate_limited`, `login_failed`, `provider_unavailable`).
- El logout vuelve a `POST_LOGOUT_REDIRECT_URI` (por defecto `${APP_BASE_URL}/auth/logged-out`).
- Si el IdP no responde durante un refresh: `503 IDP_UNAVAILABLE` y la sesión se conserva; solo un rechazo explícito
  (`invalid_grant`) la destruye.
- El nombre del staff sale del id token o de `userinfo` (scope `profile`); sin nombre se muestra el correo.
- Refresh, deslizamiento y logout de una sesión van de a uno (en memoria): **una sola réplica**.
- M2M: core-bff pide el access token en `POST /api/auth/v1/internal/session/refresh` con un token
  `client_credentials` de guardian (`auth-bff:session.refresh`).

## API interna (`/internal/*`)

Sin API keys: cada servicio llama con su identidad de guardian. Variables `INTERNAL_AUTH_*`, scopes y reglas de
delegación de sesión en [`docs/guide/configuracion.md`](./docs/guide/configuracion.md#5-api-interna-m2m).

## GitHub Actions

| Variable                                                                 | Apaga (con `false`)                                     | Sin definir              |
| ------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------ |
| `ACTIONS_ENABLED`                                                        | todos los jobs                                          | encendido                |
| `ACTIONS_ON_PRIVATE`                                                     | (con `true` permite correr si el repo es privado)       | en privado no corre nada |
| `SECURITY_SCAN_ENABLED`                                                  | gitleaks, Trivy, jscpd, CodeQL, dependency-review       | encendido                |
| `DOCKER_ENABLED`                                                         | build de imagen y smoke (el release la publica en ghcr) | encendido                |
| `IMAGE_PUBLISH_ENABLED`                                                  | publicación de la imagen en ghcr desde el release       | encendido                |
| `INTEGRATION_ENABLED`                                                    | integración contra Postgres real                        | encendido                |
| `RELEASE_ENABLED`                                                        | release (tag y GitHub Release)                          | encendido                |
| `SECURITY_CODEQL`, `SECURITY_DEPENDENCY_REVIEW`, `SECURITY_SARIF_UPLOAD` | con `true` los activa en privado                        | solo en público          |

Secreto opcional `GH_TOKEN`: sin él el release no commitea `CHANGELOG.md`/`package.json` (avisa y sigue).
No instala nada de GitHub Packages.

Con el plan Free de GitHub, las variables y los secretos de organización no llegan a repos privados. Al pasar este
repo a privado, para volver a encender el CI hay que cargar en el propio repo `ACTIONS_ON_PRIVATE=true` y `GH_TOKEN` si se usa (o
subir de plan). El apagado por defecto no depende de esa carga.
