import { Context } from 'hono';

export interface APIError {
  code: string;
  message: string;
  details?: any;
  timestamp?: string;
  requestId?: string;
}

export const errorHandler = (err: Error, c: Context) => {
  console.error('API Error:', err);

  // Default error response
  let statusCode = 500;
  let errorResponse: APIError = {
    code: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred',
    timestamp: new Date().toISOString(),
    requestId: c.req.header('x-request-id') || 'unknown',
  };

  // Handle specific error types
  if (err.name === 'ValidationError') {
    statusCode = 400;
    errorResponse = {
      code: 'INVALID_REQUEST',
      message: 'The request contains invalid data',
      details: err.message,
      timestamp: new Date().toISOString(),
      requestId: c.req.header('x-request-id') || 'unknown',
    };
  } else if (err.name === 'UnauthorizedError' || err.message.includes('jwt')) {
    statusCode = 401;
    errorResponse = {
      code: 'UNAUTHORIZED',
      message: 'Invalid or expired authentication token',
      timestamp: new Date().toISOString(),
      requestId: c.req.header('x-request-id') || 'unknown',
    };
  } else if (err.name === 'ForbiddenError') {
    statusCode = 403;
    errorResponse = {
      code: 'FORBIDDEN',
      message: 'Insufficient permissions to access this resource',
      timestamp: new Date().toISOString(),
      requestId: c.req.header('x-request-id') || 'unknown',
    };
  } else if (err.name === 'NotFoundError') {
    statusCode = 404;
    errorResponse = {
      code: 'NOT_FOUND',
      message: 'The requested resource was not found',
      timestamp: new Date().toISOString(),
      requestId: c.req.header('x-request-id') || 'unknown',
    };
  }

  // In development, include stack trace
  if (c.env?.ENVIRONMENT === 'development') {
    errorResponse.details = {
      ...errorResponse.details,
      stack: err.stack,
    };
  }

  return c.json({ error: errorResponse }, statusCode);
};

export class AppError extends Error {
  public statusCode: number;
  public code: string;
  public isOperational: boolean;

  constructor(message: string, statusCode: number, code: string, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    this.name = this.constructor.name;

    Error.captureStackTrace(this, this.constructor);
  }
}

export const createError = (message: string, statusCode: number, code: string) => {
  return new AppError(message, statusCode, code);
};
