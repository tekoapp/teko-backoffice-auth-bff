import { Inject, Injectable } from '@nestjs/common';
import { errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

/** Resolvedor de claves públicas del emisor (JWKS remoto cacheado); `null` = API interna apagada. */
export const INTERNAL_KEYS = Symbol('INTERNAL_KEYS');

const ALGORITHMS = ['ES256', 'RS256'];
const TOKEN_TYPE = 'at+jwt';
const CLOCK_TOLERANCE_SEC = 5;

/** Identidad de un servicio verificado. */
export interface VerifiedService {
  id: string;
  scopes: ReadonlySet<string>;
}

/** No se pudieron obtener las claves del emisor: no dice nada sobre el token. */
export class IssuerKeysUnavailableError extends Error {}

/**
 * Verifica localmente el access token `client_credentials` de guardian con el que otro servicio llama a `/internal/*`:
 * firma (JWKS), emisor, audiencia, tenant y que sea de máquina (`sub` = `client_id`, sin `act` ni `cnf`). Un token de
 * usuario, o uno canjeado en nombre de un usuario, no sirve. La allowlist de clientes y los scopes los decide el guard.
 */
@Injectable()
export class ServiceTokenVerifier {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(INTERNAL_KEYS) private readonly keys: JWTVerifyGetKey | null,
  ) {}

  private readonly resolveKey: JWTVerifyGetKey = async (header, token) => {
    try {
      return await (this.keys as JWTVerifyGetKey)(header, token);
    } catch (error) {
      if (
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWKSMultipleMatchingKeys
      ) {
        throw error;
      }
      throw new IssuerKeysUnavailableError((error as { code?: string }).code ?? 'ERR');
    }
  };

  /** Lanza si el token no cumple algo; `undefined` si la API interna está apagada. */
  async verify(token: string): Promise<VerifiedService | undefined> {
    const settings = this.config.internalAuth;
    if (!settings || !this.keys) return undefined;
    const { payload } = await jwtVerify(token, this.resolveKey, {
      issuer: settings.issuer,
      audience: settings.audience,
      algorithms: ALGORITHMS,
      typ: TOKEN_TYPE,
      clockTolerance: CLOCK_TOLERANCE_SEC,
      requiredClaims: ['exp', 'sub'],
    });
    const clientId = payload['client_id'];
    const invalid = (claim: string) =>
      new errors.JWTClaimValidationFailed(`claim ${claim}`, payload, claim);
    if (payload['tid'] !== settings.tenantId) throw invalid('tid');
    if (typeof clientId !== 'string' || payload.sub !== clientId) throw invalid('client_id');
    if (payload['act'] !== undefined) throw invalid('act');
    if (payload['cnf'] !== undefined) throw invalid('cnf');
    const scope = typeof payload['scope'] === 'string' ? payload['scope'] : '';
    return { id: clientId, scopes: new Set(scope.split(' ').filter(Boolean)) };
  }
}
