import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { CloudflareAgentsService } from './cloudflareAgents';
import { AIChatService } from '../chat/aiChatService';

const app = new Hono();

// Enable CORS for SSE
app.use('/*', cors({
  origin: '*',
  allowHeaders: ['Content-Type', 'Authorization'],
  allowMethods: ['GET', 'POST', 'OPTIONS'],
}));

/**
 * Streaming AI Chat with Real-time Step Updates
 * Uses Cloudflare Agents for progressive AI responses
 */
app.post('/stream', async (c) => {
  try {
    const { message, sessionId } = await c.req.json();
    const payload = c.get('jwtPayload');
    const userId = payload?.sub || 'anonymous';

    if (!message) {
      return c.json({ error: 'Message is required' }, 400);
    }

    // Initialize Cloudflare Agents service
    const aiService = new AIChatService(c.env as any);
    const agentsService = new CloudflareAgentsService(c.env, aiService);

    // Create streaming response
    const stream = await agentsService.streamAIResponse(message, userId, sessionId || crypto.randomUUID());

    // Return SSE stream
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      },
    });

  } catch (error: any) {
    console.error('Streaming chat error:', error);
    return c.json({ 
      error: 'Failed to process streaming request',
      details: error?.message || 'Unknown error'
    }, 500);
  }
});

/**
 * Create Cloudflare Workflow for complex processes
 */
app.post('/workflow', async (c) => {
  try {
    const { type, params } = await c.req.json();
    const payload = c.get('jwtPayload');
    const userId = payload?.sub || 'anonymous';

    const aiService = new AIChatService(c.env as any);
    const agentsService = new CloudflareAgentsService(c.env, aiService);

    const workflow = await agentsService.createWorkflow(type, { ...params, userId });

    return c.json({
      success: true,
      workflow: {
        id: workflow.id,
        status: workflow.status,
        steps: workflow.steps
      }
    });

  } catch (error: any) {
    console.error('Workflow creation error:', error);
    return c.json({ 
      error: 'Failed to create workflow',
      details: error?.message || 'Unknown error'
    }, 500);
  }
});

/**
 * Get workflow status
 */
app.get('/workflow/:id/status', async (c) => {
  try {
    const workflowId = c.req.param('id');
    const aiService = new AIChatService(c.env as any);
    const agentsService = new CloudflareAgentsService(c.env, aiService);

    // Get workflow status from Cloudflare Workflows
    let status;
    if (agentsService.workflows) {
      status = await agentsService.workflows.get(workflowId);
    } else {
      // Simulated status for development
      status = {
        status: 'completed',
        steps: [],
        progress: 100
      };
    }

    return c.json({
      success: true,
      workflow: {
        id: workflowId,
        status: status?.status || 'unknown',
        steps: status?.steps || [],
        progress: status?.progress || 0
      }
    });

  } catch (error: any) {
    console.error('Workflow status error:', error);
    return c.json({ 
      error: 'Failed to get workflow status',
      details: error?.message || 'Unknown error'
    }, 500);
  }
});

/**
 * WebSocket endpoint for real-time bidirectional communication
 */
app.get('/ws', async (c) => {
  try {
    const upgradeHeader = c.req.header('Upgrade');
    
    if (upgradeHeader !== 'websocket') {
      return c.text('Expected Upgrade: websocket', 426);
    }

    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);

    if (server) {
      server.accept();

      // Handle WebSocket messages
      server.addEventListener('message', async (event) => {
        try {
          const data = JSON.parse(event.data);
          const { type, message, sessionId } = data;

          if (type === 'chat') {
            const userId = 'websocket-user'; // Get from auth
            const aiService = new AIChatService(c.env as any);
            const agentsService = new CloudflareAgentsService(c.env, aiService);

            // Stream response through WebSocket
            const stream = await agentsService.streamAIResponse(message, userId, sessionId);
            const reader = stream.getReader();

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              const text = new TextDecoder().decode(value);
              server.send(text);
            }
          }
        } catch (error: any) {
          server.send(JSON.stringify({
            type: 'error',
            message: error?.message || 'Unknown error'
          }));
        }
      });
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    });

  } catch (error: any) {
    console.error('WebSocket error:', error);
    return c.text('WebSocket connection failed', 500);
  }
});

export default app;
