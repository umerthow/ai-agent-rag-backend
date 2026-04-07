import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { jwt } from 'hono/jwt';

// Route imports
import authRoutes from './auth/routes';
import chatRoutes from './chat/routes';
import taskRoutes from './tasks/routes';
import webhookRoutes from './webhooks/routes';
import userRoutes from './auth/userRoutes';
import integrationRoutes from './integrations/routes';
import agentsRoutes from './agents/routes';

// Service imports
import { SyncSchedulerService } from './integrations/scheduler';

// Middleware imports
import { rateLimiter } from './utils/rateLimiter';
import { errorHandler } from './utils/errorHandler';

// Types
import type { Env } from './types';

// Define the worker interface
interface WorkerEnv extends Env {}

interface ExportedHandler {
  fetch: typeof app.fetch;
  scheduled: (event: any, env: WorkerEnv, ctx: any) => Promise<void>;
}

// Helper function to safely get environment variables
function getEnv(c: any): Env {
  return c.env as Env;
}

const app = new Hono();

// Global middleware
app.use('*', logger());
app.use('*', cors({
  origin: (origin) => {
    // Allow all localhost origins in development
    if (!origin) return origin; // Allow requests with no origin (like mobile apps, curl, etc.)
    
    const allowedOrigins = [
      'http://localhost:3000',    // Next.js default
      'http://localhost:5173',    // Vite default
      'http://localhost:4173',    // Vite preview
      'http://localhost:8080',    // Vue CLI default
      'http://localhost:3001',    // Alternative React port,
      'https://develop.d77borcrxhd9z.amplifyapp.com' // Production domain
    ];
    
    // In development, allow any localhost origin
    if (origin.startsWith('http://localhost:') || origin.startsWith('https://localhost:')) {
      return origin;
    }
    
    // Check against allowed origins
    return allowedOrigins.includes(origin) ? origin : null;
  },
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'X-Requested-With'],
  credentials: true,
}));

// Error handling middleware
app.onError(errorHandler);

// Health check endpoint
app.get('/health', (c) => {
  const env = getEnv(c);
  return c.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    environment: env.ENVIRONMENT || 'development',
  });
});

// Public routes (no authentication required)
app.route('/auth', authRoutes);
app.route('/webhooks', webhookRoutes);

// Protected routes (JWT authentication required)
app.use('/api/*', async (c, next) => {
  // Skip JWT for OPTIONS requests
  if (c.req.method === 'OPTIONS') {
    return await next();
  }

  try {
    const env = getEnv(c);
    await jwt({
      secret: env.JWT_SECRET,
    })(c, next);
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'UNAUTHORIZED', 
        message: 'Invalid or missing authorization token' 
      } 
    }, 401);
  }
});

// Rate limiting for protected routes
app.use('/api/chat/*', rateLimiter(60000, 60)); // 60 requests per minute for chat
app.use('/api/search/*', rateLimiter(60000, 30)); // 30 requests per minute for search
app.use('/api/*', rateLimiter(3600000, 1000)); // 1000 requests per hour for general API

// Protected route handlers
app.route('/api/user', userRoutes);
app.route('/api/chat', chatRoutes);
app.route('/api/tasks', taskRoutes);
app.route('/api/integrations', integrationRoutes);
app.route('/api/agents', agentsRoutes);

// Search endpoint (will be implemented in chat routes)
app.post('/api/search', async (c) => {
  const { RAGService } = await import('./chat/rag');
  const { query, filters, limit } = await c.req.json();
  const payload = c.get('jwtPayload');
  
  try {
    const env = getEnv(c);
    const ragService = new RAGService(env);
    const searchFilters = {
      minSimilarity: 0.7,
      ...(filters || {})
    };
    const results = await ragService.searchSimilarContent(query, payload.sub, limit || 10, searchFilters);
    return c.json({ results, query });
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'SEARCH_ERROR', 
        message: 'Failed to perform search' 
      } 
    }, 500);
  }
});

