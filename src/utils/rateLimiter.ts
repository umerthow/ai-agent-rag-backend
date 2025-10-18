import { Context, Next } from 'hono';

interface RateLimitStore {
  [key: string]: number[];
}

// In-memory store for rate limiting (in production, use Redis or KV)
const requestStore: RateLimitStore = {};

export const rateLimiter = (windowMs: number, max: number) => {
  return async (c: Context, next: Next) => {
    // Get client identifier
    const clientId = 
      c.req.header('x-forwarded-for') || 
      c.req.header('cf-connecting-ip') || 
      c.req.header('x-real-ip') ||
      'unknown';

    const now = Date.now();
    const windowStart = now - windowMs;

    // Initialize or get existing requests for this client
    if (!requestStore[clientId]) {
      requestStore[clientId] = [];
    }

    // Filter out expired requests
    requestStore[clientId] = requestStore[clientId].filter(
      timestamp => timestamp > windowStart
    );

    // Check if limit exceeded
    if (requestStore[clientId].length >= max) {
      return c.json(
        { 
          error: { 
            code: 'RATE_LIMITED', 
            message: 'Too many requests. Please try again later.',
            retryAfter: Math.ceil(windowMs / 1000)
          } 
        }, 
        429,
        {
          'X-RateLimit-Limit': max.toString(),
          'X-RateLimit-Remaining': '0',
          'X-RateLimit-Reset': Math.ceil((now + windowMs) / 1000).toString(),
          'Retry-After': Math.ceil(windowMs / 1000).toString(),
        }
      );
    }

    // Add current request
    requestStore[clientId].push(now);

    // Add rate limit headers
    const remaining = max - requestStore[clientId].length;
    c.header('X-RateLimit-Limit', max.toString());
    c.header('X-RateLimit-Remaining', remaining.toString());
    c.header('X-RateLimit-Reset', Math.ceil((now + windowMs) / 1000).toString());

    return await next();
  };
};

// Advanced rate limiter with Redis/KV support
export class AdvancedRateLimiter {
  private windowMs: number;
  private max: number;
  private keyGenerator: (c: Context) => string;
  private store?: KVNamespace;

  constructor(
    windowMs: number, 
    max: number, 
    keyGenerator?: (c: Context) => string,
    store?: KVNamespace
  ) {
    this.windowMs = windowMs;
    this.max = max;
    this.keyGenerator = keyGenerator || this.defaultKeyGenerator;
    this.store = store;
  }

  private defaultKeyGenerator(c: Context): string {
    const ip = 
      c.req.header('x-forwarded-for') || 
      c.req.header('cf-connecting-ip') || 
      c.req.header('x-real-ip') ||
      'unknown';
    
    // Include user ID if authenticated
    const payload = c.get('jwtPayload');
    const userId = payload?.sub || 'anonymous';
    
    return `rate_limit:${ip}:${userId}`;
  }

  public middleware() {
    return async (c: Context, next: Next) => {
      const key = this.keyGenerator(c);
      const now = Date.now();
      const windowStart = now - this.windowMs;

      let requestCount = 0;

      if (this.store) {
        // Use KV store for distributed rate limiting
        const storedData = await this.store.get(key);
        const requests: number[] = storedData ? JSON.parse(storedData) : [];
        
        // Filter out expired requests
        const validRequests = requests.filter(timestamp => timestamp > windowStart);
        requestCount = validRequests.length;

        if (requestCount >= this.max) {
          return this.rateLimitResponse(c, requestCount);
        }

        // Add current request and store
        validRequests.push(now);
        await this.store.put(key, JSON.stringify(validRequests), {
          expirationTtl: Math.ceil(this.windowMs / 1000),
        });
        
        requestCount = validRequests.length;
      } else {
        // Fallback to in-memory store
        if (!requestStore[key]) {
          requestStore[key] = [];
        }

        requestStore[key] = requestStore[key].filter(
          timestamp => timestamp > windowStart
        );

        requestCount = requestStore[key].length;

        if (requestCount >= this.max) {
          return this.rateLimitResponse(c, requestCount);
        }

        requestStore[key].push(now);
        requestCount = requestStore[key].length;
      }

      // Add rate limit headers
      this.addRateLimitHeaders(c, requestCount);
      return await next();
    };
  }

  private rateLimitResponse(c: Context, currentCount: number) {
    const retryAfter = Math.ceil(this.windowMs / 1000);
    
    return c.json(
      { 
        error: { 
          code: 'RATE_LIMITED', 
          message: 'Too many requests. Please try again later.',
          retryAfter
        } 
      }, 
      429,
      {
        'X-RateLimit-Limit': this.max.toString(),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': Math.ceil((Date.now() + this.windowMs) / 1000).toString(),
        'Retry-After': retryAfter.toString(),
      }
    );
  }

  private addRateLimitHeaders(c: Context, currentCount: number) {
    const remaining = Math.max(0, this.max - currentCount);
    c.header('X-RateLimit-Limit', this.max.toString());
    c.header('X-RateLimit-Remaining', remaining.toString());
    c.header('X-RateLimit-Reset', Math.ceil((Date.now() + this.windowMs) / 1000).toString());
  }
}
