import { Hono } from 'hono';
import { DatabaseService } from '../database/supabase';
import { EncryptionService } from '../auth/encryption';
import { N8NService } from './n8n';
import type { Env } from '../types';

const integrations = new Hono();

// Helper function to safely get environment variables
function getEnv(c: any): Env {
  return c.env as Env;
}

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

export default integrations;
