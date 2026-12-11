import * as fflate from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadBlob, saveAll, saveReceived, saveText } from './save';
import { collectingStream, decodeChunks, receivedFile } from '../test/fixtures';

/**
 * Handing received files to the user: the native "save as" / folder picker on
 * Chromium, a plain download (or one zip) everywhere else. The part-file must be
 * released only after the bytes are out, and a folder must come back as a folder.
 */

vi.mock('fflate', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fflate')>();
    return { ...actual, zip: vi.fn() };
});

const { strFromU8, unzipSync, zip: realZip } = await vi.importActual<typeof import('fflate')>('fflate');

interface Download {
    href: string;
    name: string;
    blob: Blob;
}

let downloads: Download[];
let blobs: Map<string, Blob>;
let saved: ReturnType<typeof vi.fn<(id: string) => void>>;

beforeEach(() => {
    saved = vi.fn<(id: string) => void>();
    downloads = [];
    blobs = new Map();
    vi.mocked(fflate.zip).mockImplementation(realZip as never);
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        const url = `blob:test/${blobs.size + 1}`;
        blobs.set(url, blob as Blob);
        return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.isConnected).toBe(true);
        downloads.push({ href: this.href, name: this.download, blob: blobs.get(this.href)! });
    });
});

/** A `showSaveFilePicker` that records the suggested name and collects what was written. */
function stubSavePicker(): { suggested: string[]; written: () => string } {
    const suggested: string[] = [];
    const { stream, chunks } = collectingStream();
    vi.stubGlobal('showSaveFilePicker', async (opts?: { suggestedName?: string }) => {
        suggested.push(opts?.suggestedName ?? '');
        return { createWritable: async () => stream };
    });
    return { suggested, written: () => decodeChunks(chunks) };
}

/**
 * A `showDirectoryPicker` over an in-memory folder tree; `tree` maps "a/b.txt" to its content. It treats
 * names the way a real folder does: a missing file is not found unless it is being created, a folder's
 * name cannot be opened as a file, and case does not tell two names apart.
 */
function stubDirectoryPicker(existing: Record<string, string> = {}): { tree: Map<string, string> } {
    const tree = new Map<string, string>(Object.entries(existing));
    const find = (path: string) => [...tree.keys()].find((key) => key.toLowerCase() === path.toLowerCase());
    const isFolder = (path: string) =>
        [...tree.keys()].some((key) => key.toLowerCase().startsWith(`${path.toLowerCase()}/`));
    const dir = (prefix: string): unknown => ({
        getDirectoryHandle: async (name: string, opts: { create: boolean }) => {
            expect(opts).toEqual({ create: true });
            return dir(`${prefix}${name}/`);
        },
        getFileHandle: async (name: string, opts?: { create: boolean }) => {
            const path = `${prefix}${name}`;
            if (isFolder(path)) throw new DOMException('a folder', 'TypeMismatchError');
            if (!opts?.create && !find(path)) throw new DOMException('missing', 'NotFoundError');
            const chunks: Uint8Array[] = [];
            return {
                createWritable: async () =>
                    new WritableStream<Uint8Array>({
                        write(chunk) {
                            chunks.push(chunk);
                        },
                        close() {
                            tree.set(find(path) ?? path, decodeChunks(chunks));
                        },
                    }),
            };
        },
    });
    vi.stubGlobal('showDirectoryPicker', async () => dir(''));
    return { tree };
}

async function textOf(blob: Blob): Promise<string> {
    return new TextDecoder().decode(await blob.arrayBuffer());
}

describe('downloadBlob', () => {
    it('downloads through a temporary link and releases the object URL later', async () => {
        vi.useFakeTimers();
        const blob = new Blob(['x']);
        downloadBlob(blob, 'x.bin');

        expect(downloads).toEqual([{ href: 'blob:test/1', name: 'x.bin', blob }]);
        expect(document.querySelector('a')).toBeNull();
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(10_000);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test/1');
    });
});

describe('saveReceived', () => {
    it('writes the file where the user chose and then releases the part-file', async () => {
        const picker = stubSavePicker();
        const file = receivedFile({ name: 'report.pdf', content: 'pdf-bytes' });

        await saveReceived(file);

        expect(picker.suggested).toEqual(['report.pdf']);
        expect(picker.written()).toBe('pdf-bytes');
        expect(downloads).toEqual([]);
        expect(file.cleanups).toBe(1);
    });

    it('downloads the file when there is no save dialog', async () => {
        const file = receivedFile({ name: 'report.pdf', content: 'pdf-bytes' });

        await saveReceived(file);

        expect(downloads.map((d) => d.name)).toEqual(['report.pdf']);
        expect(await textOf(downloads[0]!.blob)).toBe('pdf-bytes');
    });

    it('keeps the part-file while the browser may still be reading the download', async () => {
        vi.useFakeTimers();
        const file = receivedFile();

        await saveReceived(file);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(file.cleanups).toBe(0);
    });

    it('keeps the part-file when the user dismisses the dialog', async () => {
        vi.stubGlobal('showSaveFilePicker', async () => {
            throw new DOMException('The user aborted a request.', 'AbortError');
        });
        const file = receivedFile();

        await expect(saveReceived(file)).rejects.toThrow('aborted');
        expect(file.cleanups).toBe(0);
    });
});

