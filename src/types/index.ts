// Environment variable types for Cloudflare Workers
export interface Env {
  // Database
  DATABASE_URL: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;

  // OAuth
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI?: string;
  GOOGLE_SCOPES?: string;
  HUBSPOT_CLIENT_ID: string;
  HUBSPOT_CLIENT_SECRET: string;
  HUBSPOT_REDIRECT_URI?: string;

  // AI & Security
  OPENAI_API_KEY: string;
  JWT_SECRET: string;
  JWT_REFRESH_SECRET?: string;
  ENCRYPTION_KEY: string;

  // n8n Integration
  N8N_WEBHOOK_URL: string;
  N8N_API_KEY: string;

  // External Services
  GMAIL_WEBHOOK_SECRET?: string;

  // Cloudflare Workers KV
  TOKEN_CACHE?: KVNamespace;

  // Allow for additional string properties for Cloudflare Workers
  [key: string]: unknown;
}

// Cloudflare Workers KV namespace
export interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

// Extended Context type for Hono with proper environment typing
export interface AppContext {
  env: Env;
  req: Request;
}

// User types
export interface User {
  id: string;
  email: string;
  name?: string;
  picture?: string;
  google_connected: boolean;
  hubspot_connected: boolean;
  preferences: Record<string, any>;
  last_login?: Date;
  created_at: Date;
  updated_at: Date;
}

// OAuth types
export interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  expires_at?: Date;
  token_type?: string;
  scope?: string;
}

export interface OAuthCredentials {
  id: string;
  user_id: string;
  provider: 'google' | 'hubspot';
  access_token: string;
  refresh_token: string;
  token_expiry?: Date;
  scopes: string[];
  provider_data?: Record<string, any>;
  created_at: Date;
  updated_at: Date;
}

// Chat types
export interface ChatMessage {
  id: string;
  user_id: string;
  message: string;
  bot_response?: string;
  role: 'user' | 'assistant';
  metadata?: {
    sources?: Array<{ content: string; source_type: string; similarity: number }>;
    confidence?: number;
    task_id?: string;
  };
  session_id?: string;
  created_at: Date;
}

export interface ChatSession {
  id: string;
  user_id: string;
  title?: string;
  last_message_at: Date;
  created_at: Date;
}

// Task types
export interface Task {
  id: string;
  user_id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  result?: Record<string, any>;
  created_at: Date;
  updated_at: Date;
  completed_at?: Date;
}

// Document types
export interface Document {
  id: number;
  content: string;
  metadata?: Record<string, any>;
  embedding?: number[];
  user_id?: string;
  source_type?: string;
  source_id?: string;
  created_at: Date;
}

// Integration types
export interface IntegrationStatus {
  google: boolean;
  hubspot: boolean;
}

// API Response types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// Error types
export interface ApiError extends Error {
  status?: number;
  code?: string;
}
