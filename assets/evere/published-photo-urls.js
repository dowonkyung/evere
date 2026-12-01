import { supabase } from './supabase.js';

function signedUrlCache(bucketName, storageKey, lifetime) {
    const bucket = supabase.storage.from(bucketName);
    const renewalMargin = 60_000;
    const cacheLimit = 120;
    const pending = new Map();

    function readCache() {
        try {
            const rows = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
            const cutoff = Date.now() + renewalMargin;
            return new Map(rows.filter(row => Array.isArray(row) && typeof row[0] === 'string' &&
                typeof row[1]?.signedUrl === 'string' && row[1].expiresAt > cutoff));
        } catch {
            return new Map();
        }
    }

    function remember(rows, expiresAt) {
        const cache = readCache();
        for (const { path, signedUrl } of rows) {
            if (!signedUrl || !path) continue;
            cache.delete(path);
            cache.set(path, { signedUrl, expiresAt });
        }
        try {
            sessionStorage.setItem(storageKey, JSON.stringify([...cache].slice(-cacheLimit)));
        } catch {
            // Photos still load when browser storage is disabled.
        }
    }

    async function signBatch(paths) {
        const expiresAt = Date.now() + lifetime * 1000;
        const { data, error } = await bucket.createSignedUrls(paths, lifetime);
        if (error) return { urls: new Map(), error };
        const rows = data || [];
        remember(rows, expiresAt);
        return { urls: new Map(rows.filter(row => row.signedUrl).map(row => [row.path, row.signedUrl])) };
    }

    return async function urlsFor(paths) {
        const unique = [...new Set(paths.filter(Boolean))];
        const cached = readCache();
        const missing = unique.filter(path => !cached.has(path) && !pending.has(path));

        for (let offset = 0; offset < missing.length; offset += 100) {
            const batch = missing.slice(offset, offset + 100);
            const request = signBatch(batch)
                .catch(error => ({ urls: new Map(), error }))
                .finally(() => { for (const path of batch) pending.delete(path); });
            for (const path of batch) pending.set(path, request);
        }

        const entries = await Promise.all(unique.map(async path => {
            const hit = cached.get(path);
            if (hit) return { path, signedUrl: hit.signedUrl };
            const result = await pending.get(path);
            return { path, signedUrl: result?.urls.get(path), error: result?.error };
        }));
        return { data: entries.filter(entry => entry.signedUrl), error: entries.find(entry => entry.error)?.error || null };
    };
}

const publicPhotoEndpoint = 'https://qikhxlwthbtrwbrhryex.supabase.co/functions/v1/evere-public-photo/';
const photoPath = /^[a-f0-9-]{36}\/[a-f0-9-]{36}\.(?:jpg|jpeg|png|webp|gif|avif)$/i;

export function publishedPhotoUrls(paths) {
    return {
        data: [...new Set(paths)].filter(path => typeof path === 'string' && photoPath.test(path))
            .map(path => ({ path, signedUrl: publicPhotoEndpoint + path.split('/').map(encodeURIComponent).join('/') })),
        error: null,
    };
}
export const publicAvatarUrls = signedUrlCache('evere-avatars', 'evere:public-avatar-urls:v1', 600);
