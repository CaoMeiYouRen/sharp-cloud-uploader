/**
 * 判断 target 是否与 base 同源，且位于 base 的路径前缀下。
 *
 * 用于替代 `url.startsWith(baseUrl)`，避免 `https://cdn.example.com.evil.tld/...`
 * 这类前缀绕过。
 */
export function isUrlWithinBase(target: string, base: string): boolean {
    let targetUrl: URL
    let baseUrl: URL
    try {
        targetUrl = new URL(target)
        baseUrl = new URL(base)
    } catch {
        return false
    }
    if (targetUrl.origin !== baseUrl.origin) {
        return false
    }
    const basePath = baseUrl.pathname.endsWith('/') ? baseUrl.pathname : `${baseUrl.pathname}/`
    return targetUrl.pathname === baseUrl.pathname || targetUrl.pathname.startsWith(basePath)
}
