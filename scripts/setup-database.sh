#!/bin/bash

# Database setup script for Supabase

set -e

echo "🗄️  Setting up Supabase database..."

# Check if supabase CLI is installed
if ! command -v supabase &> /dev/null; then
    echo "❌ Supabase CLI not found. Please install it first:"
    echo "npm install -g supabase"
    exit 1
fi

# Database URL from environment or prompt user
if [[ -z "$DATABASE_URL" ]]; then
    echo "📝 Enter your Supabase database URL:"
    read -r DATABASE_URL
fi

echo "🔧 Creating enhanced database schema..."

# Enhanced Users table
psql "$DATABASE_URL" << 'EOF'
-- Enhanced Users table
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  name VARCHAR(255),
  picture TEXT,
  google_connected BOOLEAN DEFAULT FALSE,
  hubspot_connected BOOLEAN DEFAULT FALSE,
  preferences JSONB DEFAULT '{}',
  last_login TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- OAuth Credentials table (encrypted)
CREATE TABLE IF NOT EXISTS oauth_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  provider VARCHAR(50) NOT NULL, -- 'google' or 'hubspot'
  access_token TEXT NOT NULL, -- encrypted
  refresh_token TEXT NOT NULL, -- encrypted
  token_expiry TIMESTAMP,
  scopes TEXT[], -- array of granted scopes
  provider_data JSONB, -- additional provider-specific data
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(user_id, provider)
);

-- Enhanced chats table (compatible with existing)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'chats') THEN
    CREATE TABLE chats (
      id UUID NOT NULL DEFAULT gen_random_uuid(),
      user_id UUID NULL DEFAULT auth.uid(),
      message TEXT NULL,
      bot_response TEXT NULL,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      role TEXT NULL,
      metadata JSONB, -- for sources, confidence, task references
      session_id UUID, -- for conversation grouping
      CONSTRAINT chats_pkey PRIMARY KEY (id)
    );
  ELSE
    -- Add new columns if they don't exist
    ALTER TABLE chats ADD COLUMN IF NOT EXISTS metadata JSONB;
    ALTER TABLE chats ADD COLUMN IF NOT EXISTS session_id UUID;
  END IF;
END $$;

-- Chat sessions for conversation grouping
CREATE TABLE IF NOT EXISTS chat_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(255),
  last_message_at TIMESTAMP DEFAULT NOW(),
  created_at TIMESTAMP DEFAULT NOW()
);

-- Tasks table
CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  status VARCHAR(50) DEFAULT 'pending', -- pending, in_progress, completed, failed
  result JSONB,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  completed_at TIMESTAMP
);

-- Enhanced documents table (compatible with existing)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'documents') THEN
    CREATE TABLE documents (
      id BIGSERIAL NOT NULL,
      content TEXT NULL,
      metadata JSONB NULL,
      embedding public.vector NULL,
      user_id UUID REFERENCES users(id), -- Add user context
      source_type VARCHAR(50), -- 'email', 'hubspot', 'document'
      source_id VARCHAR(255), -- external ID reference
      created_at TIMESTAMP DEFAULT NOW(),
      CONSTRAINT documents_pkey PRIMARY KEY (id)
    );
  ELSE
    -- Add new columns if they don't exist
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS user_id UUID;
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_type VARCHAR(50);
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_id VARCHAR(255);
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
  END IF;
END $$;

-- Enhanced emails metadata (compatible with existing)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'emails_metadata') THEN
    CREATE TABLE emails_metadata (
      email_id VARCHAR(64) NOT NULL,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      thread_id VARCHAR(64) NULL,
      email_from TEXT NULL,
      email_to TEXT NULL,
      email_cc TEXT NULL,
      date TIMESTAMP WITH TIME ZONE NOT NULL,
      email_subject TEXT NULL,
      email_text TEXT NULL,
      attachments TEXT[] NULL,
      processed BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT NOW(),
      CONSTRAINT emails_metadata_pkey PRIMARY KEY (email_id)
    );
  ELSE
    -- Add new columns if they don't exist
    ALTER TABLE emails_metadata ADD COLUMN IF NOT EXISTS user_id UUID;
    ALTER TABLE emails_metadata ADD COLUMN IF NOT EXISTS processed BOOLEAN DEFAULT FALSE;
    ALTER TABLE emails_metadata ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
    
    -- Remove unique constraints that don't make sense for multi-user
    ALTER TABLE emails_metadata DROP CONSTRAINT IF EXISTS emails_metadata_email_cc_key;
    ALTER TABLE emails_metadata DROP CONSTRAINT IF EXISTS emails_metadata_email_from_key;
    ALTER TABLE emails_metadata DROP CONSTRAINT IF EXISTS emails_metadata_email_subject_key;
    ALTER TABLE emails_metadata DROP CONSTRAINT IF EXISTS emails_metadata_email_text_key;
    ALTER TABLE emails_metadata DROP CONSTRAINT IF EXISTS emails_metadata_email_to_key;
    ALTER TABLE emails_metadata DROP CONSTRAINT IF EXISTS emails_metadata_thread_id_key;
  END IF;
