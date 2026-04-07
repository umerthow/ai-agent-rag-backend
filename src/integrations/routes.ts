import { Hono } from 'hono';
import { DatabaseService } from '../database/supabase';
import { EncryptionService } from '../auth/encryption';
import { N8NService } from './n8n';
import { SyncService } from './sync';
import { SyncSchedulerService } from './scheduler';
import type { Env } from '../types';

const integrations = new Hono();

// Helper function to safely get environment variables
function getEnv(c: any): Env {
  return c.env as Env;
}

// Handle OPTIONS requests for CORS preflight
integrations.options('*', async (c) => {
  return c.text('', 204);
});

// Get integration status
integrations.get('/status', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const db = new DatabaseService(c.env);

    // Get OAuth credentials to check connection status
    const googleCreds = await db.getOAuthCredentials(payload.sub, 'google');
    const hubspotCreds = await db.getOAuthCredentials(payload.sub, 'hubspot');

    return c.json({
      google: {
        connected: !!googleCreds,
        lastSync: googleCreds?.updated_at,
        status: googleCreds ? 'healthy' : 'disconnected',
        scopes: googleCreds?.scopes || [],
      },
      hubspot: {
        connected: !!hubspotCreds,
        lastSync: hubspotCreds?.updated_at,
        status: hubspotCreds ? 'healthy' : 'disconnected',
        scopes: hubspotCreds?.scopes || [],
      },
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'INTEGRATION_ERROR', 
        message: 'Failed to get integration status' 
      } 
    }, 500);
  }
});

// Gmail sync endpoint
integrations.post('/gmail/sync', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { incremental = false, maxItems = 5, since } = await c.req.json(); // Very conservative default
    
    const syncService = new SyncService(c.env);
    const progress = await syncService.syncGmail(payload.sub, {
      incremental,
      maxItems,
      since,
    });

    return c.json({
      success: true,
      progress,
      message: `Gmail sync ${progress.status}. Processed ${progress.processedItems} emails.`,
    });

  } catch (error) {
    console.error('Gmail sync error:', error);
    return c.json({ 
      error: { 
        code: 'GMAIL_SYNC_ERROR', 
        message: 'Failed to sync Gmail data' 
      } 
    }, 500);
  }
});

// HubSpot sync endpoint
integrations.post('/hubspot/sync', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { incremental = false, maxItems = 5, since } = await c.req.json();
    
    const syncService = new SyncService(c.env);
    const progress = await syncService.syncHubSpot(payload.sub, {
      incremental,
      maxItems,
      since,
    });

    return c.json({
      success: true,
      progress,
      message: `HubSpot sync ${progress.status}. Processed ${progress.processedItems} items.`,
    });

  } catch (error) {
    console.error('HubSpot sync error:', error);
    return c.json({ 
      error: { 
        code: 'HUBSPOT_SYNC_ERROR', 
        message: 'Failed to sync HubSpot data' 
      } 
    }, 500);
  }
});

// Combined sync endpoint
integrations.post('/sync-all', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { incremental = false, maxItems = 20 } = await c.req.json(); // Reduced for subrequest limits
    
    const syncService = new SyncService(c.env);
    
    // Run both syncs in parallel
    const [gmailProgress, hubspotProgress] = await Promise.allSettled([
      syncService.syncGmail(payload.sub, { incremental, maxItems }),
      syncService.syncHubSpot(payload.sub, { incremental, maxItems }),
    ]);

    return c.json({
      success: true,
      results: {
        gmail: gmailProgress.status === 'fulfilled' ? gmailProgress.value : { status: 'failed' },
        hubspot: hubspotProgress.status === 'fulfilled' ? hubspotProgress.value : { status: 'failed' },
      },
    });

  } catch (error) {
    console.error('Combined sync error:', error);
    return c.json({ 
      error: { 
        code: 'SYNC_ALL_ERROR', 
        message: 'Failed to sync all integrations' 
      } 
    }, 500);
  }
});

