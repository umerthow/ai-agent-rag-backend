// Logger utility for Cloudflare Workers
export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
}

export interface LogEntry {
  level: LogLevel;
  message: string;
  timestamp: string;
  userId?: string;
  requestId?: string;
  data?: any;
  error?: Error;
}

export class Logger {
  private level: LogLevel;
  private env?: any;

  constructor(level: LogLevel = LogLevel.INFO, env?: any) {
    this.level = level;
    this.env = env;
  }

  private log(level: LogLevel, message: string, data?: any, error?: Error): void {
    if (level < this.level) {
      return;
    }

    const entry: LogEntry = {
      level,
      message,
      timestamp: new Date().toISOString(),
      data,
      error,
    };

    // In development, log to console
    if (this.env?.ENVIRONMENT === 'development') {
      const levelName = LogLevel[level];
      const logData = {
        ...entry,
        error: error ? { message: error.message, stack: error.stack } : undefined,
      };
      
      console.log(`[${levelName}] ${message}`, logData);
    } else {
      // In production, you might want to send logs to an external service
      // For now, we'll still use console but with structured logging
      console.log(JSON.stringify(entry));
    }
  }

  debug(message: string, data?: any): void {
    this.log(LogLevel.DEBUG, message, data);
  }

  info(message: string, data?: any): void {
    this.log(LogLevel.INFO, message, data);
  }

  warn(message: string, data?: any): void {
    this.log(LogLevel.WARN, message, data);
  }

  error(message: string, error?: Error, data?: any): void {
    this.log(LogLevel.ERROR, message, data, error);
  }

  // Middleware for request logging
  static middleware(env?: any) {
    const logger = new Logger(LogLevel.INFO, env);
    
    return async (c: any, next: any) => {
      const start = Date.now();
      const requestId = crypto.randomUUID?.() || `req_${Date.now()}`;
      
      // Add request ID to context
      c.set('requestId', requestId);
      
      logger.info('Request started', {
        method: c.req.method,
        url: c.req.url,
        requestId,
        userAgent: c.req.header('user-agent'),
        ip: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for'),
      });

      try {
        await next();
        
        const duration = Date.now() - start;
        logger.info('Request completed', {
          requestId,
          status: c.res.status,
          duration,
        });
      } catch (error) {
        const duration = Date.now() - start;
        logger.error('Request failed', error as Error, {
          requestId,
          duration,
        });
        throw error;
      }
    };
  }
}

// Helper functions for specific logging scenarios
export function logOAuthEvent(
  event: 'initiate' | 'callback' | 'refresh' | 'revoke',
  provider: 'google' | 'hubspot',
  userId?: string,
  data?: any
): void {
  const logger = new Logger();
  logger.info(`OAuth ${event}`, {
    provider,
    userId,
    event,
    ...data,
  });
}

export function logChatEvent(
  event: 'message_sent' | 'ai_response' | 'search_performed',
  userId: string,
  data?: any
): void {
  const logger = new Logger();
  logger.info(`Chat ${event}`, {
    userId,
    event,
    ...data,
  });
}

export function logTaskEvent(
  event: 'created' | 'started' | 'completed' | 'failed',
  taskId: string,
  userId: string,
  data?: any
): void {
  const logger = new Logger();
  logger.info(`Task ${event}`, {
    taskId,
    userId,
    event,
    ...data,
  });
}

export function logIntegrationEvent(
  event: 'sync_started' | 'sync_completed' | 'sync_failed' | 'api_call',
  provider: 'google' | 'hubspot' | 'n8n',
  userId?: string,
  data?: any
): void {
  const logger = new Logger();
  logger.info(`Integration ${event}`, {
    provider,
    userId,
    event,
    ...data,
  });
}

// Security event logging
export function logSecurityEvent(
  event: 'auth_success' | 'auth_failure' | 'token_refresh' | 'rate_limit' | 'suspicious_activity',
  userId?: string,
  data?: any
): void {
  const logger = new Logger();
  logger.warn(`Security ${event}`, {
    userId,
    event,
    ...data,
  });
}
