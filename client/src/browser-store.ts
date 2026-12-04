import type { Analysis, Comparison } from './api.js';
import type { Project } from '../../shared/project.js';

export type StoredProject = Project & {
  id: string;
  revision: number;
  analysis?: Analysis;
  comparison?: Comparison;
  preview?: Uint8Array<ArrayBuffer>;
};
const store = 'projects';
let connection: Promise<IDBDatabase> | undefined;

function open() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('sonicforge', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: 'id' });
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        connection = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => { connection = undefined; reject(request.error); };
  });
  return connection;
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (table: IDBObjectStore) => Promise<T>) {
  const db = await open();
  const tx = db.transaction(store, mode);
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Browser storage transaction was aborted.'));
  });
  const [value] = await Promise.all([run(tx.objectStore(store)), complete]);
  return value;
}

export const allProjects = () => transaction('readonly', async table => result<StoredProject[]>(table.getAll()));
export const getProject = (id: string) => transaction('readonly', async table => result<StoredProject | undefined>(table.get(id)));

export async function updateProject(id: string, update: (previous: StoredProject | undefined) => StoredProject) {
  return transaction('readwrite', async table => {
    const previous = await result<StoredProject | undefined>(table.get(id));
    const next = update(previous);
    await result(table.put(next));
    return next;
  });
}