// Sync status endpoint
integrations.get('/sync-status', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    if (!payload?.sub) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const db = new DatabaseService(c.env);
    const syncService = new SyncService(c.env);
    
    // Check connection status
    const gmailCredentials = await db.getOAuthCredentials(payload.sub, 'google');
    const hubspotCredentials = await db.getOAuthCredentials(payload.sub, 'hubspot');

    // Get comprehensive sync status
    const syncStatus = await syncService.getSyncStatus(payload.sub);
    
    console.log('Sync status being returned to frontend:', JSON.stringify(syncStatus, null, 2));

    return c.json({
      status: {
        gmail: {
          connected: !!gmailCredentials,
          status: syncStatus.gmail.status,
          lastSync: syncStatus.gmail.lastSync,
          processedItems: syncStatus.gmail.processedItems,
          totalItems: syncStatus.gmail.totalItems,
          emailCount: syncStatus.gmail.emailCount
        },
        hubspot: {
          connected: !!hubspotCredentials,
          status: syncStatus.hubspot.status,
          lastSync: syncStatus.hubspot.lastSync,
          processedItems: syncStatus.hubspot.processedItems,
          totalItems: syncStatus.hubspot.totalItems,
          contactCount: syncStatus.hubspot.contactCount,
          dealCount: syncStatus.hubspot.dealCount
        },
        totals: syncStatus.totals
      }
    });

  } catch (error) {
    console.error('Failed to get sync status:', error);
    return c.json({ 
      error: 'Failed to get sync status',
      details: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// Trigger manual sync
integrations.post('/sync', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { services, force } = await c.req.json();
    
    const servicesToSync = services || ['google', 'hubspot'];
    const n8nService = new N8NService(c.env);
    const results: any = {};

    // Trigger sync for each requested service
    for (const service of servicesToSync) {
      try {
        if (service === 'google') {
          const result = await n8nService.triggerGmailSync(payload.sub);
          results.google = result;
        } else if (service === 'hubspot') {
          const result = await n8nService.triggerHubSpotSync(payload.sub);
          results.hubspot = result;
        }
      } catch (error) {
        results[service] = {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    }

    return c.json({
      success: true,
      syncJobId: `sync_${Date.now()}`,
      estimatedDuration: '5 minutes',
      results,
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'SYNC_ERROR', 
        message: 'Failed to trigger sync' 
      } 
    }, 500);
  }
});

// Revoke integration
integrations.delete('/:provider', async (c) => {
  try {
    const provider = c.req.param('provider') as 'google' | 'hubspot';
    const payload = c.get('jwtPayload');

    if (!['google', 'hubspot'].includes(provider)) {
      return c.json({ 
        error: { 
          code: 'INVALID_PROVIDER', 
          message: 'Invalid provider' 
        } 
      }, 400);
    }

    const db = new DatabaseService(c.env);
    
    // Delete OAuth credentials
    await db.deleteOAuthCredentials(payload.sub, provider);
    
    // Update user connection status
    const updateData = provider === 'google' 
      ? { google_connected: false }
      : { hubspot_connected: false };
    
    await db.updateUser(payload.sub, updateData);

    return c.json({
      success: true,
      message: `${provider} integration revoked successfully`,
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'REVOKE_ERROR', 
        message: 'Failed to revoke integration' 
      } 
    }, 500);
  }
});

// Test integration connection
integrations.post('/:provider/test', async (c) => {
  try {
    const provider = c.req.param('provider') as 'google' | 'hubspot';
    const payload = c.get('jwtPayload');

    if (!['google', 'hubspot'].includes(provider)) {
      return c.json({ 
        error: { 
          code: 'INVALID_PROVIDER', 
          message: 'Invalid provider' 
        } 
      }, 400);
    }

    const db = new DatabaseService(c.env);
    const credentials = await db.getOAuthCredentials(payload.sub, provider);

    if (!credentials) {
      return c.json({ 
        error: { 
          code: 'NOT_CONNECTED', 
          message: `${provider} not connected` 
        } 
      }, 404);
    }

    const env = getEnv(c);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    const accessToken = await encryption.decrypt(credentials.access_token);

    // Test the connection by making a simple API call
    let testResult;
    if (provider === 'google') {
      const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { 'Authorization': `Bearer ${accessToken}` },
      });
      testResult = { status: response.ok ? 'healthy' : 'error', statusCode: response.status };
    } else if (provider === 'hubspot') {
      const response = await fetch(`https://api.hubapi.com/oauth/v1/access-tokens/${accessToken}`);
      testResult = { status: response.ok ? 'healthy' : 'error', statusCode: response.status };
    }

    return c.json({
      provider,
      connected: true,
      test: testResult,
      lastTested: new Date().toISOString(),
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'TEST_ERROR', 
        message: 'Failed to test integration' 
      } 
    }, 500);
  }
});

