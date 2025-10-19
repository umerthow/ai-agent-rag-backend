import { Hono } from 'hono';
import { DatabaseService } from '../database/supabase';
import { EncryptionService } from '../auth/encryption';
import type { Env } from '../types';

const webhooks = new Hono();

// Helper function to safely get environment variables
function getEnv(c: any): Env {
  return c.env as Env;
}

// n8n webhook for getting user credentials
webhooks.get('/user-credentials/:userId', async (c) => {
  try {
    const userId = c.req.param('userId');
    const provider = c.req.query('provider') as 'google' | 'hubspot';
    
    if (!provider || !['google', 'hubspot'].includes(provider)) {
      return c.json({ 
        error: 'Provider parameter is required (google or hubspot)' 
      }, 400);
    }

    const db = new DatabaseService(c.env);
    const credentials = await db.getOAuthCredentials(userId, provider);

    if (!credentials) {
      return c.json({ 
        error: `${provider} credentials not found for user` 
      }, 404);
    }

    const env = getEnv(c);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    
    // Decrypt credentials for n8n
    const accessToken = await encryption.decrypt(credentials.access_token);
    const refreshToken = credentials.refresh_token 
      ? await encryption.decrypt(credentials.refresh_token)
      : null;

    return c.json({
      provider,
      accessToken,
      refreshToken,
      tokenExpiry: credentials.token_expiry,
      scopes: credentials.scopes,
      providerData: credentials.provider_data 
        ? await encryption.decryptObject(credentials.provider_data)
        : null,
    });

  } catch (error) {
    console.error('Webhook user credentials error:', error);
    return c.json({ 
      error: 'Failed to retrieve user credentials' 
    }, 500);
  }
});

// n8n webhook for triggering chat AI
webhooks.post('/trigger-chat-ai', async (c) => {
  try {
    const { userId, message, context, sessionId } = await c.req.json();

    if (!userId || !message) {
      return c.json({ 
        error: 'userId and message are required' 
      }, 400);
    }

    // This webhook would typically:
    // 1. Receive the chat message from frontend
    // 2. Trigger n8n workflow for AI processing
    // 3. Return the AI response
    
    // For now, return a placeholder response
    return c.json({
      success: true,
      response: `AI processing initiated for user ${userId}`,
      executionId: `exec_${Date.now()}`,
      message,
      context: context || [],
      sessionId,
    });

  } catch (error) {
    console.error('Chat AI webhook error:', error);
    return c.json({ 
      error: 'Failed to process chat AI request' 
    }, 500);
  }
});

// n8n webhook for Gmail data sync
webhooks.post('/trigger-gmail-sync', async (c) => {
  try {
    const { userId } = await c.req.json();

    if (!userId) {
      return c.json({ 
        error: 'userId is required' 
      }, 400);
    }

    const db = new DatabaseService(c.env);
    
    // Create sync job record
    // await db.createSyncJob({
    //   user_id: userId,
    //   service: 'google',
    //   status: 'pending',
    // });

    return c.json({
      success: true,
      message: 'Gmail sync initiated',
      userId,
      executionId: `gmail_sync_${Date.now()}`,
    });

  } catch (error) {
    console.error('Gmail sync webhook error:', error);
    return c.json({ 
      error: 'Failed to trigger Gmail sync' 
    }, 500);
  }
});

// n8n webhook for HubSpot data sync
webhooks.post('/trigger-hubspot-sync', async (c) => {
  try {
    const { userId } = await c.req.json();

    if (!userId) {
      return c.json({ 
        error: 'userId is required' 
      }, 400);
    }

    return c.json({
      success: true,
      message: 'HubSpot sync initiated',
      userId,
      executionId: `hubspot_sync_${Date.now()}`,
    });

  } catch (error) {
    console.error('HubSpot sync webhook error:', error);
    return c.json({ 
      error: 'Failed to trigger HubSpot sync' 
    }, 500);
  }
});

// Webhook for receiving sync completion notifications
webhooks.post('/sync-complete', async (c) => {
  try {
    const { userId, service, executionId, status, itemsProcessed, errors } = await c.req.json();

    const db = new DatabaseService(c.env);
    
    // Update sync job status
    // await db.updateSyncJob(executionId, {
    //   status,
    //   items_processed: itemsProcessed,
    //   errors,
    //   completed_at: new Date().toISOString(),
    // });

    console.log(`Sync completed for user ${userId}, service ${service}: ${status}`);

    return c.json({
      success: true,
      message: 'Sync status updated',
    });

  } catch (error) {
    console.error('Sync complete webhook error:', error);
    return c.json({ 
      error: 'Failed to update sync status' 
    }, 500);
  }
});

