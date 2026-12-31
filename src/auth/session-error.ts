import { HttpException, HttpStatus } from '@nestjs/common';

/** Causas estables que la API interna entrega en `code` (RFC 9457) para que el consumidor no lea el texto. */
export type SessionErrorCode =
  | 'SESSION_NOT_FOUND'
  | 'SESSION_REFRESH_REJECTED'
  | 'SESSION_NO_REFRESH_TOKEN'
  | 'SESSION_WITHOUT_IDP_TOKEN'
  | 'IDP_UNAVAILABLE'
  | 'INVALID_SERVICE_TOKEN'
  | 'SERVICE_FORBIDDEN'
  | 'SERVICE_AUTH_UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'INTERNAL_ERROR';

export class SessionError extends HttpException {
  constructor(
    readonly code: SessionErrorCode,
    message: string,
    status: HttpStatus = HttpStatus.UNAUTHORIZED,
  ) {
    super(message, status);
  }
}

export const sessionNotFound = (): SessionError =>
  new SessionError('SESSION_NOT_FOUND', 'Sesión inexistente o expirada');