// Authentication status check endpoint
app.get('/api/auth/status', async (c) => {
  const payload = c.get('jwtPayload');
  const env = getEnv(c);
  
  try {
    const { DatabaseService } = await import('./database/supabase');
    const { EncryptionService } = await import('./auth/encryption');
    
    const db = new DatabaseService(env);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    
    const [googleCreds, hubspotCreds] = await Promise.all([
      db.getOAuthCredentials(payload.sub, 'google'),
      db.getOAuthCredentials(payload.sub, 'hubspot')
    ]);
    
    // Check if tokens can be decrypted
    const authStatus = {
      google: {
        connected: !!googleCreds,
        valid: false,
        error: null as string | null
      },
      hubspot: {
        connected: !!hubspotCreds,
        valid: false,
        error: null as string | null
      }
    };
    
    // Test Google token decryption
    if (googleCreds) {
      try {
        await encryption.decrypt(googleCreds.access_token);
        authStatus.google.valid = true;
      } catch (error) {
        authStatus.google.error = 'Authentication expired - please reconnect your Google account';
      }
    }
    
    // Test HubSpot token decryption
    if (hubspotCreds) {
      try {
        await encryption.decrypt(hubspotCreds.access_token);
        authStatus.hubspot.valid = true;
      } catch (error) {
        authStatus.hubspot.error = 'Authentication expired - please reconnect your HubSpot account';
      }
    }
    
    return c.json({ authStatus });
    
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'AUTH_STATUS_ERROR', 
        message: 'Failed to check authentication status' 
      } 
    }, 500);
  }
});

// Clear corrupted credentials endpoint
app.delete('/api/auth/clear/:provider', async (c) => {
  const payload = c.get('jwtPayload');
  const provider = c.req.param('provider') as 'google' | 'hubspot';
  const env = getEnv(c);
  
  if (!['google', 'hubspot'].includes(provider)) {
    return c.json({ 
      error: { 
        code: 'INVALID_PROVIDER', 
        message: 'Provider must be google or hubspot' 
      } 
    }, 400);
  }
  
  try {
    const { DatabaseService } = await import('./database/supabase');
    const db = new DatabaseService(env);
    
    await db.deleteOAuthCredentials(payload.sub, provider);
    
    return c.json({ 
      success: true, 
      message: `${provider} credentials cleared. Please reconnect your account.` 
    });
    
  } catch (error) {
    return c.json({ 
      error: { 
        code: 'CLEAR_CREDENTIALS_ERROR', 
        message: 'Failed to clear credentials' 
      } 
    }, 500);
  }
});

// 404 handler
app.notFound((c) => {
  return c.json({ 
    error: { 
      code: 'NOT_FOUND', 
      message: 'Endpoint not found' 
    } 
  }, 404);
});

// Scheduled function handler for cron jobs
export async function scheduled(
  event: any, 
  env: WorkerEnv, 
  ctx: any
): Promise<void> {
  // Use waitUntil to ensure async operations complete
  ctx.waitUntil(handleCronTrigger(event, env));
}

// Cron handler with proper routing based on schedule
async function handleCronTrigger(event: any, env: WorkerEnv): Promise<void> {
  try {
    console.log('🕐 CRON JOB TRIGGERED:', {
      cron: event.cron,
      scheduledTime: new Date(event.scheduledTime).toISOString(),
      timestamp: new Date().toISOString()
    });

    // Route different cron schedules to different handlers
    switch (event.cron) {
      case '*/5 * * * *':
        // Every 5 minutes - run sync scheduler
        await handleSyncSchedulerCron(env);
        break;
        
      case '0 */6 * * *':
        // Every 6 hours - sync email data
        await handleEmailSyncCron(env);
        break;
        
      case '0 2 * * *':
        // Daily at 2 AM - cleanup expired tokens
        await handleTokenCleanupCron(env);
        break;
        
      case '0 */4 * * *':
        // Every 4 hours - refresh OAuth tokens
        await handleTokenRefreshCron(env);
        break;
        
      case '0 3 * * SUN':
        // Weekly on Sunday at 3 AM - optimize embeddings
        await handleEmbeddingOptimizationCron(env);
        break;
        
      default:
        console.warn(`Unknown cron schedule: ${event.cron}`);
        return;
    }

    console.log('✅ CRON JOB COMPLETED successfully for schedule:', event.cron);
    
  } catch (error) {
    console.error('❌ CRON JOB FAILED:', {
      error: error instanceof Error ? error.message : error,
      cron: event.cron,
      timestamp: new Date().toISOString()
    });
    throw error; // Re-throw to mark execution as failed in Cloudflare
  }
}

