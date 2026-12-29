import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { PROBLEM_JSON } from '@konnectere/bff-kit';
import type { Request, Response } from 'express';
import { STATUS_CODES } from 'node:http';
import { SessionError, type SessionErrorCode } from './session-error.js';

/** Errores propios del controller que no son de sesión: la API key (401/403), el body (400) o una falla. */
function codeFor(exception: unknown, status: number): SessionErrorCode {
  if (exception instanceof SessionError) return exception.code;
  if (status === 401 || status === 403) return 'INVALID_API_KEY';
  return status < 500 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR';
}

function writeProblem(exception: unknown, host: ArgumentsHost, logger: Logger): void {
  const http = host.switchToHttp();
  const request = http.getRequest<Request & { requestId?: string }>();
  const status = exception instanceof HttpException ? exception.getStatus() : 500;
  if (status >= 500) {
    logger.error(
      `[${request.requestId ?? '-'}] ${exception instanceof Error ? (exception.stack ?? exception.message) : String(exception)}`,
    );
  }
  http
    .getResponse<Response>()
    .status(status)
    .type(PROBLEM_JSON)
    .send(
      JSON.stringify({
        type: 'about:blank',
        title: STATUS_CODES[status],
        status,
        ...(exception instanceof HttpException ? { detail: exception.message } : {}),
        code: codeFor(exception, status),
        instance: request.url,
        ...(request.requestId ? { requestId: request.requestId } : {}),
      }),
    );
}

/** `application/problem+json` con `code` para la API interna de sesión; también cubre al guard de API key. */
@Catch()
export class InternalErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(InternalErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    writeProblem(exception, host, this.logger);
  }
}

/** El mismo `code` en las rutas del navegador, solo para los errores de sesión; el resto sigue igual. */
@Catch(SessionError)
export class SessionErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(SessionErrorFilter.name);

  catch(exception: SessionError, host: ArgumentsHost): void {
    writeProblem(exception, host, this.logger);
  }
}
