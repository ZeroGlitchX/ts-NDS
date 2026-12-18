import { capacities } from "./backup.js";
import { digest } from "./state.js";

const table = "progress";
const memory = new Map<string, Uint8Array>();
const temporary = "Storage unavailable. Saves last until this page closes. Export .sav to keep progress.";
const protectedSave = "Stored save protected. Export .sav to keep this progress. Reset to return to the stored save.";
const conflict = "Save changed in another tab or storage failed. Original protected. Export .sav to keep progress.";

function same(a?: Uint8Array, b?: Uint8Array) {
    return a === b || (a instanceof Uint8Array && b instanceof Uint8Array &&
        a.length === b.length && a.every((v, i) => b[i] === v));
}

function database() {
    return new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("ts-nds", 1);
        let expired = false;
        const fail = () => {
            expired = true;
            clearTimeout(timer);
            reject(new Error(temporary));
        };
        const timer = setTimeout(fail, 3000);
        request.onblocked = request.onerror = fail;
        request.onupgradeneeded = () => request.result.createObjectStore(table);
        request.onsuccess = () => {
            clearTimeout(timer);
            const db = request.result;
            if (expired) return db.close();
            db.onversionchange = () => db.close();
            resolve(db);
        };
    });
}

function transaction<T>(db: IDBDatabase, mode: IDBTransactionMode, start: (store: IDBObjectStore) => IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(table, mode);
        const request = start(tx.objectStore(table));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error ?? new Error(conflict));
    });
}

interface Battery { id: string; checksum: string; bytes: Uint8Array }

export class GameSaves {
    readonly slots = new Set<number>();
    private db?: IDBDatabase;
    private quick?: Uint8Array;
    private pending = Promise.resolve();
    private stored?: Uint8Array;
    private locked = false;
    private detached = false;
    raw: Uint8Array;
    warning = "";

    constructor(readonly id: string, private readonly size: number) {
        this.raw = new Uint8Array(size).fill(255);
    }

    private get key() { return this.id + "/battery"; }
    get persistent() { return !!this.db; }
    get canImport() { return !this.locked; }
    get baseline() { return this.stored ?? new Uint8Array(this.size).fill(255); }

    async open() {
        try {
            const db = this.db = await database();
            const keys = await transaction(db, "readonly", store => store.getAllKeys(
                IDBKeyRange.bound(this.id + "/1", this.id + "/9")));
            for (const key of keys) this.slots.add(Number(String(key).slice(-1)));
            const record: Battery | undefined = await transaction(db, "readonly", store => store.get(this.key));
            if (record !== undefined) {
                if (record?.id !== this.id || !(record.bytes instanceof Uint8Array) ||
                    !this.validSize(record.bytes.length) || digest(record.bytes) !== record.checksum) {
                    this.locked = true;
                    this.warning = "Invalid cartridge save. Original protected. Use a state slot to keep progress.";
                    return;
                }
                this.raw = this.stored = record.bytes;
            }
        } catch {
            this.db?.close();
            this.db = undefined;
            this.warning = temporary;
            for (let n = 1; n <= 9; n++) if (memory.has(this.id + "/" + n)) this.slots.add(n);
            const bytes = memory.get(this.key);
            if (bytes) this.raw = this.stored = bytes;
        }
    }

    validSize(length: number) {
        const size = this.size || this.stored?.length;
        return size ? length === size : capacities.includes(length);
    }

    close() {
        this.quick = undefined;
        void this.pending.then(() => this.db?.close());
    }

    async settled() { await this.pending; }

    // Compare and swap within one transaction. A failed import or power loss
    // must leave the old record readable, including its recovery copy.
    private async write(bytes: Uint8Array, backup = false) {
        const key = this.key;
        if (!this.validSize(bytes.length)) throw new Error("Incorrect cartridge save size.");
        if (this.db) {
            const record: Battery = { id: this.id, checksum: digest(bytes), bytes };
            await transaction(this.db, "readwrite", store => {
                const read = store.get(key);
                read.onsuccess = () => {
                    const previous: Battery | undefined = read.result;
                    if (!same(previous?.bytes, this.stored) ||
                        previous !== undefined && (previous?.id !== this.id || !(previous.bytes instanceof Uint8Array) ||
                        digest(previous.bytes) !== previous.checksum)) return store.transaction.abort();
                    if (backup && previous) store.put(previous, key + "/backup");
                    store.put(record, key);
                };
                return read;
            });
        } else {
            if (backup && this.stored) memory.set(key + "/backup", this.stored);
            memory.set(key, bytes);
        }
        this.stored = bytes;
    }

    changed(bytes: Uint8Array) {
        this.raw = bytes;
        if (this.locked || this.detached) return this.pending;
        this.pending = this.pending.then(async () => {
            if (this.locked || same(bytes, this.stored)) return;
            try { await this.write(bytes); }
            catch {
                this.locked = true;
                this.warning = conflict;
            }
        });
        return this.pending;
    }

    async replace(bytes: Uint8Array) {
        await this.pending;
        if (this.locked) throw new Error(this.warning);
        try { await this.write(bytes, true); }
        catch { throw new Error("Import failed. Stored data may have changed or storage is full. The current game was kept."); }
        this.reset();
    }

    reset() {
        this.raw = this.baseline;
        this.detached = false;
        if (!this.locked) this.warning = this.db ? "" : temporary;
    }

    protect(bytes: Uint8Array) {
        this.raw = bytes;
        if (this.locked || this.detached || same(bytes, this.baseline)) return;
        this.detached = true;
        this.warning = protectedSave;
    }

    async state(slot: number, data?: Uint8Array): Promise<Uint8Array> {
        if (!Number.isInteger(slot) || slot < 0 || slot > 9) throw new Error("Invalid state slot.");
        const key = this.id + "/" + slot;
        if (data) {
            if (!slot) this.quick = data;
            else if (this.db) await transaction(this.db, "readwrite", store => store.put(data, key));
            else memory.set(key, data);
            this.slots.add(slot);
            return data;
        }
        const saved = !slot ? this.quick : this.db ?
            await transaction(this.db, "readonly", store => store.get(key)) : memory.get(key);
        if (!(saved instanceof Uint8Array)) throw new Error("This state slot is empty.");
        return saved;
    }
}