// Webhook for task execution updates
webhooks.post('/task-update', async (c) => {
  try {
    const { taskId, status, stepId, stepStatus, result, error } = await c.req.json();

    const db = new DatabaseService(c.env);
    
    if (stepId) {
      // Update specific step status
      console.log(`Task ${taskId} step ${stepId} status: ${stepStatus}`);
    } else {
      // Update overall task status
      await db.updateTask(taskId, { 
        status,
        result,
        ...(status === 'completed' && { completed_at: new Date().toISOString() }),
      });
    }

    return c.json({
      success: true,
      message: 'Task status updated',
    });

  } catch (error) {
    console.error('Task update webhook error:', error);
    return c.json({ 
      error: 'Failed to update task status' 
    }, 500);
  }
});

// Gmail webhook (for push notifications)
webhooks.post('/gmail', async (c) => {
  try {
    const channelId = c.req.header('X-Goog-Channel-ID');
    const resourceState = c.req.header('X-Goog-Resource-State');
    
    if (resourceState === 'sync') {
      return c.json({ success: true, message: 'Sync acknowledged' });
    }

    // Process Gmail webhook notification
    console.log('Gmail webhook received:', { channelId, resourceState });

    // This would trigger a Gmail sync for the relevant user
    // You'd need to map channelId to userId

    return c.json({ success: true });

  } catch (error) {
    console.error('Gmail webhook error:', error);
    return c.json({ error: 'Webhook processing failed' }, 500);
  }
});

// Calendar webhook (for push notifications)
webhooks.post('/calendar', async (c) => {
  try {
    const channelId = c.req.header('X-Goog-Channel-ID');
    const resourceState = c.req.header('X-Goog-Resource-State');
    
    if (resourceState === 'sync') {
      return c.json({ success: true, message: 'Sync acknowledged' });
    }

    console.log('Calendar webhook received:', { channelId, resourceState });

    return c.json({ success: true });

  } catch (error) {
    console.error('Calendar webhook error:', error);
    return c.json({ error: 'Webhook processing failed' }, 500);
  }
});

// HubSpot webhook
webhooks.post('/hubspot', async (c) => {
  try {
    const events = await c.req.json();

    if (!Array.isArray(events)) {
      return c.json({ error: 'Invalid webhook payload' }, 400);
    }

    for (const event of events) {
      console.log('HubSpot webhook event:', {
        eventId: event.eventId,
        subscriptionType: event.subscriptionType,
        objectId: event.objectId,
        portalId: event.portalId,
      });

      // Process HubSpot webhook event
      // This would trigger relevant sync operations
    }

    return c.json({ success: true });

  } catch (error) {
    console.error('HubSpot webhook error:', error);
    return c.json({ error: 'Webhook processing failed' }, 500);
  }
});