// Individual cron handlers
async function handleSyncSchedulerCron(env: Env): Promise<void> {
  console.log('🔄 Running sync scheduler check (every 5 minutes)...');
  const scheduler = new SyncSchedulerService(env);
  await scheduler.runScheduledSync();
}

async function handleEmailSyncCron(env: Env): Promise<void> {
  console.log('📧 Starting scheduled email sync for all users...');
  const scheduler = new SyncSchedulerService(env);
  await scheduler.runScheduledSync();
}

async function handleTokenCleanupCron(env: Env): Promise<void> {
  console.log('🧹 Starting token cleanup...');
  try {
    const { DatabaseService } = await import('./database/supabase');
    const { EncryptionService } = await import('./auth/encryption');
    
    const db = new DatabaseService(env);
    const encryption = new EncryptionService(env.ENCRYPTION_KEY);
    
    // Get all OAuth credentials
    console.log('🔍 Checking for corrupted OAuth tokens...');
    
    const { data: credentials, error } = await (db as any).supabase
      .from('oauth_credentials')
      .select('*');
      
    if (error) {
      console.error('❌ Failed to fetch OAuth credentials:', error);
      return;
    }
    
    let corruptedCount = 0;
    let cleanedCount = 0;
    
    for (const cred of credentials || []) {
      try {
        // Try to decrypt the access token to check if it's corrupted
        await encryption.decrypt(cred.access_token);
        
        if (cred.refresh_token) {
          await encryption.decrypt(cred.refresh_token);
        }
        
        // If we get here, tokens are valid
        console.log(`✅ Valid tokens for user ${cred.user_id} (${cred.provider})`);
        
      } catch (decryptError) {
        console.warn(`🔒 Corrupted tokens detected for user ${cred.user_id} (${cred.provider}):`, 
                    decryptError instanceof Error ? decryptError.message : decryptError);
        
        corruptedCount++;
        
        // Mark sync jobs as requiring re-authentication
        try {
          const { error: updateError } = await (db as any).supabase
            .from('sync_jobs')
            .update({
              status: 'failed',
              error_message: 'Authentication required - please reconnect your account',
              updated_at: new Date().toISOString()
            })
            .eq('user_id', cred.user_id)
            .eq('source', cred.provider);
            
          if (!updateError) {
            console.log(`📝 Updated sync jobs for user ${cred.user_id} (${cred.provider}) to require re-auth`);
          }
        } catch (updateError) {
          console.error('❌ Failed to update sync jobs:', updateError);
        }
        
        // Optionally: Delete corrupted credentials to force re-authentication
        // Uncomment the lines below if you want to automatically clean up corrupted tokens
        /*
        try {
          await db.deleteOAuthCredentials(cred.user_id, cred.provider);
          cleanedCount++;
          console.log(`🗑️ Deleted corrupted credentials for user ${cred.user_id} (${cred.provider})`);
        } catch (deleteError) {
          console.error(`❌ Failed to delete corrupted credentials:`, deleteError);
        }
        */
      }
    }
    
    console.log(`🧹 Token cleanup completed:`, {
      totalChecked: credentials?.length || 0,
      corruptedFound: corruptedCount,
      cleaned: cleanedCount,
      message: corruptedCount > 0 ? 'Users with corrupted tokens need to re-authenticate' : 'All tokens are valid'
    });
    
  } catch (error) {
    console.error('❌ Token cleanup failed:', error);
  }
}

async function handleTokenRefreshCron(env: Env): Promise<void> {
  console.log('🔄 Starting OAuth token refresh...');
  // TODO: Implement token refresh logic
  // const scheduler = new SyncSchedulerService(env);
  // await scheduler.refreshExpiredTokens();
}

async function handleEmbeddingOptimizationCron(env: Env): Promise<void> {
  console.log('🧠 Starting embedding optimization...');
  // TODO: Implement embedding optimization logic
  // const ragService = new RAGService(env);
  // await ragService.optimizeEmbeddings();
}

// Export the worker with proper Cloudflare Workers interface
const worker: ExportedHandler = {
  ...app,  // Spread the Hono app for HTTP requests
  
  // Handle cron triggers
  async scheduled(event: any, env: WorkerEnv, ctx: any): Promise<void> {
    ctx.waitUntil(handleCronTrigger(event, env));
  }
};

export default worker;
