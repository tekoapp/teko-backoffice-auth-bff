import { describe, expect, it } from 'vitest';
import { KeyedLock } from './keyed-lock.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('KeyedLock', () => {
  it('serializa las tareas de una misma clave en orden de llegada', async () => {
    const lock = new KeyedLock();
    const log: string[] = [];
    const task = (name: string) => async () => {
      log.push(`inicio ${name}`);
      await tick();
      log.push(`fin ${name}`);
      return name;
    };

    const results = await Promise.all([lock.run('a', task('1')), lock.run('a', task('2'))]);

    expect(results).toEqual(['1', '2']);
    expect(log).toEqual(['inicio 1', 'fin 1', 'inicio 2', 'fin 2']);
  });

  it('no bloquea claves distintas, sigue tras un error y no retiene claves', async () => {
    const lock = new KeyedLock();
    const log: string[] = [];
    const failing = lock.run('a', async () => {
      await tick();
      throw new Error('falló');
    });
    const next = lock.run('a', async () => log.push('a'));
    const other = lock.run('b', async () => log.push('b'));

    await expect(failing).rejects.toThrow('falló');
    await Promise.all([next, other]);
    await tick();

    expect(log).toEqual(['b', 'a']);
    expect(lock.size).toBe(0);
  });
});
