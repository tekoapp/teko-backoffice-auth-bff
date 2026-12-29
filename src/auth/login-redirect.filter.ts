import { Catch, Inject, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { loginErrorCode } from './login-error.js';

/**
 * El callback lo abre el navegador: un error vuelve a la pantalla de login con un código, nunca como JSON. Se aplica
 * también a los guards de la ruta (rate limit).
 */
@Catch()
export class LoginRedirectFilter implements ExceptionFilter {
  private readonly logger = new Logger(LoginRedirectFilter.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const code = loginErrorCode(exception);
    const requestId = http.getRequest<Request & { requestId?: string }>().requestId ?? '-';
    const reason = exception instanceof Error ? exception.message : 'error';
    this.logger.warn(`[${requestId}] Login rechazado (${code}): ${reason}`);
    http
      .getResponse<Response>()
      .redirect(302, `${this.config.appBaseUrl}/auth/login?error=${code}`);
  }
}
