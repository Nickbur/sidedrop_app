export const en = {
    brand: 'Sidedrop',
    by: 'by burakov',
    tagline: 'Send files, folders and text to your other device through the browser, with no account.',
    lang: { switch: 'Русский' },
    theme: { toggle: 'Switch theme' },

    conn: {
        connecting: 'Connecting...',
        waiting: 'Waiting for the other device...',
        connected: 'Connected',
        reconnecting: 'Reconnecting...',
        closed: 'Disconnected',
        peerLeft: 'The other device left. Pair it again to continue.',
        roomFull: 'This room already has two devices. Open a new room to pair yours.',
        notFound: 'No room matches that link or code. Open a new room, or ask for a fresh code.',
        peerFailed: "This browser couldn't start a direct connection. Open a new room or try another browser.",
        rateLimited: 'Too many attempts from this network. Wait a minute, then open a new room.',
        error: "Couldn't connect. Check your internet connection and open a new room.",
        secure: 'End-to-end encrypted',
    },

    pair: {
        title: 'Open Sidedrop on your other device',
        subtitle:
            'Scan the QR code, open the link or type the code there. Files you drop start sending without a confirmation on the other side.',
        scan: 'Scan to connect',
        link: 'Share link',
        codeLabel: 'Or enter this code',
        enterPrompt: 'Have a code?',
        enterPlaceholder: 'K7Q-2XM',
        join: 'Join room',
        copyLink: 'Copy link',
        copyCode: 'Copy code',
        copied: 'Copied',
        copyFailed: "Couldn't copy. Select the text and copy it by hand.",
        newRoom: 'Open new room',
    },

    drop: {
        title: 'Drop files or folders here',
        hint: 'or click to choose files. They start sending right away.',
        files: 'Choose files',
        folder: 'Choose folder',
        text: 'Send text',
        disabledTitle: 'Connect a second device first',
        disabledHint: 'Files start sending once the other device connects.',
        readFailed: "Couldn't read those files. Check that you can open them, then drop them again.",
    },

    text: {
        title: 'Text to send',
        placeholder: 'Type or paste text',
        send: 'Send',
        cancel: 'Cancel',
        copy: 'Copy',
        copied: 'Copied',
        copyFailed: "Couldn't copy. Save the text as a file instead.",
    },

    table: {
        title: 'Transfers',
        dir: 'Direction',
        name: 'Name',
        size: 'Size',
        progress: 'Progress',
        speed: 'Speed',
        eta: 'Time left',
        status: 'Status',
        actions: 'Actions',
        save: 'Save',
        saveAll: 'Save all',
        cancel: 'Cancel',
        clearDone: 'Clear finished',
        sending: 'Sending',
        receiving: 'Receiving',
    },

    status: {
        queued: 'Queued',
        active: 'Transferring',
        paused: 'Paused',
        ready: 'Ready to save',
        sent: 'Sent',
        done: 'Saved',
        completed: 'Received',
        failed: 'Failed',
        failedHint: 'This browser had no room for the file. Free up space, then send it again.',
        failedSenderLeft: 'The sending device left before the file arrived. Pair again and send it once more.',
        failedIncomplete: "Part of the file didn't arrive. Send it again.",
        failedRead: "Couldn't read this file. Check that you can still open it, then send it again.",
        canceled: 'Canceled',
    },

    save: {
        memoryWarn:
            "This browser holds incoming files in memory, so a file that doesn't fit there fails. Receive big files in Chrome on a computer, which writes them to disk.",
        failed: "Couldn't save. Check your free disk space, then press Save again.",
    },

    landing: {
        title: 'How it works',
        open: 'Open Sidedrop on both devices.',
        pair: 'Pair them with the QR code, the share link or the short code.',
        drop: 'Drop files, folders or text on either side.',
        seen: "The two browsers send data over an encrypted connection. A server introduces them and sees their network addresses, never what you send. When there's no direct path, a relay forwards the encrypted stream and can't read it.",
        privacy: 'Privacy notes',
        source: 'Source code on GitHub',
    },

    footer: {
        tagline: 'A burakov project.',
        site: 'burakov.net',
        source: 'Source',
        docs: 'Docs',
        privacy: 'Privacy',
        terms: 'Terms',
    },
};

export type Messages = typeof en;
