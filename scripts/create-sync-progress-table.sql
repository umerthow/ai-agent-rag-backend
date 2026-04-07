-- Create sync_progress table for tracking Gmail and HubSpot sync operations
-- This table replaces the previous sync_jobs table with more comprehensive progress tracking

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

-- Create index for efficient queries
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sync_progress_user_source 
ON sync_progress(user_id, source, status);

-- Enable RLS
ALTER TABLE sync_progress ENABLE ROW LEVEL SECURITY;

-- RLS policy - users can only access their own sync progress
CREATE POLICY "Users can view own sync progress" ON sync_progress
  FOR ALL USING (user_id = auth.uid());

COMMENT ON TABLE sync_progress IS 'Tracks progress of data synchronization operations for Gmail and HubSpot integrations';
COMMENT ON COLUMN sync_progress.source IS 'Data source being synchronized: gmail or hubspot';
COMMENT ON COLUMN sync_progress.status IS 'Current status: pending, in_progress, completed, or failed';
COMMENT ON COLUMN sync_progress.total_items IS 'Total number of items to be processed';
COMMENT ON COLUMN sync_progress.processed_items IS 'Number of items successfully processed';
COMMENT ON COLUMN sync_progress.error_message IS 'Error message if sync failed';
