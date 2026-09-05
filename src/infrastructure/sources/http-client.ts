import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import { IngestionError } from '../../business/ingestion/domain/models.js';

export interface HttpResponse {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly url: string;
}

export interface HttpClient {
  get(url: string, allowed: (url: string) => boolean, signal?: AbortSignal): Promise<HttpResponse>;
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split('.').map(Number);

    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0)) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }

  // Only global-unicast IPv6; reject mapped IPv4, local, multicast and documentation ranges.
  return (
    isIP(address) === 6 &&
    /^[23]/i.test(address) &&
    !/^2001:(?:db8|0):/i.test(address) &&
    !/^2002:/i.test(address)
  );
}

export class SafeHttpClient implements HttpClient {
  constructor(
    private readonly timeoutMs = 15000,
    private readonly maxBytes = 5 * 1024 * 1024,
  ) {
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1
    ) {
      throw new IngestionError('invalid_http_config');
    }
  }

  async get(
    input: string,
    allowed: (url: string) => boolean,
    signal?: AbortSignal,
  ): Promise<HttpResponse> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    try {
      return await this.request(input, allowed, combined, 0);
    } catch (error) {
      if (signal?.aborted) {
        throw new IngestionError('cancelled');
      }

      if (timeout.aborted) {
        throw new IngestionError('timeout', true);
      }

      if (error instanceof IngestionError) {
        throw error;
      }

      throw new IngestionError('network_error', true);
    }
  }

  private async request(
    input: string,
    allowed: (url: string) => boolean,
    signal: AbortSignal,
    redirects: number,
  ): Promise<HttpResponse> {
    let url: URL;

    try {
      url = new URL(input);
    } catch {
      throw new IngestionError('url_not_allowed');
    }

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443') ||
      !allowed(url.href)
    ) {
      throw new IngestionError('url_not_allowed');
    }

    signal.throwIfAborted();

    const addresses = await new Promise<Awaited<ReturnType<typeof lookup>>[]>((resolve, reject) => {
      const abort = () => reject(new IngestionError('cancelled'));

      signal.addEventListener('abort', abort, {
        once: true,
      });
      lookup(url.hostname, {
        all: true,
      })
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', abort));
    });

    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      throw new IngestionError('address_not_allowed');
    }

    signal.throwIfAborted();

    const chosen = addresses.find((a) => a.family === 4) ?? addresses[0]!;

    return new Promise((resolve, reject) => {
      // Pin the checked address, preserving the hostname for TLS; no DNS rebinding gap.
      const req = get(
        url,
        {
          signal,
          family: chosen.family,
          lookup: (_host, _options, callback) => callback(null, chosen.address, chosen.family),
          headers: {
            'User-Agent': 'StudyAgent-Demo/1.0',
            Accept: '*/*',
            'Accept-Encoding': 'identity',
          },
        },
        (response) => {
          const status = response.statusCode ?? 0;

          if ([301, 302, 303, 307, 308].includes(status)) {
            response.destroy();

            if (redirects >= 3 || !response.headers.location) {
              reject(new IngestionError('redirect_limit'));

              return;
            }

            this.request(
              new URL(response.headers.location, url).href,
              allowed,
              signal,
              redirects + 1,
            ).then(resolve, reject);

            return;
          }

          if (status < 200 || status >= 300) {
            const retryAfter = response.headers['retry-after'];
            let delay: number | null = null;

            if (retryAfter) {
              if (/^\d+$/.test(retryAfter)) {
                delay = Number(retryAfter) * 1000;
              } else {
                delay = Math.max(0, Date.parse(retryAfter) - Date.now());
              }
            }

            response.destroy();
            reject(
              new IngestionError(
                `http_${status}`,
                status === 429 || status >= 500,
                delay !== null && Number.isFinite(delay) ? delay : null,
              ),
            );

            return;
          }

          if (
            response.headers['content-encoding'] &&
            response.headers['content-encoding'] !== 'identity'
          ) {
            response.destroy();
            reject(new IngestionError('unsupported_encoding'));

            return;
          }

          let size = 0;
          const chunks: Buffer[] = [];

          response.on('data', (chunk: Buffer) => {
            size += chunk.length;

            if (size > this.maxBytes) {
              response.destroy();
              reject(new IngestionError('response_too_large'));
            } else {
              chunks.push(chunk);
            }
          });
          response.on('error', reject);
          response.on('end', () =>
            resolve({
              bytes: Buffer.concat(chunks),
              url: url.href,
              contentType: response.headers['content-type'] ?? 'application/octet-stream',
            }),
          );
        },
      );

      req.on('error', reject);
    });
  }
}