describe('saveText', () => {
    it('writes the text where the user chose', async () => {
        const picker = stubSavePicker();
        await saveText('text.txt', 'привет');
        expect(picker.suggested).toEqual(['text.txt']);
        expect(picker.written()).toBe('привет');
    });

    it('downloads the text as a plain-text file when there is no save dialog', async () => {
        await saveText('text.txt', 'hello');
        expect(downloads.map((d) => d.name)).toEqual(['text.txt']);
        expect(downloads[0]!.blob.type).toBe('text/plain');
        expect(await textOf(downloads[0]!.blob)).toBe('hello');
    });
});

describe('saveAll', () => {
    it('does nothing for an empty list', async () => {
        const { tree } = stubDirectoryPicker();
        await saveAll([], saved);
        expect(tree.size).toBe(0);
        expect(downloads).toEqual([]);
    });

    it('recreates the folder structure inside the chosen folder', async () => {
        const { tree } = stubDirectoryPicker();
        const files = [
            receivedFile({ id: 'a', name: 'a.txt', relPath: 'album/raw/a.txt', content: 'A' }),
            receivedFile({ id: 'b', name: 'b.txt', relPath: 'b.txt', content: 'B' }),
            receivedFile({ id: 'c', name: 'c.txt', relPath: '/', content: 'C' }),
        ];

        await saveAll(files, saved);

        expect(Object.fromEntries(tree)).toEqual({ 'album/raw/a.txt': 'A', 'b.txt': 'B', file: 'C' });
        expect(files.map((f) => f.cleanups)).toEqual([1, 1, 1]);
        expect(downloads).toEqual([]);
    });

    it('downloads one uncompressed zip keyed by relative path when there is no folder picker', async () => {
        const files = [
            receivedFile({ id: 'a', name: 'a.txt', relPath: 'album/a.txt', content: 'A' }),
            receivedFile({ id: 'b', name: 'b.txt', relPath: '', content: 'B' }),
        ];

        await saveAll(files, saved);

        expect(downloads.map((d) => d.name)).toEqual(['sidedrop.zip']);
        expect(downloads[0]!.blob.type).toBe('application/zip');
        const entries = unzipSync(new Uint8Array(await downloads[0]!.blob.arrayBuffer()));
        expect(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strFromU8(v)]))).toEqual({
            'album/a.txt': 'A',
            'b.txt': 'B',
        });
        // Stored, not compressed: compressing would start fflate's blob: worker, which public/_headers forbids.
        expect(vi.mocked(fflate.zip).mock.calls[0]?.[1]).toEqual({ level: 0 });
        expect(files.map((f) => f.cleanups)).toEqual([1, 1]);
    });

    it('keeps the part-files and downloads nothing when zipping fails', async () => {
        vi.mocked(fflate.zip).mockImplementation(((_data: unknown, _opts: unknown, cb: fflate.FlateCallback) => {
            cb(new Error('zip failed') as fflate.FlateError, new Uint8Array());
            return () => undefined;
        }) as never);
        const file = receivedFile();

        await expect(saveAll([file], saved)).rejects.toThrow('zip failed');
        expect(downloads).toEqual([]);
        expect(file.cleanups).toBe(0);
    });
});

