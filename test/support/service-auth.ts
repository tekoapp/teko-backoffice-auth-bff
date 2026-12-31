import { createLocalJWKSet } from 'jose';
import { signedAccessToken, testSigningKeys, type SigningKey } from './fakes.js';

export const INTERNAL_ISSUER = 'http://guardian.test';
export const INTERNAL_AUDIENCE = 'urn:teko-backoffice:auth-bff';
export const INTERNAL_TENANT = '01900000-0000-7000-8000-000000000001';
/** Cliente con delegación de sesión (core-bff). */
export const CORE_CLIENT = 'cl_core-bff';
/** Cliente de administración: en la allowlist general, sin delegación de sesión. */
export const ADMIN_CLIENT = 'cl_admin-bff';

export const SCOPE_SESSION = 'auth-bff:session.refresh';
export const SCOPE_ADMIN = 'auth-bff:users.manage auth-bff:roles.manage';

export const internalEnv = (): Record<string, string> => ({
  INTERNAL_AUTH_ISSUER: INTERNAL_ISSUER,
  INTERNAL_AUTH_TENANT_ID: INTERNAL_TENANT,
  INTERNAL_AUTH_CLIENT_IDS: `${CORE_CLIENT},${ADMIN_CLIENT}`,
  INTERNAL_AUTH_SESSION_CLIENT_IDS: CORE_CLIENT,
});

/** Claves públicas del guardian falso, en lugar del JWKS remoto. */
export async function testKeyResolver(): Promise<ReturnType<typeof createLocalJWKSet>> {
  return createLocalJWKSet((await testSigningKeys()).jwks);
}

export interface ServiceTokenOptions {
  clientId?: string;
  scope?: string;
  claims?: Record<string, unknown>;
  issuer?: string;
  audience?: string;
  expiresAt?: number;
  key?: SigningKey;
}

/** Access token `client_credentials` como el de guardian (`sub` = `client_id`). */
export function serviceToken(options: ServiceTokenOptions = {}): Promise<string> {
  const clientId = options.clientId ?? CORE_CLIENT;
  return signedAccessToken(
    {
      sub: clientId,
      client_id: clientId,
      tid: INTERNAL_TENANT,
      scope: options.scope ?? SCOPE_SESSION,
      ...options.claims,
    },
    {
      issuer: options.issuer ?? INTERNAL_ISSUER,
      audience: options.audience ?? INTERNAL_AUDIENCE,
      ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
      ...(options.key ? { key: options.key } : {}),
    },
  );
}
