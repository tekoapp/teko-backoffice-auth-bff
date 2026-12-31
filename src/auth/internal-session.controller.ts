import { Body, Controller, Header, HttpCode, Post, Req, UseFilters } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentService, type ServiceIdentity } from '@konnectere/bff-kit';
import type { Request } from 'express';
import { parseOrBadRequest } from '../common/zod.js';
import {
  InternalApi,
  RequireServiceScope,
  SessionDelegation,
} from '../internal/service-jwt.guard.js';
import { metaOf } from './auth.controller.js';
import { sessionTokenRefreshBody } from './auth.dto.js';
import { InternalErrorFilter } from './internal-error.filter.js';
import { SessionTokenService, type SessionTokenResult } from './session-token.service.js';

/**
 * API interna M2M: entrega el access token del IdP de una sesión a un BFF con delegación, refrescándolo si hace
 * falta. Exige un token `client_credentials` de guardian con `auth-bff:session.refresh`, de un cliente de
 * `INTERNAL_AUTH_SESSION_CLIENT_IDS`, y el `userId` de la sesión que pide. Sin cookie de sesión ni CSRF ni rate
 * limit por IP (como el resto de `/internal/*`).
 */
@ApiTags('internal')
@Controller('internal')
@InternalApi()
@RequireServiceScope('auth-bff:session.refresh')
@SessionDelegation()
@UseFilters(InternalErrorFilter)
@SkipThrottle()
export class InternalSessionController {
  constructor(private readonly tokens: SessionTokenService) {}

  @Post('session/refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Access token del IdP de una sesión (refresca si venció o vence pronto). Errores con `code`: 401 SESSION_NOT_FOUND, SESSION_REFRESH_REJECTED, SESSION_NO_REFRESH_TOKEN o INVALID_SERVICE_TOKEN; 403 SERVICE_FORBIDDEN; 503 IDP_UNAVAILABLE o SERVICE_AUTH_UNAVAILABLE; 400 SESSION_WITHOUT_IDP_TOKEN o INVALID_REQUEST',
  })
  refresh(
    @Body() body: unknown,
    @CurrentService() service: ServiceIdentity | undefined,
    @Req() req: Request,
  ): Promise<SessionTokenResult> {
    const { sid, userId } = parseOrBadRequest(sessionTokenRefreshBody, body);
    return this.tokens.forService(sid, userId, service?.id, metaOf(req));
  }
}