// Email sync endpoint - fetch last 2 weeks of emails
webhooks.post('/sync-emails/:userId', async (c) => {
  try {
    const userId = c.req.param('userId');
    const { forceRefresh = false } = await c.req.json().catch(() => ({}));
    
    const env = getEnv(c);
    const db = new DatabaseService(env);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    
    // Get Google credentials
    const credentials = await db.getOAuthCredentials(userId, 'google');
    if (!credentials) {
      return c.json({ 
        error: 'Google credentials not found. Please reconnect your Google account.' 
      }, 404);
    }

    // Decrypt access token
    const accessToken = await encryption.decrypt(credentials.access_token);
    
    // Calculate date range (last 2 weeks)
    const twoWeeksAgo = new Date();
    twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);
    const query = `after:${Math.floor(twoWeeksAgo.getTime() / 1000)}`;

    // Fetch emails from Gmail API
    const gmailResponse = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}&maxResults=500`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
        },
      }
    );

    if (!gmailResponse.ok) {
      // Try to refresh token if unauthorized
      if (gmailResponse.status === 401) {
        const refreshToken = credentials.refresh_token 
          ? await encryption.decrypt(credentials.refresh_token)
          : null;
          
        if (refreshToken) {
          // Refresh the token and retry
          const newTokens = await refreshGoogleToken(refreshToken, env);
          if (newTokens) {
            // Update stored credentials
            await db.updateOAuthCredentials(userId, 'google', {
              access_token: await encryption.encrypt(newTokens.access_token),
              token_expiry: new Date(Date.now() + newTokens.expires_in * 1000).toISOString(),
            });
            
            // Retry the request
            return c.json({ 
              success: true, 
              message: 'Token refreshed. Please retry the sync request.' 
            });
          }
        }
        
        return c.json({ 
          error: 'Access token expired and refresh failed. Please reconnect your Google account.' 
        }, 401);
      }
      
      throw new Error(`Gmail API error: ${gmailResponse.status}`);
    }

    const gmailData = await gmailResponse.json() as any;
    const messageIds = gmailData.messages || [];

    // Process emails in batches
    const batchSize = 10;
    const processedEmails = [];
    
    for (let i = 0; i < messageIds.length; i += batchSize) {
      const batch = messageIds.slice(i, i + batchSize);
      
      const emailPromises = batch.map(async (msg: any) => {
        try {
          const emailResponse = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}`,
            {
              headers: {
                'Authorization': `Bearer ${accessToken}`,
              },
            }
          );
          
          if (!emailResponse.ok) {
            console.error(`Failed to fetch email ${msg.id}: ${emailResponse.status}`);
            return null;
          }
          
          const emailData = await emailResponse.json() as any;
          
          // Extract email metadata
          const headers = emailData.payload?.headers || [];
          const getHeader = (name: string) => 
            headers.find((h: any) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
          
          const emailMetadata = {
            email_id: msg.id,
            user_id: userId,
            thread_id: emailData.threadId,
            email_from: getHeader('from'),
            email_to: getHeader('to'),
            email_cc: getHeader('cc'),
            date: new Date(parseInt(emailData.internalDate)).toISOString(),
            email_subject: getHeader('subject'),
            email_text: extractEmailText(emailData.payload),
            attachments: extractAttachments(emailData.payload),
            processed: false,
          };
          
          // Store in database
          await db.storeEmailMetadata(emailMetadata);
          
          return emailMetadata;
        } catch (error) {
          console.error(`Error processing email ${msg.id}:`, error);
          return null;
        }
      });
      
      const batchResults = await Promise.all(emailPromises);
      processedEmails.push(...batchResults.filter(Boolean));
      
      // Small delay between batches to avoid rate limiting
      if (i + batchSize < messageIds.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    return c.json({
      success: true,
      message: `Successfully synced ${processedEmails.length} emails from the last 2 weeks`,
      emailCount: processedEmails.length,
      dateRange: {
        from: twoWeeksAgo.toISOString(),
        to: new Date().toISOString(),
      },
    });

  } catch (error) {
    console.error('Email sync error:', error);
    return c.json({ 
      error: 'Failed to sync emails',
      details: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// Helper function to refresh Google OAuth token
async function refreshGoogleToken(refreshToken: string, env: Env) {
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    if (!response.ok) {
      console.error('Token refresh failed:', response.status);
      return null;
    }

    return await response.json() as any;
  } catch (error) {
    console.error('Token refresh error:', error);
    return null;
  }
}

// Helper function to extract email text content
function extractEmailText(payload: any): string {
  if (!payload) return '';
  
  // Handle multipart messages
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' || part.mimeType === 'text/html') {
        if (part.body?.data) {
          return Buffer.from(part.body.data, 'base64').toString('utf-8');
        }
      }
      // Recursively check nested parts
      const nestedText = extractEmailText(part);
      if (nestedText) return nestedText;
    }
  }
  
  // Handle simple messages
  if (payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64').toString('utf-8');
  }
  
  return '';
}

// Helper function to extract attachment info
function extractAttachments(payload: any): string[] {
  const attachments: string[] = [];
  
  if (!payload) return attachments;
  
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.filename && part.filename.length > 0) {
        attachments.push(part.filename);
      }
      // Recursively check nested parts
      attachments.push(...extractAttachments(part));
    }
  }
  
  return attachments;
}

// Import proactive webhook handlers
import { handleWebhooks } from './proactiveWebhooks';

// Proactive AI webhook endpoints
webhooks.post('/proactive/gmail', async (c) => {
  try {
    const env = getEnv(c);
    const request = c.req.raw;
    return await handleWebhooks(request, env);
  } catch (error) {
    console.error('Gmail webhook error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

webhooks.post('/proactive/calendar', async (c) => {
  try {
    const env = getEnv(c);
    const request = c.req.raw;
    return await handleWebhooks(request, env);
  } catch (error) {
    console.error('Calendar webhook error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

webhooks.post('/proactive/hubspot', async (c) => {
  try {
    const env = getEnv(c);
    const request = c.req.raw;
    return await handleWebhooks(request, env);
  } catch (error) {
    console.error('HubSpot webhook error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

webhooks.post('/proactive/test', async (c) => {
  try {
    const env = getEnv(c);
    const request = c.req.raw;
    return await handleWebhooks(request, env);
  } catch (error) {
    console.error('Test webhook error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

// Proactive webhook health check
webhooks.get('/proactive/health', async (c) => {
  return c.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    services: ['gmail', 'calendar', 'hubspot'],
    proactiveAgent: 'enabled'
  });
});

export default webhooks;
