## [1.0.0-beta.2](https://github.com/tekoapp/teko-backoffice-auth-bff/compare/v1.0.0-beta.1...v1.0.0-beta.2) (2026-12-31)

### ⚠ BREAKING CHANGES

* **auth:** se eliminan SERVICE_API_KEYS y X-Api-Key, el body de session/refresh exige userId y ya no se montan /internal/data-audit/*.

  * docs: documentar la API interna con identidades de guardian

  * docs(qa): informe de pruebas de las identidades M2M con guardian

### Features

* **auth:** API interna con tokens de máquina de guardian ([#6](https://github.com/tekoapp/teko-backoffice-auth-bff/issues/6)) ([ef6a604](https://github.com/tekoapp/teko-backoffice-auth-bff/commit/ef6a6046b5acef909e07254c15b7dda5fba74558))

# Changelog

Las versiones y notas las genera semantic-release.
