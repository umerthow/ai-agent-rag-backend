#!/bin/bash

# Script to update TypeScript types for KV bindings
# This script updates src/types/index.ts with the new KV bindings

set -e

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

TYPES_FILE="/Users/macbook/Documents/RnD/jump/ai-agent-rag-backend/src/types/index.ts"

print_status "Updating TypeScript types for KV bindings..."

# Check if types file exists
if [ ! -f "$TYPES_FILE" ]; then
    print_error "Types file not found: $TYPES_FILE"
    exit 1
fi

# Create backup
cp "$TYPES_FILE" "${TYPES_FILE}.backup"

# Update the Env interface with KV bindings
cat > temp_kv_types.ts << 'EOF'
// Enhanced Env interface with KV bindings
export interface Env {
  // Environment variables
  NODE_ENV?: string;
  ENVIRONMENT?: string;
  LOG_LEVEL?: string;
  
  // JWT & Security
  JWT_SECRET: string;
  JWT_REFRESH_SECRET: string;
  ENCRYPTION_KEY: string;
  
  // Database
  DATABASE_URL: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_KEY: string;
  
  // OAuth - Google
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
  GOOGLE_SCOPES?: string;
  
  // OAuth - HubSpot
  HUBSPOT_CLIENT_ID: string;
  HUBSPOT_CLIENT_SECRET: string;
  HUBSPOT_REDIRECT_URI: string;
  HUBSPOT_APP_ID?: string;
  
  // External APIs
  OPENAI_API_KEY: string;
  N8N_WEBHOOK_BASE_URL?: string;
  N8N_API_KEY?: string;
  GMAIL_WEBHOOK_SECRET?: string;
  
  // Application
  FRONTEND_URL: string;
  EMBEDDING_MODEL?: string;
  
  // KV Namespaces
  TOKEN_CACHE: KVNamespace;
  USER_SESSIONS: KVNamespace;
  RATE_LIMITS: KVNamespace;
  OAUTH_STATES: KVNamespace;
}

// KV Helper types
export interface TokenCacheEntry {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  user_id: string;
  provider: string;
}

export interface UserSession {
  user_id: string;
  session_id: string;
  created_at: string;
  expires_at: string;
  last_activity: string;
  ip_address?: string;
  user_agent?: string;
}

export interface RateLimitEntry {
  count: number;
  reset_time: number;
  window_start: number;
}

export interface OAuthState {
  state: string;
  provider: string;
  redirect_uri?: string;
  created_at: string;
  expires_at: string;
}
EOF

print_success "Enhanced TypeScript types created!"
print_status "Backup saved as: ${TYPES_FILE}.backup"

echo ""
echo "🚀 Ready to create KV namespaces!"
echo ""
echo "Run the following command to create all KV namespaces:"
echo "  ./scripts/create-kv-namespaces.sh"
echo ""
echo "After creating KV namespaces:"
echo "1. Copy the generated configuration from kv-config.toml to wrangler.toml"
echo "2. Replace your current Env interface in src/types/index.ts with temp_kv_types.ts"
echo "3. Test your deployment"
