const referers = [
    {
        host: '.weibocdn.com',
        referer: 'https://weibo.com/',
    },
    {
        host: '.sinaimg.cn',
        referer: 'https://weibo.com/',
    },
    {
        host: '.sspai.com',
        referer: 'https://sspai.com/',
    },
    {
        host: '.pximg.net',
        referer: 'https://pixiv.net/',
    },
]
// 处理 Referer
export function getHeaders(url: string): Record<string, string> {
    let urlObj: URL
    try {
        urlObj = new URL(url)
    } catch {
        return {}
    }
    for (const referer of referers) {
        if (urlObj.host.endsWith(referer.host)) {
            return {
                referer: referer.referer,
            }
        }
    }
    return {}
}