END $$;

-- HubSpot contacts metadata
CREATE TABLE IF NOT EXISTS hubspot_contacts (
  contact_id VARCHAR(64) PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  portal_id VARCHAR(64),
  email VARCHAR(255),
  firstname VARCHAR(255),
  lastname VARCHAR(255),
  company VARCHAR(255),
  phone VARCHAR(50),
  properties JSONB,
  last_modified TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Sync progress tracking
CREATE TABLE IF NOT EXISTS sync_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  source VARCHAR(50) NOT NULL, -- 'gmail', 'hubspot'
  status VARCHAR(50) DEFAULT 'pending', -- 'pending', 'in_progress', 'completed', 'failed'
  total_items INTEGER DEFAULT 0,
  processed_items INTEGER DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(user_id, source)
);

-- Webhooks log
CREATE TABLE IF NOT EXISTS webhook_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id),
  service VARCHAR(50),
  event_type VARCHAR(100),
  payload JSONB,
  processed BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT NOW()
);

EOF

echo "📊 Creating performance indexes..."

psql "$DATABASE_URL" << 'EOF'
-- Performance indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chats_user_id_created_at 
ON chats(user_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_documents_user_id_source 
ON documents(user_id, source_type);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_emails_metadata_user_date 
ON emails_metadata(user_id, date DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_user_status 
ON tasks(user_id, status);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_oauth_credentials_user_provider 
ON oauth_credentials(user_id, provider);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hubspot_contacts_user_email 
ON hubspot_contacts(user_id, email);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sync_progress_user_source 
ON sync_progress(user_id, source, status);
EOF

echo "🔍 Creating vector similarity search function..."

psql "$DATABASE_URL" << 'EOF'
-- Vector similarity search function
CREATE OR REPLACE FUNCTION match_documents(
  query_embedding vector(1536),
  user_id uuid,
  match_threshold float,
  match_count int
)
RETURNS TABLE(
  id bigint,
  content text,
  metadata jsonb,
  similarity float,
  source_type text,
  source_id text
)
LANGUAGE sql STABLE
AS $$
  SELECT
    id,
    content,
    metadata,
    1 - (documents.embedding <=> query_embedding) as similarity,
    source_type,
    source_id
  FROM documents
  WHERE 
    documents.user_id = match_documents.user_id AND
    1 - (documents.embedding <=> query_embedding) > match_threshold
  ORDER BY documents.embedding <=> query_embedding
  LIMIT match_count;
$$;
EOF

echo "🔐 Setting up Row Level Security (RLS)..."

psql "$DATABASE_URL" << 'EOF'
-- Enable RLS on tables
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE emails_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE hubspot_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_progress ENABLE ROW LEVEL SECURITY;

-- RLS policies (users can only access their own data)
CREATE POLICY "Users can view own profile" ON users
  FOR ALL USING (id = auth.uid());

CREATE POLICY "Users can view own oauth credentials" ON oauth_credentials
  FOR ALL USING (user_id = auth.uid());

CREATE POLICY "Users can view own chats" ON chats
  FOR ALL USING (user_id = auth.uid());

CREATE POLICY "Users can view own tasks" ON tasks
  FOR ALL USING (user_id = auth.uid());

CREATE POLICY "Users can view own documents" ON documents
  FOR ALL USING (user_id = auth.uid());

CREATE POLICY "Users can view own emails" ON emails_metadata
  FOR ALL USING (user_id = auth.uid());

CREATE POLICY "Users can view own hubspot contacts" ON hubspot_contacts
  FOR ALL USING (user_id = auth.uid());

CREATE POLICY "Users can view own sync progress" ON sync_progress
  FOR ALL USING (user_id = auth.uid());
EOF

echo "✅ Database setup completed successfully!"

echo ""
echo "📋 Database schema created:"
echo "  - Enhanced users table with OAuth connections"
echo "  - OAuth credentials with encryption support"
echo "  - Enhanced chat system with sessions and metadata"
echo "  - Task management with multi-step execution"
echo "  - Vector documents with user context"
echo "  - Enhanced email metadata with user isolation"
echo "  - HubSpot contacts integration"
echo "  - Sync jobs tracking"
echo "  - Performance indexes"
echo "  - Vector similarity search function"
echo "  - Row Level Security policies"
echo ""
echo "🔗 Next steps:"
echo "  1. Update your .env file with the DATABASE_URL"
echo "  2. Test the database connection"
echo "  3. Run the backend application"
