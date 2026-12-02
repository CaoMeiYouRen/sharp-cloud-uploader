import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    assertSafeUrl,
    fetchWithoutBrotli,
    isBlockedAddress,
    isBrotliEncoding,
    readBodyWithLimit,
    ResponseTooLargeError,
    safeFetch,
    UnsafeContentEncodingError,
    UnsafeUrlError,
} from '@/utils/fetch'

vi.mock('node:dns/promises', () => ({
    lookup: vi.fn(async (hostname: string) => {
        if (hostname === 'example.com') {
            return [{ address: '93.184.216.34', family: 4 }]
        }
        if (hostname === 'internal.example') {
            return [{ address: '127.0.0.1', family: 4 }]
        }
        throw new Error('ENOTFOUND')
    }),
}))

describe('isBrotliEncoding', () => {
    it('matches single brotli encodings', () => {
        expect(isBrotliEncoding('br')).toBe(true)
        expect(isBrotliEncoding('BR')).toBe(true)
        expect(isBrotliEncoding(' brotli ')).toBe(true)
    })

    it('matches brotli in multi-value encodings', () => {
        expect(isBrotliEncoding('gzip, br')).toBe(true)
        expect(isBrotliEncoding('br, gzip')).toBe(true)
    })

    it('ignores non-brotli encodings', () => {
        expect(isBrotliEncoding(null)).toBe(false)
        expect(isBrotliEncoding(undefined)).toBe(false)
        expect(isBrotliEncoding('')).toBe(false)
        expect(isBrotliEncoding('gzip')).toBe(false)
        expect(isBrotliEncoding('deflate, gzip')).toBe(false)
        // 不应误伤以 br 开头的其他编码名
        expect(isBrotliEncoding('brand-new-encoding')).toBe(false)
    })
})

describe('fetchWithoutBrotli', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('returns responses without content-encoding', async () => {
        const response = new Response('ok')
        const fetchMock = vi.fn().mockResolvedValue(response)
        vi.stubGlobal('fetch', fetchMock)

        await expect(fetchWithoutBrotli('https://example.com/image.png')).resolves.toBe(response)
        expect(fetchMock).toHaveBeenCalledWith('https://example.com/image.png', undefined)
    })

    it('returns gzip encoded responses untouched', async () => {
        const response = new Response('ok', { headers: { 'content-encoding': 'gzip' } })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

        await expect(fetchWithoutBrotli('https://example.com/image.png')).resolves.toBe(response)
    })

    it('rejects brotli encoded responses and cancels the body without reading it', async () => {
        const cancel = vi.fn().mockResolvedValue(undefined)
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(new Uint8Array([0x1b, 0x2e, 0x00]))
            },
            cancel,
        })
        const response = new Response(body, { headers: { 'content-encoding': 'br' } })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

        await expect(fetchWithoutBrotli('https://example.com/image.png')).rejects.toBeInstanceOf(UnsafeContentEncodingError)
        expect(cancel).toHaveBeenCalled()
    })

    it('rejects brotli encoded responses without a body', async () => {
        const response = new Response(null, { status: 204, headers: { 'content-encoding': 'br' } })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

        await expect(fetchWithoutBrotli('https://example.com/image.png')).rejects.toBeInstanceOf(UnsafeContentEncodingError)
    })

    it('rejects brotli in multi-value content-encoding', async () => {
        const response = new Response('ok', { headers: { 'content-encoding': 'gzip, br' } })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

        await expect(fetchWithoutBrotli('https://example.com/image.png')).rejects.toThrow('Brotli')
    })
})

