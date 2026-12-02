import { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ErrorHandler, HTTPResponseError, NotFoundHandler } from 'hono/types'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import logger from '@/middlewares/logger'
import { InvalidSvgError } from '@/utils/svg'
import { ResponseTooLargeError, UnsafeContentEncodingError, UnsafeUrlError } from '@/utils/fetch'
import { SvgUploadDisabledError } from '@/utils/sharp'

function mapClientError(error: unknown): { status: ContentfulStatusCode, message: string } | null {
    if (error instanceof UnsafeContentEncodingError) {
        return { status: 400, message: 'Brotli encoded responses are not supported' }
    }
    if (error instanceof UnsafeUrlError) {
        return { status: 400, message: error.message }
    }
    if (error instanceof ResponseTooLargeError) {
        return { status: 413, message: 'Image size exceeds the limit' }
    }
    if (error instanceof InvalidSvgError) {
        return { status: 400, message: 'Invalid SVG content' }
    }
    if (error instanceof SvgUploadDisabledError) {
        return { status: 400, message: 'SVG upload is disabled' }
    }
    if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        return { status: 504, message: 'Upstream request timed out' }
    }
    return null
}

export const errorhandler: ErrorHandler = (error: Error | HTTPResponseError, c: Context) => {
    const method = c.req.method
    const requestPath = c.req.path
    logger.error(`Error in ${method} ${requestPath}: \n${error instanceof Error ? error.stack || error.message : String(error)}`)

    if (error instanceof HTTPException) {
        return error.getResponse()
    }

    const clientError = mapClientError(error)
    if (clientError) {
        return c.json({ status: clientError.status, message: clientError.message }, clientError.status)
    }

    const status = 500
    let message = 'Internal Server Error'
    if (process.env.NODE_ENV === 'development') {
        message = error instanceof Error ? error.stack || error.message : String(error)
    }
    return c.json({ status, message }, status)
}

export const notFoundHandler: NotFoundHandler = (c: Context) => {
    const method = c.req.method
    const requestPath = c.req.path
    const message = `Cannot ${method} ${requestPath}`
    logger.warn(message)
    return c.json({
        status: 404,
        message,
    }, 404)
}
