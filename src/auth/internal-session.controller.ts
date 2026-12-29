import { Body, Controller, Header, HttpCode, Post, Req, UseFilters } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentService, ServiceToService, type ServiceIdentity } from '@konnectere/bff-kit';
import type { Request } from 'express';
import { parseOrBadRequest } from '../common/zod.js';
import { metaOf } from './auth.controller.js';
import { sessionTokenRefreshBody } from './auth.dto.js';
import { InternalErrorFilter } from './internal-error.filter.js';
import { SessionTokenService, type SessionTokenResult } from './session-token.service.js';

/**
 * API interna M2M (`X-Api-Key`) para el BFF proxy en modo `session-token`: entrega el access token del IdP
 * de una sesión, refrescándolo si hace falta. Sin cookie de sesión ni CSRF (`@ServiceToService`). Como el
 * resto de `/internal/*`, no aplica rate limit por IP (la protege la API key y la red interna).
 */
@ApiTags('internal')
@Controller('internal')
@ServiceToService()
@UseFilters(InternalErrorFilter)
@SkipThrottle()
@ApiSecurity('api-key')
@ApiHeader({ name: 'X-Api-Key', required: true })
export class InternalSessionController {
  constructor(private readonly tokens: SessionTokenService) {}

  @Post('session/refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Access token del IdP de una sesión (refresca si venció o vence pronto). Errores con `code`: 401 SESSION_NOT_FOUND, SESSION_REFRESH_REJECTED, SESSION_NO_REFRESH_TOKEN o INVALID_API_KEY; 400 SESSION_WITHOUT_IDP_TOKEN o INVALID_REQUEST',
  })
  refresh(
    @Body() body: unknown,
    @CurrentService() service: ServiceIdentity | undefined,
    @Req() req: Request,
  ): Promise<SessionTokenResult> {
    const { sid } = parseOrBadRequest(sessionTokenRefreshBody, body);
    return this.tokens.forService(sid, service?.id, metaOf(req));
  }
}
