import { zip } from 'fflate';
import type { ReceivedFile } from './opfs';
import { MAX_NAME_CHARS } from './safePath';

// The File System Access pickers exist only in Chromium and are missing from TypeScript's DOM types.
declare global {
    interface Window {
        showSaveFilePicker?: (opts?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
    }
}

export function downloadBlob(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The native "save as" dialog where the browser has one, a download elsewhere. True when every byte is
 * known to be written, which only the dialog can tell.
 */
async function saveBlob(blob: Blob, name: string): Promise<boolean> {
    const pickFile = window.showSaveFilePicker;
    if (!pickFile) {
        downloadBlob(blob, name);
        return false;
    }
    const handle = await pickFile({ suggestedName: name });
    const writable = await handle.createWritable();
    await blob.stream().pipeTo(writable);
    return true;
}

export async function saveReceived(file: ReceivedFile): Promise<void> {
    // A download reports no end, and the browser may read the part-file long after it started, so removing
    // it here would cut a large download short. It goes with the session, or at the next visit's cleanup.
    if (await saveBlob(await file.getBlob(), file.name)) await file.cleanup();
}

export async function saveText(name: string, content: string): Promise<void> {
    await saveBlob(new Blob([content], { type: 'text/plain' }), name);
}

/**
 * Many files: one destination folder (Chromium) or one zip download. `onSaved` hears of each file as soon
 * as it is out: one by one into a folder, all at once with the zip.
 */
export async function saveAll(files: ReceivedFile[], onSaved: (id: string) => void): Promise<void> {
    if (files.length === 0) return;
    const release = async (file: ReceivedFile): Promise<void> => {
        await file.cleanup();
        onSaved(file.id);
    };
    const pickDir = window.showDirectoryPicker;
    if (!pickDir) {
        await zipDownload(files);
        for (const file of files) await release(file);
        return;
    }
    const dir = await pickDir();
    for (const file of files) {
        await writeIntoDir(dir, file.relPath || file.name, await file.getBlob());
        await release(file);
    }
}

/** `name` for the first try, then "name (2).ext", "name (3).ext" and so on. */
function numberedName(name: string, n: number): string {
    if (n === 1) return name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const tail = ` (${n})${dot > 0 ? name.slice(dot) : ''}`;
    return `${stem.slice(0, Math.max(1, MAX_NAME_CHARS - tail.length))}${tail}`;
}

/**
 * A name Windows accepts: no `: ? * " < > |`, no dot or space at the end, none of the device names it
 * reserves, with or without an extension.
 */
function portableName(name: string): string {
    return name
        .replace(/[<>:"|?*]/g, '_')
        .replace(/[. ]+$/, (tail) => '_'.repeat(tail.length))
        .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?=\.|$)/i, '$1_');
}

/**
 * Opens `name` as it is where the disk takes it, and in a safer spelling where it does not (a TypeError).
 * The last one also gets past the extensions a browser refuses to write, such as `.lnk`.
 */
async function withAllowedName<T>(name: string, open: (allowed: string) => Promise<T>): Promise<T> {
    const portable = portableName(name);
    for (const candidate of new Set([name, portable])) {
        try {
            return await open(candidate);
        } catch (err) {
            if (!(err instanceof TypeError)) throw err;
        }
    }
    return open(`${portable}_`);
}

/** Never overwrites: a file already there, from this batch or the user's own, keeps its content. */
async function createNewFile(dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle> {
    for (let n = 1; ; n += 1) {
        const candidate = numberedName(name, n);
        try {
            await dir.getFileHandle(candidate);
        } catch (err) {
            const reason = (err as DOMException).name;
            // A folder holds this name.
            if (reason === 'TypeMismatchError') continue;
            if (reason !== 'NotFoundError') throw err;
            return dir.getFileHandle(candidate, { create: true });
        }
    }
}

async function writeIntoDir(dir: FileSystemDirectoryHandle, relPath: string, blob: Blob): Promise<void> {
    const parts = relPath.split('/').filter(Boolean);
    const name = parts.pop() ?? 'file';
    let target = dir;
    for (const part of parts) {
        const parent = target;
        target = await withAllowedName(part, (allowed) => parent.getDirectoryHandle(allowed, { create: true }));
    }
    const handle = await withAllowedName(name, (allowed) => createNewFile(target, allowed));
    const writable = await handle.createWritable();
    await blob.stream().pipeTo(writable);
}

/** `path`, or its first numbered variant not in `taken`. Case is ignored, as most disks ignore it. */
function uniquePath(path: string, taken: Set<string>): string {
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    const name = path.slice(folder.length);
    let candidate = path;
    for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = folder + numberedName(name, n);
    taken.add(candidate.toLowerCase());
    return candidate;
}

async function zipDownload(files: ReceivedFile[]): Promise<void> {
    const entries: Record<string, Uint8Array> = {};
    const taken = new Set<string>();
    for (const file of files) {
        const buf = new Uint8Array(await (await file.getBlob()).arrayBuffer());
        entries[uniquePath(file.relPath || file.name, taken)] = buf;
    }
    const data = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
        // fflate's types allow a shared buffer; the archive it returns is a plain ArrayBuffer, which Blob requires.
        zip(entries, { level: 0 }, (err, out) => (err ? reject(err) : resolve(out as Uint8Array<ArrayBuffer>)));
    });
    downloadBlob(new Blob([data], { type: 'application/zip' }), 'sidedrop.zip');
}
