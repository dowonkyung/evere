const photoPath = /^[a-f0-9-]{36}\/[a-f0-9-]{36}\.(?:jpg|jpeg|png|webp|gif|avif)$/i;
const projectUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");

function failure(status: number) {
    return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

Deno.serve(async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") return failure(405);
    const url = new URL(request.url);
    let path;
    try {
        path = decodeURIComponent(url.pathname.split("/evere-public-photo/")[1] || "");
    } catch {
        return failure(404);
    }
    if (!photoPath.test(path) || url.search) return failure(404);
    if (!projectUrl || !anonKey) return failure(503);

    // The anonymous Storage policy only exposes objects attached to a published article.
    const upstreamHeaders = new Headers({ apikey: anonKey, Authorization: "Bearer " + anonKey });
    for (const name of ["if-none-match", "if-modified-since"]) {
        const value = request.headers.get(name);
        if (value) upstreamHeaders.set(name, value);
    }
    const target = projectUrl + "/storage/v1/object/authenticated/evere-article-photos/" +
        path.split("/").map(encodeURIComponent).join("/");
    let upstream;
    try {
        upstream = await fetch(target, { method: request.method, headers: upstreamHeaders });
    } catch {
        return failure(502);
    }
    if (upstream.status !== 304 && !upstream.ok) {
        await upstream.body?.cancel();
        return failure(upstream.status >= 500 || upstream.status === 402 ? 503 : 404);
    }

    const headers = new Headers({
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "X-Content-Type-Options": "nosniff",
    });
    for (const name of ["content-type", "etag", "last-modified"]) {
        const value = upstream.headers.get(name);
        if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
});
