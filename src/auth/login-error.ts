import { UnauthorizedException } from '@nestjs/common';

/** Códigos que el callback entrega al shell en `/auth/login?error=<código>`. */
export type LoginErrorCode =
  | 'invalid_state'
  | 'access_denied'
  | 'forbidden'
  | 'rate_limited'
  | 'login_failed'
  | 'provider_unavailable';

/** Fallo de login con el código para la pantalla; el mensaje queda para el log y la auditoría. */
export class LoginError extends UnauthorizedException {
  constructor(
    readonly code: LoginErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const NETWORK_CODES = new Set(['OAUTH_TIMEOUT', 'OAUTH_ABORT', 'temporarily_unavailable']);

/** Recorre `cause`: red caída, tiempo agotado o 5xx del IdP. */
export function isProviderUnavailable(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > 3) return false;
  const { message, code, status, cause } = error as {
    message?: unknown;
    code?: unknown;
    status?: unknown;
    cause?: unknown;
  };
  if (error instanceof TypeError && message === 'fetch failed') return true;
  if (typeof code === 'string' && NETWORK_CODES.has(code)) return true;
  if (typeof status === 'number' && status >= 500) return true;
  return isProviderUnavailable(cause, depth + 1);
}

export function loginErrorCode(exception: unknown): LoginErrorCode {
  if (exception instanceof LoginError) return exception.code;
  const status = (exception as { getStatus?: () => number } | null)?.getStatus?.();
  if (status === 429) return 'rate_limited';
  if (status === 403) return 'forbidden';
  return isProviderUnavailable(exception) ? 'provider_unavailable' : 'login_failed';
}
