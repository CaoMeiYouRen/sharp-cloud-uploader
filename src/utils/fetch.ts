import { Buffer } from 'buffer'
import type { LookupFunction } from 'node:net'
import { IS_CLOUDFLARE_WORKERS } from '@/env'

/**
 * 带安全校验的 fetch。
 *
 * Node.js 24.22.1 / 22.23.4 之前的 zlib Brotli 解码器存在越界写入（CVE-2026-111497），
 * 且 `fetch` 会根据响应头自动解压 br，无法通过 `Accept-Encoding` 请求头关闭。
 * 因此这里在读取 body 之前检查 `Content-Encoding`，遇到 br 立即取消流并抛出错误，
 * 避免把不可信响应交给 Node 的解码器。
 *
 * 同时提供 SSRF 防护：只允许 http/https，拒绝内网/回环/链路本地/保留地址，
 * 并在 Node 下通过 undici Agent 的自定义 DNS lookup 把校验过的地址钉在连接上，
 * 防止 DNS rebinding 在校验后切换到内网地址。
 */

const BROTLI_ENCODING_PATTERN = /(?:^|,)\s*(?:br|brotli)\s*(?:,|$)/i
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])
const DEFAULT_MAX_REDIRECTS = 3

export class UnsafeContentEncodingError extends Error {
    readonly contentEncoding: string

    constructor(contentEncoding: string) {
        super(`不支持 Brotli 编码的响应: ${contentEncoding}`)
        this.name = 'UnsafeContentEncodingError'
        this.contentEncoding = contentEncoding
    }
}

export class UnsafeUrlError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'UnsafeUrlError'
    }
}

export class ResponseTooLargeError extends Error {
    constructor(limit: number) {
        super(`响应体超过限制 (${limit} bytes)`)
        this.name = 'ResponseTooLargeError'
    }
}

/**
 * 判断 Content-Encoding 是否包含 Brotli（支持 `gzip, br` 这类多段编码）
 */
export function isBrotliEncoding(contentEncoding: string | null | undefined): boolean {
    if (!contentEncoding) {
        return false
    }
    return BROTLI_ENCODING_PATTERN.test(contentEncoding)
}

function parseIPv4(address: string): number[] | null {
    const parts = address.split('.')
    if (parts.length !== 4) {
        return null
    }
    const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN))
    if (numbers.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
        return null
    }
    return numbers
}

function isBlockedIPv4([first, second]: number[]): boolean {
    if (first === 0 || first === 10 || first === 127 || first >= 224) {
        return true
    }
    if (first === 169 && second === 254) {
        return true
    }
    if (first === 172 && second >= 16 && second <= 31) {
        return true
    }
    if (first === 192 && second === 168) {
        return true
    }
    if (first === 100 && second >= 64 && second <= 127) {
        return true
    }
    if (first === 198 && (second === 18 || second === 19)) {
        return true
    }
    if (first === 192 && (second === 0 || second === 2)) {
        return true
    }
    if (first === 198 && second === 51) {
        return true
    }
    if (first === 203 && second === 0) {
        return true
    }
    return false
}

function parseIPv6(input: string): Uint8Array | null {
    let address = input
    const zoneIndex = address.indexOf('%')
    if (zoneIndex !== -1) {
        address = address.slice(0, zoneIndex)
    }
    if (address.startsWith('[') && address.endsWith(']')) {
        address = address.slice(1, -1)
    }
    if (!address.includes(':')) {
        return null
    }

    if (address.includes('.')) {
        const lastColon = address.lastIndexOf(':')
        if (lastColon === -1) {
            return null
        }
        const ipv4 = parseIPv4(address.slice(lastColon + 1))
        if (!ipv4) {
            return null
        }
        address = `${address.slice(0, lastColon + 1)}${(((ipv4[0] << 8) | ipv4[1]) >>> 0).toString(16)}:${(((ipv4[2] << 8) | ipv4[3]) >>> 0).toString(16)}`
    }

    const doubleColonIndex = address.indexOf('::')
    let groups: string[]
    if (doubleColonIndex === -1) {
        groups = address.split(':')
    } else {
        if (address.indexOf('::', doubleColonIndex + 2) !== -1) {
            return null
        }
        const head = address.slice(0, doubleColonIndex).split(':').filter(Boolean)
        const tail = address.slice(doubleColonIndex + 2).split(':').filter(Boolean)
        const missing = 8 - head.length - tail.length
        if (missing < 1) {
            return null
        }
        groups = [...head, ...Array<string>(missing).fill('0'), ...tail]
    }

    if (groups.length !== 8) {
        return null
    }

    const bytes = new Uint8Array(16)
    for (let index = 0; index < 8; index++) {
        if (!/^[0-9a-fA-F]{1,4}$/.test(groups[index])) {
            return null
        }
        const value = Number.parseInt(groups[index], 16)
        bytes[index * 2] = value >> 8
        bytes[index * 2 + 1] = value & 0xff
    }
    return bytes
}

