const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
export const CLIENT_ID = import.meta.env.VITE_CLIENT_ID ?? 'sidedrop';

export function signalingWsUrl(): string {
    // Swapping only the leading "http" keeps TLS: https becomes wss.
    return `${API_URL.replace(/^http/, 'ws')}/v1/signaling/ws`;
}

export function roomLink(roomId: string): string {
    return `${window.location.origin}/r/${roomId}`;
}
