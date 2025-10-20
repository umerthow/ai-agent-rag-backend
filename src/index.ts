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

// Service imports
import { SyncSchedulerService } from './integrations/scheduler';

// Middleware imports
import { rateLimiter } from './utils/rateLimiter';
import { errorHandler } from './utils/errorHandler';

// Types
import type { Env } from './types';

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
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  try {
    console.log('🕐 CRON JOB TRIGGERED:', {
      cron: controller.cron,
      scheduledTime: new Date(controller.scheduledTime).toISOString(),
      event: 'sync_scheduler'
    });

    // Initialize the sync scheduler service
    const scheduler = new SyncSchedulerService(env);
    
    // Run the scheduled sync
    await scheduler.runScheduledSync();
    
    console.log('✅ CRON JOB COMPLETED successfully');
    
  } catch (error) {
    console.error('❌ CRON JOB FAILED:', error);
    
    // Don't throw the error - log it and continue
    // Cloudflare will mark the execution as failed if we throw
  }
}

export default app;