function readIPv4FromIPv6(bytes: Uint8Array, offset: number): number[] {
    return [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]
}

function isBlockedIPv6(bytes: Uint8Array): boolean {
    const isUnspecified = bytes.every((value) => value === 0)
    if (isUnspecified) {
        return true
    }
    const isLoopback = bytes.slice(0, 15).every((value) => value === 0) && bytes[15] === 1
    if (isLoopback) {
        return true
    }
    if (bytes.slice(0, 12).every((value) => value === 0)) { // IPv4-compatible 地址（已废弃）
        return true
    }
    if ((bytes[0] & 0xfe) === 0xfc) { // fc00::/7 唯一本地地址
        return true
    }
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) { // fe80::/10 链路本地
        return true
    }
    if (bytes[0] === 0xff) { // ff00::/8 组播
        return true
    }
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) { // 2001:db8::/32 文档地址
        return true
    }
    if (bytes[0] === 0x20 && bytes[1] === 0x02) { // 2002::/16 6to4
        return true
    }
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0 && bytes[3] === 0) { // 2001::/32 Teredo
        return true
    }

    const isIPv4Mapped = bytes.slice(0, 10).every((value) => value === 0) && bytes[10] === 0xff && bytes[11] === 0xff
    if (isIPv4Mapped) {
        return isBlockedIPv4(readIPv4FromIPv6(bytes, 12))
    }
    const isNat64 = bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes.slice(4, 12).every((value) => value === 0)
    if (isNat64) {
        return isBlockedIPv4(readIPv4FromIPv6(bytes, 12))
    }
    return false
}

/**
 * 判断 IP 地址是否属于内网、回环、链路本地或保留地址。
 * 非 IP 字符串返回 false，由调用方继续做域名校验。
 */
export function isBlockedAddress(address: string): boolean {
    const ipv4 = parseIPv4(address)
    if (ipv4) {
        return isBlockedIPv4(ipv4)
    }
    const ipv6 = parseIPv6(address)
    if (ipv6) {
        return isBlockedIPv6(ipv6)
    }
    return false
}

/**
 * 判断主机名是否属于明确禁止的目标（localhost、元数据域名、内网 IP 字面量）。
 */
export function isBlockedHostname(hostname: string): boolean {
    const normalized = hostname.trim().toLowerCase().replace(/\.$/, '')
    if (!normalized) {
        return true
    }
    if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
        return true
    }
    if (normalized === 'metadata.google.internal' || normalized === 'metadata.goog') {
        return true
    }
    return isBlockedAddress(normalized)
}

async function assertPublicHostname(hostname: string): Promise<void> {
    if (IS_CLOUDFLARE_WORKERS) {
        // Workers 无法访问私网地址，且不提供 node:dns；此处只做字面量与域名检查
        return
    }
    if (parseIPv4(hostname) || parseIPv6(hostname)) {
        return
    }
    const dns = await import('node:dns/promises')
    let records: Array<{ address: string, family: number }>
    try {
        records = await dns.lookup(hostname, { all: true, verbatim: true })
    } catch {
        throw new UnsafeUrlError(`无法解析主机: ${hostname}`)
    }
    if (!records.length) {
        throw new UnsafeUrlError(`无法解析主机: ${hostname}`)
    }
    for (const record of records) {
        if (isBlockedAddress(record.address)) {
            throw new UnsafeUrlError(`禁止访问内网或保留地址: ${record.address}`)
        }
    }
}

/**
 * 校验目标 URL，拒绝非 http/https、带凭据、内网/保留地址。
 */