describe('isBlockedAddress', () => {
    it('blocks loopback, private, link-local and reserved IPv4 ranges', () => {
        for (const address of [
            '127.0.0.1',
            '10.1.2.3',
            '172.16.0.1',
            '172.31.255.255',
            '192.168.1.1',
            '169.254.169.254',
            '100.64.0.1',
            '0.0.0.0',
            '224.0.0.1',
        ]) {
            expect(isBlockedAddress(address), address).toBe(true)
        }
    })

    it('allows public IPv4 addresses', () => {
        expect(isBlockedAddress('93.184.216.34')).toBe(false)
        expect(isBlockedAddress('8.8.8.8')).toBe(false)
    })

    it('blocks IPv6 loopback, ULA, link-local and mapped private addresses', () => {
        for (const address of ['::1', '::', 'fc00::1', 'fd00:ec2::254', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1']) {
            expect(isBlockedAddress(address), address).toBe(true)
        }
    })
})

describe('assertSafeUrl', () => {
    it('rejects non-http protocols', async () => {
        await expect(assertSafeUrl('file:///etc/passwd')).rejects.toBeInstanceOf(UnsafeUrlError)
        await expect(assertSafeUrl('ftp://example.com/a.png')).rejects.toBeInstanceOf(UnsafeUrlError)
    })

    it('rejects credentials in URL', async () => {
        await expect(assertSafeUrl('http://user:pass@example.com/a.png')).rejects.toBeInstanceOf(UnsafeUrlError)
    })

    it('rejects private and link-local targets', async () => {
        for (const url of [
            'http://127.0.0.1/a.png',
            'http://169.254.169.254/latest/meta-data/',
            'http://10.0.0.1/a.png',
            'http://192.168.1.1/a.png',
            'http://[::1]/a.png',
            'http://localhost/a.png',
        ]) {
            await expect(assertSafeUrl(url), url).rejects.toBeInstanceOf(UnsafeUrlError)
        }
    })

    it('accepts public hosts', async () => {
        await expect(assertSafeUrl('https://example.com/a.png')).resolves.toBeInstanceOf(URL)
        await expect(assertSafeUrl('http://93.184.216.34/a.png')).resolves.toBeInstanceOf(URL)
    })

    it('rejects hostnames resolving to private addresses', async () => {
        await expect(assertSafeUrl('https://internal.example/a.png')).rejects.toBeInstanceOf(UnsafeUrlError)
    })
})

describe('safeFetch', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('uses manual redirects for allowed targets', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response('ok'))
        vi.stubGlobal('fetch', fetchMock)

        const response = await safeFetch('http://93.184.216.34/image.png')
        expect(response.status).toBe(200)
        expect(fetchMock).toHaveBeenCalledWith(
            'http://93.184.216.34/image.png',
            expect.objectContaining({ redirect: 'manual' }),
        )
    })

    it('rejects redirects to private addresses', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1/secret' },
        }))
        vi.stubGlobal('fetch', fetchMock)

        await expect(safeFetch('http://93.184.216.34/start')).rejects.toBeInstanceOf(UnsafeUrlError)
    })

    it('rejects too many redirects', async () => {
        const response = new Response(null, {
            status: 302,
            headers: { location: 'http://93.184.216.34/next' },
        })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

        await expect(safeFetch('http://93.184.216.34/start', { maxRedirects: 1 })).rejects.toBeInstanceOf(UnsafeUrlError)
    })
})

describe('readBodyWithLimit', () => {
    it('rejects bodies above the declared limit', async () => {
        const response = new Response(new Uint8Array(10))
        await expect(readBodyWithLimit(response, 5)).rejects.toBeInstanceOf(ResponseTooLargeError)
    })

    it('rejects streamed bodies above the limit when content-length is absent', async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(new Uint8Array(4))
                controller.enqueue(new Uint8Array(4))
                controller.close()
            },
        })
        const response = new Response(stream)
        await expect(readBodyWithLimit(response, 5)).rejects.toBeInstanceOf(ResponseTooLargeError)
    })

    it('returns the body when within the limit', async () => {
        const response = new Response(new Uint8Array([1, 2, 3]))
        const body = await readBodyWithLimit(response, 5)
        expect(body).toEqual(Buffer.from([1, 2, 3]))
    })
})
