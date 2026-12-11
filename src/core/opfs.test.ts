import { describe, expect, it, vi } from 'vitest';
import { createSinkStore, createTabFolder, opfsSupported } from './opfs';
import { meta } from '../test/fixtures';

/**
 * Where incoming bytes land before the user saves them: the browser's private
 * file system (OPFS) when it can write positioned chunks, memory otherwise. A
 * chunk written at the wrong offset corrupts the file; a part-file never removed
 * fills the user's disk. A small in-memory OPFS stands in for the browser's.
 */

class FakeWritable {
    readonly writes: Array<{ position: number; data: number[] }> = [];
    closed = false;
    aborted = false;

    async abort(): Promise<void> {
        // A finished file has nothing left to give up, as in a real stream.
        if (!this.closed) this.aborted = true;
    }

    async write(cmd: { type: string; position: number; data: Uint8Array }): Promise<void> {
        this.writes.push({ position: cmd.position, data: [...cmd.data] });
    }

    async close(): Promise<void> {
        this.closed = true;
    }
}

class FakeFileHandle {
    readonly writable = new FakeWritable();
    readonly writableOptions: unknown[] = [];

    constructor(readonly name: string) {}

    async createWritable(options: unknown): Promise<FakeWritable> {
        this.writableOptions.push(options);
        return this.writable;
    }

    async getFile(): Promise<File> {
        return new File(['from-opfs'], this.name);
    }
}

class FakeDirectory {
    readonly kind = 'directory';
    readonly dirs = new Map<string, FakeDirectory>();
    readonly files = new Map<string, FakeFileHandle>();
    readonly removed: string[] = [];

    async getDirectoryHandle(name: string, options: { create: boolean }): Promise<FakeDirectory> {
        expect(options).toEqual({ create: true });
        let dir = this.dirs.get(name);
        if (!dir) {
            dir = new FakeDirectory();
            this.dirs.set(name, dir);
        }
        return dir;
    }

    async getFileHandle(name: string, options: { create: boolean }): Promise<FakeFileHandle> {
        expect(options).toEqual({ create: true });
        const handle = new FakeFileHandle(name);
        this.files.set(name, handle);
        return handle;
    }

    async removeEntry(name: string, options?: { recursive: boolean }): Promise<void> {
        const folder = options?.recursive && this.dirs.delete(name);
        if (!folder && !this.files.delete(name)) throw new Error('NotFoundError');
        this.removed.push(name);
    }

    async *entries(): AsyncGenerator<[string, { kind: string }]> {
        for (const [name, dir] of this.dirs) yield [name, dir];
        for (const name of this.files.keys()) yield [name, { kind: 'file' }];
    }
}

/** Web Locks shared by every "tab" of a test: a lock stays held until the test closes its tab. */
class FakeLocks {
    readonly held = new Set<string>();

    request(name: string, hold: () => Promise<never>): Promise<never> {
        this.held.add(name);
        return hold();
    }

    async query(): Promise<{ held: Array<{ name: string }> }> {
        return { held: [...this.held].map((name) => ({ name })) };
    }
}

/** Gives the page an OPFS root (and, unless told otherwise, a writable file handle class). */
function installOpfs(
    root: FakeDirectory | Error,
    opts: { createWritable?: boolean; locks?: FakeLocks | null | { request: () => Promise<never> } } = {},
): void {
    const getDirectory = async (): Promise<FakeDirectory> => {
        if (root instanceof Error) throw root;
        return root;
    };
    vi.stubGlobal('navigator', {
        storage: { getDirectory },
        locks: opts.locks === undefined ? new FakeLocks() : opts.locks,
    });
    const Handle =
        opts.createWritable === false
            ? class {}
            : class {
                  createWritable(): void {}
              };
    vi.stubGlobal('FileSystemFileHandle', Handle);
}

async function blobText(blob: Blob): Promise<string> {
    return new TextDecoder().decode(await blob.arrayBuffer());
}

/** A store of its own tab: tabs never share a folder. */
const openStore = () => createSinkStore(createTabFolder());

/** The folder shared by all tabs, and the ones the tabs made inside it. */
const shared = (root: FakeDirectory) => root.dirs.get('sidedrop')!;
const tabs = (root: FakeDirectory) => [...shared(root).dirs.values()];