// Manual trigger for sync scheduler (admin/testing endpoint)
integrations.post('/sync/trigger', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    console.log(`🔧 MANUAL SYNC TRIGGER by user ${payload.sub.substring(0, 8)}...`);

    // Initialize scheduler service
    const scheduler = new SyncSchedulerService(getEnv(c));
    
    // Run the sync scheduler
    await scheduler.runScheduledSync();
    
    return c.json({
      success: true,
      message: 'Sync scheduler triggered successfully',
      triggeredBy: payload.sub,
      triggeredAt: new Date().toISOString()
    });

  } catch (error) {
    console.error('Manual sync trigger failed:', error);
    return c.json({ 
      error: { 
        code: 'SYNC_TRIGGER_ERROR', 
        message: 'Failed to trigger sync scheduler' 
      } 
    }, 500);
  }
});

// Get sync scheduler status and recent activity
integrations.get('/sync/scheduler/status', async (c) => {
  try {
    const db = new DatabaseService(getEnv(c));
    const supabase = db.getClient();

    // Get recent sync activity (last 24 hours)
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    
    const { data: recentSyncs, error } = await supabase
      .from('sync_progress')
      .select('user_id, source, status, processed_items, error_message, updated_at')
      .gte('updated_at', twentyFourHoursAgo)
      .order('updated_at', { ascending: false })
      .limit(50);

    if (error) {
      throw error;
    }

    // Get summary statistics
    const { data: stats } = await supabase
      .from('sync_progress')
      .select('source, status')
      .gte('updated_at', twentyFourHoursAgo);

    const summary = {
      total: stats?.length || 0,
      gmail: {
        completed: stats?.filter(s => s.source === 'gmail' && s.status === 'completed').length || 0,
        failed: stats?.filter(s => s.source === 'gmail' && s.status === 'failed').length || 0,
        inProgress: stats?.filter(s => s.source === 'gmail' && s.status === 'in_progress').length || 0
      },
      hubspot: {
        completed: stats?.filter(s => s.source === 'hubspot' && s.status === 'completed').length || 0,
        failed: stats?.filter(s => s.source === 'hubspot' && s.status === 'failed').length || 0,
        inProgress: stats?.filter(s => s.source === 'hubspot' && s.status === 'in_progress').length || 0
      }
    };

    return c.json({
      schedulerStatus: 'active',
      cronSchedule: '*/5 * * * *', // Every 5 minutes
      lastCheck: new Date().toISOString(),
      summary,
      recentActivity: recentSyncs?.map(sync => ({
        userId: sync.user_id.substring(0, 8) + '...',
        service: sync.source,
        status: sync.status,
        processedItems: sync.processed_items,
        error: sync.status === 'failed' ? sync.error_message : undefined,
        timestamp: sync.updated_at
      })) || []
    });

  } catch (error) {
    console.error('Failed to get scheduler status:', error);
    return c.json({ 
      error: { 
        code: 'SCHEDULER_STATUS_ERROR', 
        message: 'Failed to get scheduler status' 
      } 
    }, 500);
  }
});

export default integrations;