describe('saveAll: files that share a name', () => {
    const photos = () => [
        receivedFile({ id: 'a', relPath: 'trip/photo.jpg', content: 'A' }),
        receivedFile({ id: 'b', relPath: 'trip/photo.jpg', content: 'B' }),
        receivedFile({ id: 'c', relPath: 'trip/Photo.JPG', content: 'C' }),
        receivedFile({ id: 'd', relPath: 'notes', content: 'D' }),
        receivedFile({ id: 'e', relPath: 'notes', content: 'E' }),
    ];

    it('numbers them in the zip, so none replaces another', async () => {
        await saveAll(photos(), saved);

        const entries = unzipSync(new Uint8Array(await downloads[0]!.blob.arrayBuffer()));
        expect(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strFromU8(v)]))).toEqual({
            'trip/photo.jpg': 'A',
            'trip/photo (2).jpg': 'B',
            'trip/Photo (3).JPG': 'C',
            notes: 'D',
            'notes (2)': 'E',
        });
    });

    it('numbers them in the chosen folder, and never replaces what is already there', async () => {
        const { tree } = stubDirectoryPicker({ 'trip/photo.jpg': 'mine', 'notes/todo.txt': 'mine too' });

        await saveAll(photos(), saved);

        expect(Object.fromEntries(tree)).toEqual({
            'trip/photo.jpg': 'mine',
            'notes/todo.txt': 'mine too',
            'trip/photo (2).jpg': 'A',
            'trip/photo (3).jpg': 'B',
            'trip/Photo (4).JPG': 'C',
            'notes (2)': 'D',
            'notes (3)': 'E',
        });
    });

    it('keeps a numbered name within what a file system accepts', async () => {
        const long = `${'a'.repeat(251)}.jpg`;
        const { tree } = stubDirectoryPicker({ [long]: 'mine' });

        await saveAll([receivedFile({ relPath: long, content: 'new' })], saved);

        const added = [...tree.keys()].find((name) => name !== long)!;
        expect(added).toBe(`${'a'.repeat(247)} (2).jpg`);
        expect(added).toHaveLength(255);
    });

    it('reports each file as soon as it is written, so a retry leaves out what is already saved', async () => {
        const { tree } = stubDirectoryPicker();
        const files = [receivedFile({ id: 'a', relPath: 'a.txt' }), receivedFile({ id: 'b', relPath: 'b.txt' })];
        files[1]!.getBlob = () => Promise.reject(new Error('disk full'));

        await expect(saveAll(files, saved)).rejects.toThrow('disk full');

        expect(tree.size).toBe(1);
        expect(saved.mock.calls).toEqual([['a']]);
        expect(files.map((f) => f.cleanups)).toEqual([1, 0]);
    });

    it('reports the files of a zip only once the zip exists', async () => {
        await saveAll([receivedFile({ id: 'a' }), receivedFile({ id: 'b', relPath: 'b.txt' })], saved);
        expect(saved.mock.calls).toEqual([['a'], ['b']]);

        saved.mockClear();
        const broken = receivedFile({ id: 'c', relPath: 'c.txt' });
        broken.getBlob = () => Promise.reject(new Error('gone'));
        await expect(saveAll([receivedFile({ id: 'a' }), broken], saved)).rejects.toThrow('gone');
        expect(saved).not.toHaveBeenCalled();
    });

    it('passes on a refusal to look into the folder', async () => {
        vi.stubGlobal('showDirectoryPicker', async () => ({
            getFileHandle: () => Promise.reject(new DOMException('no access', 'NotAllowedError')),
        }));

        await expect(saveAll([receivedFile()], saved)).rejects.toThrow('no access');
    });
});

describe('saveAll: names the disk refuses', () => {
    /** A folder that refuses what Windows and the browser refuse, with the TypeError the File System API throws. */
    function strictFolder(): { written: string[] } {
        const written: string[] = [];
        const refused = /[<>:"|?*]|[. ]$|^(con|nul|com1)(\.|$)|\.lnk$/i;
        const check = (name: string): void => {
            if (refused.test(name)) throw new TypeError('Name is not allowed.');
        };
        const dir = (prefix: string): unknown => ({
            getDirectoryHandle: async (name: string) => {
                check(name);
                return dir(`${prefix}${name}/`);
            },
            getFileHandle: async (name: string, opts?: { create: boolean }) => {
                check(name);
                const path = `${prefix}${name}`;
                if (!opts?.create && !written.includes(path)) throw new DOMException('missing', 'NotFoundError');
                if (opts?.create) written.push(path);
                return { createWritable: async () => new WritableStream<Uint8Array>() };
            },
        });
        vi.stubGlobal('showDirectoryPicker', async () => dir(''));
        return { written };
    }

    const awkward = [
        'what?.txt',
        'a:b*c"d<e>f|g.txt',
        'ends with a dot.',
        'ends with a space ',
        'CON',
        'nul.txt',
        'shortcut.lnk',
        '12:00/notes.',
        'console.txt',
    ];
    const files = () => awkward.map((relPath, n) => receivedFile({ id: String(n), relPath }));

    it('writes each under a name the disk takes, in folders and files alike', async () => {
        const { written } = strictFolder();

        await saveAll(files(), saved);

        expect(written).toEqual([
            'what_.txt',
            'a_b_c_d_e_f_g.txt',
            'ends with a dot_',
            'ends with a space_',
            'CON_',
            'nul_.txt',
            'shortcut.lnk_',
            '12_00/notes_',
            'console.txt',
        ]);
        expect(saved).toHaveBeenCalledTimes(awkward.length);
    });

    it('numbers two names that become the same', async () => {
        const { written } = strictFolder();

        await saveAll(
            [receivedFile({ id: 'a', relPath: 'a?.txt' }), receivedFile({ id: 'b', relPath: 'a*.txt' })],
            saved,
        );

        expect(written).toEqual(['a_.txt', 'a_ (2).txt']);
    });

    it('keeps the sent names inside the zip, which has no such limit', async () => {
        await saveAll(files(), saved);

        const entries = unzipSync(new Uint8Array(await downloads[0]!.blob.arrayBuffer()));
        expect(Object.keys(entries)).toEqual(awkward);
    });

    it('does not mistake another failure for a refused name', async () => {
        vi.stubGlobal('showDirectoryPicker', async () => ({
            getDirectoryHandle: () => Promise.reject(new DOMException('no access', 'NotAllowedError')),
        }));

        await expect(saveAll([receivedFile({ relPath: 'a/b.txt' })], saved)).rejects.toThrow('no access');
    });
});
