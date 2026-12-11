import type { ItemMeta } from './types';
import { randomId, type Sink, type SinkFactory } from './transfer';

/** A fully received item, ready to be handed to the OS (save picker / download / zip). */
export interface ReceivedFile {
    id: string;
    name: string;
    relPath: string;
    mime: string;
    size: number;
    getBlob(): Promise<Blob>;
    cleanup(): Promise<void>;
}

export interface SinkStore {
    readonly mode: 'opfs' | 'memory';
    factory: SinkFactory;
    get(id: string): ReceivedFile | undefined;
    all(): ReceivedFile[];
    dispose(): Promise<void>;
}

export function opfsSupported(): boolean {
    try {
        return (
            !!navigator.storage?.getDirectory &&
            typeof FileSystemFileHandle !== 'undefined' &&
            'createWritable' in FileSystemFileHandle.prototype
        );
    } catch {
        return false;
    }
}

const DIR = 'sidedrop';
// A tab holds this lock for as long as it lives, so that another one can tell whose folder is abandoned.
const LOCK_PREFIX = 'sidedrop-tab:';

/** Resolves to this page's own folder, creating it on the first call. */
export type TabFolder = () => Promise<FileSystemDirectoryHandle>;

export function createTabFolder(): TabFolder {
    let folder: Promise<FileSystemDirectoryHandle> | null = null;
    return () =>
        (folder ??= openTabFolder().catch((err: unknown) => {
            folder = null;
            throw err;
        }));
}

async function openTabFolder(): Promise<FileSystemDirectoryHandle> {
    const id = randomId();
    const locked = await holdLock(LOCK_PREFIX + id);
    const root = await navigator.storage.getDirectory();
    const shared = await root.getDirectoryHandle(DIR, { create: true });
    const own = await shared.getDirectoryHandle(id, { create: true });
    // Without locks a closed tab's folder looks like an open one's, so nothing is removed.
    if (locked) void removeAbandoned(shared).catch(() => undefined);
    return own;
}

/** Takes a lock the page keeps until it is closed. False where the browser has no Web Locks. */
function holdLock(name: string): Promise<boolean> {
    if (!navigator.locks) return Promise.resolve(false);
    return new Promise((resolve) => {
        navigator.locks
            .request(name, () => {
                resolve(true);
                return new Promise<never>(() => {});
            })
            .catch(() => resolve(false));
    });
}

/** Removes the folders of tabs that closed or reloaded with files still in them. */
async function removeAbandoned(shared: FileSystemDirectoryHandle): Promise<void> {
    const folders: string[] = [];
    for await (const [name, handle] of shared.entries()) {
        if (handle.kind === 'directory') folders.push(name);
    }
    // Asked after listing: a tab takes its lock before it creates its folder.
    const { held = [] } = await navigator.locks.query();
    const alive = new Set(held.map((lock) => lock.name));
    for (const name of folders) {
        if (!alive.has(LOCK_PREFIX + name)) await shared.removeEntry(name, { recursive: true });
    }
}

const pageFolder = createTabFolder();

export function createSinkStore(tabFolder: TabFolder = pageFolder): SinkStore {
    const useOpfs = opfsSupported();
    const received = new Map<string, ReceivedFile>();
    // Opened at once rather than with the first file, so that leftovers go as soon as the app starts.
    if (useOpfs) void tabFolder().catch(() => undefined);

    const keep = ({ sink, file }: { sink: OpenSink; file: ReceivedFile }): Sink => {
        received.set(file.id, file);
        return {
            ...sink,
            async discard() {
                await file.cleanup();
                received.delete(file.id);
            },
        };
    };

    const factory: SinkFactory = async (meta) => {
        if (useOpfs) {
            try {
                return keep(await opfsSink(await tabFolder(), meta));
            } catch {
                /* OPFS refused (private window, quota): keep receiving in memory */
            }
        }
        return keep(memorySink(meta));
    };

    return {
        mode: useOpfs ? 'opfs' : 'memory',
        factory,
        get: (id) => received.get(id),
        all: () => [...received.values()],
        async dispose() {
            for (const f of received.values()) await f.cleanup().catch(() => undefined);
            received.clear();
        },
    };
}

type OpenSink = Omit<Sink, 'discard'>;

async function opfsSink(
    dir: FileSystemDirectoryHandle,
    meta: ItemMeta,
): Promise<{ sink: OpenSink; file: ReceivedFile }> {
    const fname = `${meta.id}.part`;
    const handle = await dir.getFileHandle(fname, { create: true });
    const writable = await handle.createWritable({ keepExistingData: true });

    const sink: OpenSink = {
        async writeAt(offset, data) {
            await writable.write({ type: 'write', position: offset, data });
        },
        async close() {
            await writable.close();
        },
    };
    const file: ReceivedFile = {
        id: meta.id,
        name: meta.name,
        relPath: meta.relPath ?? meta.name,
        mime: meta.mime,
        size: meta.size,
        async getBlob() {
            return handle.getFile();
        },
        async cleanup() {
            // An unfinished file is held by its writer; aborting a finished one changes nothing.
            await writable.abort().catch(() => undefined);
            try {
                await dir.removeEntry(fname);
            } catch {
                /* already gone */
            }
        },
    };
    return { sink, file };
}

function memorySink(meta: ItemMeta): { sink: OpenSink; file: ReceivedFile } {
    const buf = new Uint8Array(meta.size);
    let max = 0;
    const sink: OpenSink = {
        async writeAt(offset, data) {
            buf.set(data, offset);
            max = Math.max(max, offset + data.byteLength);
        },
        async close() {},
    };
    const file: ReceivedFile = {
        id: meta.id,
        name: meta.name,
        relPath: meta.relPath ?? meta.name,
        mime: meta.mime,
        size: meta.size,
        async getBlob() {
            return new Blob([buf.subarray(0, max || meta.size)], { type: meta.mime || 'application/octet-stream' });
        },
        async cleanup() {},
    };
    return { sink, file };
}
