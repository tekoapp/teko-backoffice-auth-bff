import { describe, expect, it } from 'vitest';
import { testEnv } from '../../test/support/env.js';
import { loadConfig } from './app-config.js';

const base = {
  INTERNAL_AUTH_ISSUER: 'https://id.example.test/',
  INTERNAL_AUTH_TENANT_ID: 'tenant-1',
  INTERNAL_AUTH_CLIENT_IDS: ' cl_a , cl_b ',
  INTERNAL_AUTH_SESSION_CLIENT_IDS: 'cl_a',
};
const load = (env: Record<string, string>) => loadConfig(testEnv(env)).internalAuth;

describe('configuración de la API interna', () => {
  it('sin tenant ni clientes queda apagada, aunque haya emisor', () => {
    expect(load({})).toBeUndefined();
    expect(
      load({ INTERNAL_AUTH_ISSUER: 'https://id.example.test', INTERNAL_AUTH_CLIENT_IDS: '' }),
    ).toBeUndefined();
  });

  it('deriva el JWKS del emisor y usa la audiencia por defecto', () => {
    expect(load(base)).toEqual({
      issuer: 'https://id.example.test/',
      jwksUri: 'https://id.example.test/.well-known/jwks.json',
      audience: 'urn:teko-backoffice:auth-bff',
      tenantId: 'tenant-1',
      clientIds: ['cl_a', 'cl_b'],
      sessionClientIds: ['cl_a'],
    });
  });

  it('admite audiencia y JWKS propios', () => {
    expect(
      load({
        ...base,
        INTERNAL_AUTH_AUDIENCE: 'urn:otra',
        INTERNAL_AUTH_JWKS_URI: 'https://interno.example.test/jwks',
      }),
    ).toMatchObject({ audience: 'urn:otra', jwksUri: 'https://interno.example.test/jwks' });
  });

  it.each(['INTERNAL_AUTH_ISSUER', 'INTERNAL_AUTH_TENANT_ID', 'INTERNAL_AUTH_CLIENT_IDS'])(
    'a medio configurar no arranca (falta %s)',
    (name) => {
      expect(() => load({ ...base, [name]: '' })).toThrow('INTERNAL_AUTH');
    },
  );

  it('la delegación de sesión es un subconjunto de la allowlist', () => {
    expect(() => load({ ...base, INTERNAL_AUTH_SESSION_CLIENT_IDS: 'cl_x' })).toThrow(
      'INTERNAL_AUTH_SESSION_CLIENT_IDS',
    );
    expect(load({ ...base, INTERNAL_AUTH_SESSION_CLIENT_IDS: '' })?.sessionClientIds).toEqual([]);
  });

  it('en producción no acepta claves por http', () => {
    expect(() =>
      loadConfig(
        testEnv({
          ...base,
          INTERNAL_AUTH_ISSUER: 'http://id.example.test',
          NODE_ENV: 'production',
          COOKIE_SECURE: 'true',
          ALLOW_LOG_NOTIFIER: 'true',
        }),
      ),
    ).toThrow('INTERNAL_AUTH_JWKS_URI');
  });
});
