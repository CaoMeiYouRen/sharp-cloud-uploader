import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Clear AUTH_TOKEN before anything loads dotenv
process.env.AUTH_TOKEN = ''
process.env.ALLOW_UNAUTHENTICATED = 'true'
process.env.RATE_LIMIT_MAX = '0'

// Mock all external dependencies
vi.mock('@/libs/storage-factory', () => ({
    StorageFactory: {
        getStorage: vi.fn().mockReturnValue({
            upload: vi.fn().mockResolvedValue({ url: 'https://cdn.example.com/test/abc.jpg' }),
        }),
    },
}))

vi.mock('@/utils/sharp', () => ({
    compressImage: vi.fn().mockImplementation((buffer: Buffer) => Promise.resolve(buffer)),
    SvgUploadDisabledError: class SvgUploadDisabledError extends Error {},
}))

vi.mock('@/utils/file', async () => {
    const actual = await vi.importActual('@/utils/file')
    return {
        ...actual,
        getFileType: vi.fn().mockResolvedValue('image/jpeg'),
    }
})

vi.mock('@/utils/referers', () => ({
    getHeaders: vi.fn().mockReturnValue({}),
}))

vi.mock('node:dns/promises', () => ({
    lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}))

vi.mock('@/middlewares/logger', () => {
    const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
    return {
        default: mockLogger,
        loggerMiddleware: vi.fn().mockImplementation((_c: unknown, next: () => unknown) => next()),
    }
})

vi.mock('dayjs', () => {
    const mockDayjs = () => ({ format: () => '20260101120000000' })
    mockDayjs.extend = () => mockDayjs as never
    return { default: mockDayjs }
})

import app from '@/app'

const imageResponse = () => new Response(Buffer.from([0xFF, 0xD8, 0xFF]), {
    status: 200,
    headers: { 'Content-Type': 'image/jpeg' },
})

