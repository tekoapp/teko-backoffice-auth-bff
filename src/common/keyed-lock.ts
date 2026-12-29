const settled = (): void => undefined;

/**
 * Cola por clave dentro del proceso: las tareas de una misma clave corren de a una, en orden de llegada; las de claves
 * distintas no se esperan. Vale para una sola réplica.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  /** Cantidad de claves con tareas pendientes. */
  get size(): number {
    return this.tails.size;
  }

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(task);
    // La cola nunca queda rechazada: el error lo recibe quien pidió la tarea.
    const tail = result.then(settled, settled);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}
