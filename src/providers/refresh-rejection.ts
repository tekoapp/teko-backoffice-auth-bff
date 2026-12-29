import { AccessTokenError } from './access-token.js';

/** Errores del endpoint de tokens con los que el IdP da por terminada la sesión. */
const REJECTIONS = new Set(['invalid_grant', 'invalid_scope', 'invalid_target', 'access_denied']);

/**
 * `true` solo ante un rechazo explícito (o un access token nuevo que no verifica: el refresh token anterior ya se gastó).
 * Red caída, tiempo agotado, 5xx o cualquier respuesta inesperada no invalidan la sesión: se puede reintentar.
 */
export function isRefreshRejected(error: unknown): boolean {
  if (error instanceof AccessTokenError) return true;
  const code = (error as { error?: unknown } | null)?.error;
  return typeof code === 'string' && REJECTIONS.has(code);
}