describe('Routes', () => {
    beforeEach(() => {
        process.env.AUTH_TOKEN = ''
        process.env.ALLOW_UNAUTHENTICATED = 'true'
        process.env.SVG_SANITIZE = 'true'
        process.env.S3_BASE_URL = ''
        process.env.R2_BASE_URL = ''
        process.env.CORS_ORIGINS = ''
        process.env.RATE_LIMIT_MAX = '0'
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(imageResponse()))
    })

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    describe('GET /', () => {
        it('returns hello message', async () => {
            const res = await app.request('/')
            expect(res.status).toBe(200)
            const body = await res.json()
            expect(body).toEqual({ message: 'Hello Hono!' })
        })
    })

    describe('GET /runtime', () => {
        it('returns runtime info without node version outside development', async () => {
            const res = await app.request('/runtime')
            expect(res.status).toBe(200)
            const body = await res.json()
            expect(body).toHaveProperty('runtime')
            expect(body).not.toHaveProperty('nodeVersion')
        })
    })

    describe('POST /upload-from-url', () => {
        it('returns 400 if no URL provided', async () => {
            const res = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            })
            expect(res.status).toBe(400)
            const body = await res.json()
            expect(body).toHaveProperty('error', 'URL is required')
        })

        it('returns 400 for invalid JSON', async () => {
            const res = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{',
            })
            expect(res.status).toBe(400)
        })

        it('returns success for valid URL', async () => {
            const res = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: 'https://example.com/photo.jpg' }),
            })

            expect(res.status).toBe(200)
            const body = await res.json()
            expect(body).toHaveProperty('success', true)
            expect(body).toHaveProperty('url')
        })

        it('rejects private and link-local URLs', async () => {
            for (const url of ['http://127.0.0.1/a.jpg', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/a.jpg']) {
                const res = await app.request('/upload-from-url', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ url }),
                })
                expect(res.status, url).toBe(400)
            }
        })

        it('deduplicates only when URL is within the storage base URL', async () => {
            process.env.S3_BASE_URL = 'https://cdn.example.com'
            const fetchMock = vi.fn().mockResolvedValue(imageResponse())
            vi.stubGlobal('fetch', fetchMock)

            const deduped = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: 'https://cdn.example.com/photo.jpg' }),
            })
            expect(deduped.status).toBe(200)
            expect(fetchMock).not.toHaveBeenCalled()

            const spoofed = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: 'https://cdn.example.com.evil.tld/photo.jpg' }),
            })
            expect(spoofed.status).toBe(200)
            expect(fetchMock).toHaveBeenCalled()
        })
    })

    describe('POST /upload-from-body', () => {
        it('returns 400 for non-image content-type', async () => {
            const res = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain' },
                body: 'not an image',
            })
            expect(res.status).toBe(400)
        })

        it('returns 400 for unsupported image content-type', async () => {
            const res = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/x-icon' },
                body: Buffer.from([0x00]),
            })
            expect(res.status).toBe(400)
        })

        it('handles image upload via body', async () => {
            const fakeImage = Buffer.from([0xFF, 0xD8, 0xFF])

            const res = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/jpeg' },
                body: fakeImage,
            })

            expect(res.status).toBe(200)
            const body = await res.json()
            expect(body).toHaveProperty('success', true)
            expect(body).toHaveProperty('url')
            expect(body.url).toBe('https://cdn.example.com/test/abc.jpg')
        })

        it('accepts content-type parameters', async () => {
            const res = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/jpeg; charset=binary' },
                body: Buffer.from([0xFF, 0xD8, 0xFF]),
            })
            expect(res.status).toBe(200)
        })

        it('rejects SVG when SVG upload is disabled', async () => {
            process.env.SVG_SANITIZE = 'false'
            const res = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/svg+xml' },
                body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            })
            expect(res.status).toBe(400)
            const body = await res.json()
            expect(body).toHaveProperty('error', 'SVG upload is disabled')
        })
    })

    describe('Auth', () => {
        it('rejects requests when AUTH_TOKEN is empty and anonymous access is not allowed', async () => {
            process.env.ALLOW_UNAUTHENTICATED = 'false'
            const res = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: 'https://example.com/photo.jpg' }),
            })
            expect(res.status).toBe(503)
        })

        it('allows uploads when anonymous access is explicitly enabled', async () => {
            const res = await app.request('/upload-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: 'https://example.com/photo.jpg' }),
            })
            expect(res.status).toBe(200)
        })

        it('requires a valid bearer token when AUTH_TOKEN is set', async () => {
            process.env.AUTH_TOKEN = 'secret-token'

            const unauthorized = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/jpeg' },
                body: Buffer.from([0xFF, 0xD8, 0xFF]),
            })
            expect(unauthorized.status).toBe(401)

            const wrongToken = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/jpeg', Authorization: 'Bearer wrong' },
                body: Buffer.from([0xFF, 0xD8, 0xFF]),
            })
            expect(wrongToken.status).toBe(401)

            const authorized = await app.request('/upload-from-body', {
                method: 'POST',
                headers: { 'Content-Type': 'image/jpeg', Authorization: 'Bearer secret-token' },
                body: Buffer.from([0xFF, 0xD8, 0xFF]),
            })
            expect(authorized.status).toBe(200)
        })
    })

    describe('Rate limit', () => {
        it('returns 429 after exceeding the configured limit', async () => {
            process.env.RATE_LIMIT_MAX = '1'
            process.env.RATE_LIMIT_WINDOW_MS = '60000'
            const headers = {
                'Content-Type': 'image/jpeg',
                'cf-connecting-ip': '203.0.113.55',
            }

            const first = await app.request('/upload-from-body', {
                method: 'POST',
                headers,
                body: Buffer.from([0xFF, 0xD8, 0xFF]),
            })
            expect(first.status).toBe(200)

            const second = await app.request('/upload-from-body', {
                method: 'POST',
                headers,
                body: Buffer.from([0xFF, 0xD8, 0xFF]),
            })
            expect(second.status).toBe(429)
            expect(second.headers.get('Retry-After')).toBeTruthy()
            process.env.RATE_LIMIT_MAX = '0'
        })
    })

    describe('CORS', () => {
        it('does not send wildcard CORS headers by default', async () => {
            const res = await app.request('/upload-from-body', {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://evil.example',
                    'Access-Control-Request-Method': 'POST',
                },
            })
            expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
        })

        it('only allows configured origins', async () => {
            process.env.CORS_ORIGINS = 'https://blog.example.com'
            const allowed = await app.request('/upload-from-body', {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://blog.example.com',
                    'Access-Control-Request-Method': 'POST',
                },
            })
            expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://blog.example.com')

            const denied = await app.request('/upload-from-body', {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://evil.example',
                    'Access-Control-Request-Method': 'POST',
                },
            })
            expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull()
        })
    })
})

describe('Not Found', () => {
    it('returns JSON 404 for unknown routes', async () => {
        const res = await app.request('/does-not-exist', { method: 'GET' })
        expect(res.status).toBe(404)
        const body = await res.json()
        expect(body).toEqual({ status: 404, message: 'Cannot GET /does-not-exist' })
    })
})

describe('MCP Route', () => {
    beforeEach(() => {
        process.env.AUTH_TOKEN = ''
        process.env.ALLOW_UNAUTHENTICATED = 'true'
        process.env.RATE_LIMIT_MAX = '0'
    })

    it('responds to GET /mcp', async () => {
        const res = await app.request('/mcp', {
            method: 'GET',
        })
        expect(res.status).toBeGreaterThanOrEqual(200)
        expect(res.status).toBeLessThan(600)
    })

    it('responds to POST /mcp', async () => {
        const res = await app.request('/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        })
        expect(res.status).toBeGreaterThanOrEqual(200)
    })

    it('completes MCP initialize handshake with server info', async () => {
        const res = await app.request('/mcp', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                    protocolVersion: '2025-06-18',
                    capabilities: {},
                    clientInfo: { name: 'test-client', version: '1.0.0' },
                },
            }),
        })
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toContain('text/event-stream')
        const text = await res.text()
        expect(text).toContain('"serverInfo"')
        expect(text).toContain('"protocolVersion"')
    })

    it('rejects MCP requests when authentication is not configured', async () => {
        process.env.ALLOW_UNAUTHENTICATED = 'false'
        const res = await app.request('/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        })
        expect(res.status).toBe(503)
    })
})
