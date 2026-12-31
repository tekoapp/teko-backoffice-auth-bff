import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiBearerAuth } from '@nestjs/swagger';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { SessionError } from '../auth/session-error.js';
import {
  IssuerKeysUnavailableError,
  ServiceTokenVerifier,
  type VerifiedService,
} from './service-token.verifier.js';

export const SCOPES = 'internal:scopes';
const SESSION_DELEGATION = 'internal:session-delegation';
export const SERVICE_SECURITY_SCHEME = 'service';

export type InternalScope =
  'auth-bff:session.refresh' | 'auth-bff:users.manage' | 'auth-bff:roles.manage';

export type ServiceRequest = Request & { service?: VerifiedService };

/** Scopes que exige la ruta. Los del controller y los del método se suman (hacen falta todos). */
export const RequireServiceScope = (...scopes: InternalScope[]) => SetMetadata(SCOPES, scopes);

/** La ruta entrega credenciales de una sesión: solo los clientes con delegación de sesión. */
export const SessionDelegation = () => SetMetadata(SESSION_DELEGATION, true);

/** Controller de `/internal/*`: se autentica con un token de servicio de guardian, sin cookie ni CSRF. */
export const InternalApi = () =>
  applyDecorators(UseGuards(ServiceJwtGuard), ApiBearerAuth(SERVICE_SECURITY_SCHEME));

const unauthorized = (): SessionError =>
  new SessionError('INVALID_SERVICE_TOKEN', 'Token de servicio ausente o inválido');
const forbidden = (): SessionError =>
  new SessionError('SERVICE_FORBIDDEN', 'El servicio no está habilitado para esta operación', 403);

const bearer = (header: string | undefined): string | undefined =>
  /^Bearer +(\S+) *$/i.exec(header ?? '')?.[1];

/**
 * Autoriza `/internal/*`: token válido, cliente en la allowlist, scope de la ruta y, para las que entregan credenciales
 * de sesión, delegación explícita. Una ruta sin `@RequireServiceScope` se niega (falla cerrado).
 */
@Injectable()
export class ServiceJwtGuard implements CanActivate {
  private readonly logger = new Logger(ServiceJwtGuard.name);

  constructor(
    private readonly verifier: ServiceTokenVerifier,
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ServiceRequest>();
    const service = await this.authenticate(request);
    const targets = [context.getHandler(), context.getClass()];
    const required = this.reflector.getAllAndMerge<InternalScope[]>(SCOPES, targets);
    const delegation = this.reflector.getAllAndOverride<boolean>(SESSION_DELEGATION, targets);
    const settings = this.config.internalAuth;
    const allowed =
      settings?.clientIds.includes(service.id) &&
      required.length > 0 &&
      required.every((scope) => service.scopes.has(scope)) &&
      (!delegation || settings.sessionClientIds.includes(service.id));
    if (!allowed) {
      this.logger.warn(`servicio ${service.id} sin permiso para ${request.method} ${request.path}`);
      throw forbidden();
    }
    request.service = service;
    return true;
  }

  private async authenticate(request: ServiceRequest): Promise<VerifiedService> {
    const token = bearer(request.headers.authorization);
    if (!token) throw unauthorized();
    let service: VerifiedService | undefined;
    try {
      service = await this.verifier.verify(token);
    } catch (error) {
      if (error instanceof IssuerKeysUnavailableError) {
        this.logger.error(`claves del emisor no disponibles: ${error.message}`);
        throw new SessionError(
          'SERVICE_AUTH_UNAVAILABLE',
          'No se pudo validar el token de servicio',
          503,
        );
      }
      // Solo el código del error: nunca el token.
      this.logger.warn(
        `token de servicio rechazado: ${(error as { code?: string }).code ?? 'ERR'}`,
      );
      throw unauthorized();
    }
    if (!service) throw unauthorized();
    return service;
  }
}