export async function assertSafeUrl(rawUrl: string): Promise<URL> {
    let url: URL
    try {
        url = new URL(rawUrl)
    } catch {
        throw new UnsafeUrlError('URL 格式无效')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new UnsafeUrlError('仅支持 http/https URL')
    }
    if (url.username || url.password) {
        throw new UnsafeUrlError('URL 不允许包含凭据')
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    if (isBlockedHostname(hostname)) {
        throw new UnsafeUrlError('禁止访问内网或保留地址')
    }
    await assertPublicHostname(hostname)
    return url
}

let dispatcherPromise: Promise<unknown> | undefined

async function getNodeDispatcher(): Promise<unknown> {
    if (IS_CLOUDFLARE_WORKERS) {
        return undefined
    }
    if (!dispatcherPromise) {
        dispatcherPromise = (async () => {
            // 使用变量说明符，避免 Workers 构建把 undici 打包进产物
            const undiciSpecifier = 'undici'
            const { Agent } = (await import(undiciSpecifier)) as typeof import('undici')
            const dns = await import('node:dns/promises')
            const lookup = ((hostname: string, options: { family?: number, all?: boolean }, callback: (error: Error | null, result?: unknown, family?: number) => void) => {
                const family = options.family === 4 || options.family === 6 ? options.family : 0
                dns.lookup(hostname, { all: true, family: family as 0 | 4 | 6, verbatim: true })
                    .then((addresses) => {
                        if (!addresses.length) {
                            callback(new UnsafeUrlError(`无法解析主机: ${hostname}`))
                            return
                        }
                        for (const address of addresses) {
                            if (isBlockedAddress(address.address)) {
                                callback(new UnsafeUrlError(`禁止访问内网或保留地址: ${address.address}`))
                                return
                            }
                        }
                        if (options.all) {
                            callback(null, addresses)
                            return
                        }
                        callback(null, addresses[0].address, addresses[0].family)
                    })
                    .catch((error: unknown) => {
                        callback(error instanceof Error ? error : new Error(String(error)))
                    })
            }) as unknown as LookupFunction
            return new Agent({ connect: { lookup } })
        })()
    }
    return dispatcherPromise
}

export interface SafeFetchOptions extends RequestInit {
    /** 最大重定向次数，默认 3 */
    maxRedirects?: number
}

/**
 * 带 SSRF 防护与 Brotli 响应拒绝的 fetch。
 *
 * 重定向手动跟随，每一跳都会重新校验目标地址。
 */
export async function safeFetch(input: string, init: SafeFetchOptions = {}): Promise<Response> {
    const { maxRedirects = DEFAULT_MAX_REDIRECTS, ...requestInit } = init
    let currentUrl = input

    for (let redirectCount = 0; ; redirectCount++) {
        const url = await assertSafeUrl(currentUrl)
        const dispatcher = await getNodeDispatcher()
        const response = await fetchWithoutBrotli(url.toString(), {
            ...requestInit,
            redirect: 'manual',
            dispatcher,
        } as RequestInit)

        if (!REDIRECT_STATUS.has(response.status)) {
            return response
        }

        const location = response.headers.get('location')
        if (!location) {
            return response
        }
        await response.body?.cancel().catch(() => undefined)
        if (redirectCount >= maxRedirects) {
            throw new UnsafeUrlError('重定向次数过多')
        }
        currentUrl = new URL(location, url).toString()
    }
}

/**
 * 流式读取响应体，并强制限制最大字节数，避免远端大文件耗尽内存。
 */
export async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
    const declaredLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw new ResponseTooLargeError(maxBytes)
    }
    if (!response.body) {
        return Buffer.alloc(0)
    }

    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    for (; ;) {
        const { done, value } = await reader.read()
        if (done) {
            break
        }
        total += value.byteLength
        if (total > maxBytes) {
            await reader.cancel().catch(() => undefined)
            throw new ResponseTooLargeError(maxBytes)
        }
        chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks)
}

/**
 * 发起请求，并在读取 body 前拒绝 Brotli 编码的响应
 */
export async function fetchWithoutBrotli(url: string, init?: RequestInit): Promise<Response> {
    const response = await fetch(url, init)
    const contentEncoding = response.headers.get('content-encoding')
    if (isBrotliEncoding(contentEncoding)) {
        // 不读取 body 就不会触发解压，直接取消流即可；
        // 取消失败（例如 body 已被消费）不影响拒绝结果
        await response.body?.cancel().catch(() => undefined)
        throw new UnsafeContentEncodingError(contentEncoding as string)
    }
    return response
}