/** Lets the background clean-up run to its end. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('opfsSupported', () => {
    it('is false in a browser without OPFS', () => {
        expect(opfsSupported()).toBe(false);
    });

    it('is true when there is an OPFS root and file handles can be written to', () => {
        installOpfs(new FakeDirectory());
        expect(opfsSupported()).toBe(true);
    });

    it('is false when file handles cannot be written to (older Safari)', () => {
        installOpfs(new FakeDirectory(), { createWritable: false });
        expect(opfsSupported()).toBe(false);
    });

    it('is false when merely asking for storage throws', () => {
        vi.stubGlobal('navigator', {
            get storage(): never {
                throw new Error('SecurityError');
            },
        });
        expect(opfsSupported()).toBe(false);
    });
});

describe('OPFS-backed store', () => {
    it('writes each chunk at its offset into a part-file in its own folder', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const store = openStore();
        expect(store.mode).toBe('opfs');

        const sink = await store.factory(meta({ id: 'abc', size: 4 }));
        await sink.writeAt(2, new Uint8Array([3, 4]));
        await sink.writeAt(0, new Uint8Array([1, 2]));
        await sink.close();

        const handle = tabs(root)[0]?.files.get('abc.part');
        expect(handle?.writableOptions).toEqual([{ keepExistingData: true }]);
        expect(handle?.writable.writes).toEqual([
            { position: 2, data: [3, 4] },
            { position: 0, data: [1, 2] },
        ]);
        expect(handle?.writable.closed).toBe(true);
    });

    it('describes the received file and reads it back from OPFS', async () => {
        installOpfs(new FakeDirectory());
        const store = openStore();
        await store.factory(meta({ id: 'abc', name: 'a.txt', relPath: 'docs/a.txt', mime: 'text/plain', size: 9 }));
        await store.factory(meta({ id: 'def', name: 'b.txt', relPath: undefined }));

        const file = store.get('abc');
        expect(file).toMatchObject({ id: 'abc', name: 'a.txt', relPath: 'docs/a.txt', mime: 'text/plain', size: 9 });
        expect(await blobText(await file!.getBlob())).toBe('from-opfs');
        expect(store.get('def')?.relPath).toBe('b.txt');
        expect(store.all().map((f) => f.id)).toEqual(['abc', 'def']);
        expect(store.get('nope')).toBeUndefined();
    });

    it('removes the part-file on cleanup, and shrugs when it is already gone', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const store = openStore();
        await store.factory(meta({ id: 'abc' }));
        const file = store.get('abc')!;

        await file.cleanup();
        await file.cleanup();

        expect(tabs(root)[0]?.removed).toEqual(['abc.part']);
    });

    it('removes every part-file and forgets them on dispose', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const store = openStore();
        await store.factory(meta({ id: 'a' }));
        await store.factory(meta({ id: 'b' }));

        await store.dispose();

        expect(tabs(root)[0]?.removed).toEqual(['a.part', 'b.part']);
        expect(store.all()).toEqual([]);
        expect(store.get('a')).toBeUndefined();
    });

    it('keeps receiving into memory when OPFS refuses a file', async () => {
        installOpfs(new Error('QuotaExceededError'));
        const store = openStore();
        expect(store.mode).toBe('opfs');

        const sink = await store.factory(meta({ id: 'abc', size: 3, mime: 'text/plain' }));
        await sink.writeAt(0, new TextEncoder().encode('hey'));

        expect(await blobText(await store.get('abc')!.getBlob())).toBe('hey');
    });

    it('gives up an unfinished file entirely when it is discarded', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const store = openStore();
        const sink = await store.factory(meta({ id: 'abc' }));
        const handle = tabs(root)[0]!.files.get('abc.part')!;

        await sink.discard();

        expect(handle.writable.aborted).toBe(true);
        expect(tabs(root)[0]?.removed).toEqual(['abc.part']);
        expect(store.get('abc')).toBeUndefined();
    });

    it('releases an unfinished file on dispose, so that it can be removed', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const store = openStore();
        await store.factory(meta({ id: 'abc' }));
        const handle = tabs(root)[0]!.files.get('abc.part')!;

        await store.dispose();

        expect(handle.writable.aborted).toBe(true);
    });
});

describe('OPFS: each tab keeps to its own folder', () => {
    it('removes what closed tabs left behind as soon as the app starts', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const store = createTabFolder();
        const left = await root.getDirectoryHandle('sidedrop', { create: true });
        await left.getDirectoryHandle('closed-tab', { create: true });
        await left.getFileHandle('loose.part', { create: true });

        createSinkStore(store);
        await settle();

        expect(shared(root).dirs.has('closed-tab')).toBe(false);
        // Only folders are anyone's: a loose file is left alone.
        expect(shared(root).files.has('loose.part')).toBe(true);
        expect(shared(root).dirs.size).toBe(1);
    });

    it('never removes the folder of a tab that is still open', async () => {
        const root = new FakeDirectory();
        const locks = new FakeLocks();
        installOpfs(root, { locks });
        const first = openStore();
        await first.factory(meta({ id: 'one' }));

        const second = openStore();
        await second.factory(meta({ id: 'two' }));
        await settle();

        expect(tabs(root).flatMap((dir) => [...dir.files.keys()])).toEqual(['one.part', 'two.part']);
        expect(locks.held.size).toBe(2);
    });

    it('uses one folder for every session of the page', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const folder = createTabFolder();

        await createSinkStore(folder).factory(meta({ id: 'one' }));
        await createSinkStore(folder).factory(meta({ id: 'two' }));

        expect(tabs(root)).toHaveLength(1);
    });

    it.each([
        ['the browser has no Web Locks', null],
        ['the lock is refused', { request: () => Promise.reject(new Error('SecurityError')) }],
    ])('removes nothing when %s', async (_case, locks) => {
        const root = new FakeDirectory();
        installOpfs(root, { locks });
        const left = await root.getDirectoryHandle('sidedrop', { create: true });
        await left.getDirectoryHandle('other-tab', { create: true });

        await openStore().factory(meta({ id: 'abc' }));
        await settle();

        expect(shared(root).dirs.has('other-tab')).toBe(true);
        expect(shared(root).dirs.size).toBe(2);
    });

    it('carries on when a leftover cannot be removed', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const left = await root.getDirectoryHandle('sidedrop', { create: true });
        await left.getDirectoryHandle('stuck-tab', { create: true });
        left.removeEntry = () => Promise.reject(new Error('NoModificationAllowedError'));
        const store = openStore();

        await (await store.factory(meta({ id: 'abc' }))).writeAt(0, new Uint8Array([1]));
        await settle();

        expect(store.get('abc')).toBeDefined();
    });

    it('tries the folder again after a failure', async () => {
        const root = new FakeDirectory();
        installOpfs(root);
        const getDirectory = vi.spyOn(navigator.storage, 'getDirectory');
        getDirectory.mockRejectedValueOnce(new Error('QuotaExceededError'));
        const folder = createTabFolder();

        await expect(folder()).rejects.toThrow('QuotaExceededError');

        await expect(folder()).resolves.toBeDefined();
    });
});

describe('memory-backed store', () => {
    it('reassembles chunks written out of order', async () => {
        const store = createSinkStore();
        expect(store.mode).toBe('memory');

        const sink = await store.factory(meta({ id: 'm', size: 5, mime: 'text/plain' }));
        await sink.writeAt(3, new TextEncoder().encode('lo'));
        await sink.writeAt(0, new TextEncoder().encode('hel'));
        await sink.close();

        const blob = await store.get('m')!.getBlob();
        expect(await blobText(blob)).toBe('hello');
        expect(blob.type).toBe('text/plain');
    });

    it('hands over only what arrived when the transfer stopped early', async () => {
        const store = createSinkStore();
        const sink = await store.factory(meta({ id: 'm', size: 10 }));
        await sink.writeAt(0, new Uint8Array([1, 2, 3]));

        expect((await store.get('m')!.getBlob()).size).toBe(3);
    });

    it('hands over a full-size blob of an untyped file nothing was written to', async () => {
        const store = createSinkStore();
        await store.factory(meta({ id: 'm', size: 4, mime: '', relPath: 'x/y.bin', name: 'y.bin' }));

        const file = store.get('m')!;
        const blob = await file.getBlob();
        expect(blob.size).toBe(4);
        expect(blob.type).toBe('application/octet-stream');
        expect(file.relPath).toBe('x/y.bin');
        await expect(file.cleanup()).resolves.toBeUndefined();
    });

    it('forgets everything on dispose', async () => {
        const store = createSinkStore();
        await store.factory(meta({ id: 'm' }));
        await store.dispose();
        expect(store.all()).toEqual([]);
    });
});
