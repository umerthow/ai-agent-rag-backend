// Input validation utilities
export interface ValidationRule {
  required?: boolean;
  type?: 'string' | 'number' | 'boolean' | 'email' | 'array' | 'object';
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: RegExp;
  enum?: any[];
}

export interface ValidationSchema {
  [key: string]: ValidationRule;
}

export class ValidationError extends Error {
  public field: string;
  public rule: string;

  constructor(field: string, rule: string, message: string) {
    super(message);
    this.field = field;
    this.rule = rule;
    this.name = 'ValidationError';
  }
}

export function validateInput(data: any, schema: ValidationSchema): void {
  for (const [field, rules] of Object.entries(schema)) {
    const value = data[field];

    // Check required fields
    if (rules.required && (value === undefined || value === null)) {
      throw new ValidationError(field, 'required', `${field} is required`);
    }

    // Skip validation if field is not provided and not required
    if (value === undefined || value === null) {
      continue;
    }

    // Type validation
    if (rules.type) {
      switch (rules.type) {
        case 'string':
          if (typeof value !== 'string') {
            throw new ValidationError(field, 'type', `${field} must be a string`);
          }
          break;
        case 'number':
          if (typeof value !== 'number' || isNaN(value)) {
            throw new ValidationError(field, 'type', `${field} must be a number`);
          }
          break;
        case 'boolean':
          if (typeof value !== 'boolean') {
            throw new ValidationError(field, 'type', `${field} must be a boolean`);
          }
          break;
        case 'email':
          if (typeof value !== 'string' || !isValidEmail(value)) {
            throw new ValidationError(field, 'email', `${field} must be a valid email`);
          }
          break;
        case 'array':
          if (!Array.isArray(value)) {
            throw new ValidationError(field, 'type', `${field} must be an array`);
          }
          break;
        case 'object':
          if (typeof value !== 'object' || Array.isArray(value)) {
            throw new ValidationError(field, 'type', `${field} must be an object`);
          }
          break;
      }
    }

    // String validations
    if (typeof value === 'string') {
      if (rules.minLength && value.length < rules.minLength) {
        throw new ValidationError(
          field,
          'minLength',
          `${field} must be at least ${rules.minLength} characters long`
        );
      }
      if (rules.maxLength && value.length > rules.maxLength) {
        throw new ValidationError(
          field,
          'maxLength',
          `${field} must be no more than ${rules.maxLength} characters long`
        );
      }
      if (rules.pattern && !rules.pattern.test(value)) {
        throw new ValidationError(field, 'pattern', `${field} format is invalid`);
      }
    }

    // Number validations
    if (typeof value === 'number') {
      if (rules.min !== undefined && value < rules.min) {
        throw new ValidationError(field, 'min', `${field} must be at least ${rules.min}`);
      }
      if (rules.max !== undefined && value > rules.max) {
        throw new ValidationError(field, 'max', `${field} must be no more than ${rules.max}`);
      }
    }

    // Enum validation
    if (rules.enum && !rules.enum.includes(value)) {
      throw new ValidationError(
        field,
        'enum',
        `${field} must be one of: ${rules.enum.join(', ')}`
      );
    }
  }
}

function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

// Common validation schemas
export const schemas = {
  chatMessage: {
    content: { required: true, type: 'string', minLength: 1, maxLength: 4000 },
    type: { type: 'string', enum: ['text', 'image', 'file'] },
  },
  
  userPreferences: {
    timezone: { type: 'string', maxLength: 50 },
    notifications: { type: 'object' },
    ongoingInstructions: { type: 'array' },
  },

  task: {
    title: { required: true, type: 'string', minLength: 1, maxLength: 255 },
    description: { type: 'string', maxLength: 1000 },
    steps: { required: true, type: 'array' },
  },

  oauthCallback: {
    code: { required: true, type: 'string', minLength: 1 },
    state: { required: true, type: 'string', minLength: 1 },
  },

  searchQuery: {
    query: { required: true, type: 'string', minLength: 1, maxLength: 500 },
    limit: { type: 'number', min: 1, max: 100 },
    filters: { type: 'object' },
  },
} as const;

// Sanitization utilities
export function sanitizeInput(input: any): any {
  if (typeof input === 'string') {
    return input.trim().replace(/[<>]/g, '');
  }
  if (Array.isArray(input)) {
    return input.map(sanitizeInput);
  }
  if (typeof input === 'object' && input !== null) {
    const sanitized: any = {};
    for (const [key, value] of Object.entries(input)) {
      sanitized[key] = sanitizeInput(value);
    }
    return sanitized;
  }
  return input;
}
