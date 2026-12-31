import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './app-config.js';

/** `.env.template` + el secreto del cliente, que nunca va en el repo. */
const template = () => ({
  ...(parseEnv(readFileSync('.env.template', 'utf8')) as Record<string, string>),
  AUTH_GUARDIAN_CLIENT_SECRET: 'secreto-de-prueba',
});

describe('.env.template', () => {
  it('configura solo guardian, con el recurso del backoffice y puerto 3201', () => {
    // Arrange
    const env = template();

    // Act
    const config = loadConfig(env);

    // Assert
    expect(config.port).toBe(3201);
    expect(config.providers.map((p) => p.id)).toEqual(['guardian']);
    expect(config.providers[0]).toMatchObject({
      issuer: 'http://localhost:8090',
      clientId: 'teko-backoffice',
      resource: ['urn:tekoapp:admin'],
      clientAuthMethod: 'client_secret_post',
      acrValues: 'urn:guardian:acr:2',
    });
  });

  it('no trae claves de servicio ni identidades: la API interna queda cerrada hasta configurarla', () => {
    const env = template() as Record<string, string>;

    expect(env['SERVICE_API_KEYS']).toBeUndefined();
    expect(env['INTERNAL_AUTH_AUDIENCE']).toBe('urn:teko-backoffice:auth-bff');
    expect(loadConfig(env).internalAuth).toBeUndefined();
  });

  it('vuelve a /auth/logged-out tras el logout, también sin POST_LOGOUT_REDIRECT_URI', () => {
    const { POST_LOGOUT_REDIRECT_URI, ...env } = template() as Record<string, string>;

    expect(POST_LOGOUT_REDIRECT_URI).toBe('http://localhost:5173/auth/logged-out');
    expect(loadConfig(env).postLogoutRedirectUri).toBe('http://localhost:5173/auth/logged-out');
  });

  it('traduce los permisos de guardian a los permisos de la UI', () => {
    const config = loadConfig(template());

    const granted = config.permissionMapper?.map([
      'admin:all',
      'categories:catalog:manage',
      'payments:refund:manage',
      'dashboard:read',
    ]);

    expect(granted).toEqual([
      'platform:admin',
      'teko:categories.read',
      'teko:categories.create',
      'teko:categories.update',
      'teko:categories.delete',
      'teko:payments-refund.manage',
      'teko:dashboard.read',
    ]);
  });
});
