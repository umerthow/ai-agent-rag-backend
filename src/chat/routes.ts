import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { DatabaseService } from '../database/supabase';
import { RAGService, SearchFilters, MultiSourceSearchOptions } from './rag';
import { ToolService } from './tools';
import { AIChatService } from './aiChatService';
import { StreamingChatService } from './streamingChatService';

const chat = new Hono();

// Enable CORS for all chat routes
chat.use('/*', cors({
  origin: ['http://localhost:5173', 'http://localhost:3000'],
  allowHeaders: ['Content-Type', 'Authorization'],
  allowMethods: ['GET', 'POST', 'OPTIONS'],
}));

// Get chat history
chat.get('/messages', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const page = parseInt(c.req.query('page') || '1');
    const limit = Math.min(parseInt(c.req.query('limit') || '50'), 100);
    const offset = (page - 1) * limit;

    const db = new DatabaseService(c.env);
    const messages = await db.getChatHistory(payload.sub, limit, offset);

    // Calculate pagination info
    const total = messages.length; // This is simplified; in production, you'd get total count
    const hasNext = messages.length === limit;
    const hasPrev = page > 1;

    return c.json({
      messages: messages.map(msg => ({
        id: msg.id,
        role: msg.role,
        content: msg.message || msg.bot_response,
        timestamp: msg.created_at,
        metadata: msg.metadata,
      })),
      pagination: {
        page,
        limit,
        total,
        hasNext,
        hasPrev,
      },
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'CHAT_ERROR', 
        message: 'Failed to fetch chat history' 
      } 
    }, 500);
  }
});

// Send chat message with enhanced AI capabilities
chat.post('/messages', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { 
      content, 
      type = 'text',
      filters,
      searchOptions 
    } = await c.req.json();

    if (!content) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Message content is required' 
        } 
      }, 400);
    }

    const db = new DatabaseService(c.env);
    const ragService = new RAGService(c.env);
    const toolService = new ToolService(c.env);

    // Store user message
    const userMessage = await db.createChatMessage({
      user_id: payload.sub,
      message: content,
      role: 'user',
      metadata: { type, filters, searchOptions },
    });

    try {
      // Get conversation history for context
      const recentHistory = await db.getChatHistory(payload.sub, 10);
      
      // Use enhanced multi-source search
      const searchResult = await ragService.multiSourceSearch(
        content,
        payload.sub,
        searchOptions as MultiSourceSearchOptions,
        filters as SearchFilters
      );
      
      // Prepare messages for OpenAI with tools
      const messages = [
        {
          role: 'system',
          content: `You are an intelligent assistant with access to the user's emails, HubSpot data, and documents. 
          You can help with email management, CRM tasks, scheduling, and information retrieval. 
          Use the available tools when the user requests actions like sending emails, creating contacts, or searching data.
          
          Current context from user's data:
          - Found ${searchResult.totalResults} relevant items
          - Source breakdown: ${JSON.stringify(searchResult.sourceBreakdown)}
          
          Relevant information:
          ${searchResult.results.map(r => `${r.source.type}: ${r.content.substring(0, 200)}...`).join('\n')}`,
        },
        ...recentHistory.slice(-5).map(msg => ({
          role: msg.role,
          content: msg.message || msg.bot_response,
        })),
        {
          role: 'user',
          content,
        },
      ];

      // Call OpenAI with function calling
      const openaiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${c.env?.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: c.env?.OPENAI_MODEL || 'gpt-4-turbo-preview',
          messages,
          tools: toolService.getAvailableTools(),
          tool_choice: 'auto',
          temperature: 0.7,
          max_tokens: 1000,
        }),
      });

      if (!openaiResponse.ok) {
        throw new Error(`OpenAI API error: ${openaiResponse.status}`);
      }

      const openaiData = await openaiResponse.json() as any;
      const assistantMessage = openaiData.choices[0]?.message;

      if (!assistantMessage) {
        throw new Error('No response from OpenAI');
      }

      let finalResponse = assistantMessage.content || '';
      let toolResults: any[] = [];

      // Handle tool calls if present
      if (assistantMessage.tool_calls) {
        const toolCallResults = await Promise.all(
          assistantMessage.tool_calls.map(async (toolCall: any) => {
            const result = await toolService.executeToolCall(toolCall, payload.sub);
            toolResults.push({
              toolCall: toolCall.function.name,
              arguments: JSON.parse(toolCall.function.arguments),
              result: result.content,
            });
            return result;
          })
        );

        // Get final response with tool results
        const followUpMessages = [
          ...messages,
          assistantMessage,
          ...toolCallResults,
        ];

        const followUpResponse = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${c.env?.OPENAI_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: c.env?.OPENAI_MODEL || 'gpt-4-turbo-preview',
            messages: followUpMessages,
            temperature: 0.7,
            max_tokens: 1000,
          }),
        });

        if (followUpResponse.ok) {
          const followUpData = await followUpResponse.json() as any;
          finalResponse = followUpData.choices[0]?.message?.content || finalResponse;
        }
      }

      // Store AI response with enhanced metadata
      const botMessage = await db.createChatMessage({
        user_id: payload.sub,
        bot_response: finalResponse,
        role: 'assistant',
        metadata: {
          sources: searchResult.results,
          sourceBreakdown: searchResult.sourceBreakdown,
          totalSources: searchResult.totalResults,
          toolsUsed: toolResults,
          searchQuery: content,
        },
      });

      return c.json({
        success: true,
        message: {
          id: botMessage.id,
          role: 'assistant',
          content: finalResponse,
          timestamp: botMessage.created_at,
          metadata: {
            sources: searchResult.results,
            sourceBreakdown: searchResult.sourceBreakdown,
            totalSources: searchResult.totalResults,
            toolsUsed: toolResults,
          },
        },
      });

    } catch (ragError) {
      console.error('RAG processing error:', ragError);
      
      // Fallback: store a simple error response
      const errorMessage = await db.createChatMessage({
        user_id: payload.sub,
        bot_response: "I'm sorry, I'm having trouble processing your request right now. Please try again.",
        role: 'assistant',
        metadata: { error: true },
      });

      return c.json({
        success: true,
        message: {
          id: errorMessage.id,
          role: 'assistant',
          content: "I'm sorry, I'm having trouble processing your request right now. Please try again.",
          timestamp: errorMessage.created_at,
          metadata: { error: true },
        },
      });
    }

  } catch (error) {
    console.error('Chat message error:', error);
    return c.json({ 
      error: { 
        code: 'CHAT_ERROR', 
        message: 'Failed to process chat message' 
      } 
    }, 500);
  }
});

// Note: Real sessions endpoint is implemented below

// Create new chat session
chat.post('/sessions', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { title } = await c.req.json();

    // This would create a new chat session
    // For now, return a placeholder
    return c.json({
      success: true,
      session: {
        id: `session_${Date.now()}`,
        title: title || 'New Chat',
        lastMessageAt: new Date().toISOString(),
        messageCount: 0,
      },
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'SESSION_ERROR', 
        message: 'Failed to create chat session' 
      } 
    }, 500);
  }
});

// Delete chat session
chat.delete('/sessions/:sessionId', async (c) => {
  try {
    const sessionId = c.req.param('sessionId');
    const payload = c.get('jwtPayload');

    // This would delete a chat session and its messages
    // For now, return success
    return c.json({
      success: true,
      message: 'Chat session deleted successfully',
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'SESSION_ERROR', 
        message: 'Failed to delete chat session' 
      } 
    }, 500);
  }
});

// Advanced multi-source search endpoint
chat.post('/search', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { 
      query, 
      filters, 
      searchOptions,
      limit = 10 
    } = await c.req.json();

    if (!query) {
      return c.json({ 
        error: { 
          code: 'INVALID_REQUEST', 
          message: 'Search query is required' 
        } 
      }, 400);
    }

    const ragService = new RAGService(c.env);
    
    const searchResult = await ragService.multiSourceSearch(
      query,
      payload.sub,
      searchOptions as MultiSourceSearchOptions,
      filters as SearchFilters
    );

    return c.json({
      success: true,
      query,
      results: searchResult.results,
      sourceBreakdown: searchResult.sourceBreakdown,
      totalResults: searchResult.totalResults,
      applied_filters: filters,
      search_options: searchOptions,
    });

  } catch (error) {
    console.error('Search error:', error);
    return c.json({ 
      error: { 
        code: 'SEARCH_ERROR', 
        message: 'Failed to perform search' 
      } 
    }, 500);
  }
});

// Get available search sources and filters
chat.get('/search/sources', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const db = new DatabaseService(c.env);

    // Get counts by source type for the user
    const supabase = db.getClient();
    
    const { data: sourceCounts } = await supabase
      .from('documents')
      .select('source_type')
      .eq('user_id', payload.sub);

    const sourceBreakdown = (sourceCounts || []).reduce((acc: any, doc: any) => {
      acc[doc.source_type] = (acc[doc.source_type] || 0) + 1;
      return acc;
    }, {});

    return c.json({
      success: true,
      available_sources: {
        email: sourceBreakdown.email || 0,
        hubspot: sourceBreakdown.hubspot || 0,
        document: sourceBreakdown.document || 0,
      },
      filter_options: {
        sources: ['email', 'hubspot', 'document'],
        hubspot_types: ['contact', 'deal', 'activity', 'note'],
        date_range: {
          available: true,
          format: 'YYYY-MM-DD',
        },
        email_filters: {
          from: true,
          to: true,
          has_attachments: true,
        },
        hubspot_filters: {
          company: true,
          stage: true,
          min_amount: true,
        },
      },
      search_options: {
        email_weight: { min: 0, max: 2, default: 1.0 },
        hubspot_weight: { min: 0, max: 2, default: 1.0 },
        document_weight: { min: 0, max: 2, default: 0.8 },
        semantic_boost: { min: 0, max: 0.5, default: 0.1 },
        keyword_boost: { min: 0, max: 0.5, default: 0.2 },
        recency_boost: { min: 0, max: 0.5, default: 0.1 },
      },
    });

  } catch (error) {
    console.error('Sources error:', error);
    return c.json({ 
      error: { 
        code: 'SOURCES_ERROR', 
        message: 'Failed to get search sources' 
      } 
    }, 500);
  }
});

// Streaming AI Chat endpoint with real-time status updates
chat.post('/ai-chat/stream', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { message, sessionId } = await c.req.json();

    if (!message || typeof message !== 'string') {
      return c.json({
        error: { 
          code: 'INVALID_MESSAGE', 
          message: 'Message is required and must be a string' 
        }
      }, 400);
    }

    console.log('🚀 STREAMING CHAT REQUEST:', {
      userId: payload.sub.substring(0, 8) + '...',
      message: message.substring(0, 100) + '...',
      sessionId: sessionId || 'NO_SESSION'
    });

    const streamingService = new StreamingChatService(c.env as any);
    const stream = await streamingService.createStream(
      message,
      payload.sub,
      sessionId
    );

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
      }
    });

  } catch (error) {
    console.error('Streaming chat error:', error);
    
    // Return error as SSE event
    const errorEvent = `data: ${JSON.stringify({
      type: 'error',
      content: `❌ Error: ${error instanceof Error ? error.message : 'Unknown error'}`,
      timestamp: new Date().toISOString()
    })}\n\n`;
    
    return new Response(errorEvent, {
      status: 500,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      }
    });
  }
});

// AI Chat endpoint with function calling and memory
chat.post('/ai-chat', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { message, sessionId } = await c.req.json();

    if (!message || typeof message !== 'string') {
      return c.json({
        error: { 
          code: 'INVALID_MESSAGE', 
          message: 'Message is required and must be a string' 
        }
      }, 400);
    }

    // Initialize AI Chat service
    const aiChatService = new AIChatService(c.env as any);
    
    // Process the chat with AI, RAG, and tool calling
    const result = await aiChatService.chat(
      message,
      payload.sub,
      sessionId
    );

    return c.json({
      response: result.response,
      sources: result.sources,
      suggestedActions: result.suggestedActions,
      tasksCreated: result.tasksCreated,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error('AI Chat error:', error);
    return c.json({ 
      error: { 
        code: 'AI_CHAT_ERROR', 
        message: 'Failed to process AI chat request' 
      } 
    }, 500);
  }
});

// Create or get chat session
chat.post('/session', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { title } = await c.req.json();

    const db = new DatabaseService(c.env);
    
    // Create a new chat session
    const sessionId = crypto.randomUUID();
    const session = {
      id: sessionId,
      user_id: payload.sub,
      title: title || 'New Conversation',
      last_message_at: new Date().toISOString(),
      created_at: new Date().toISOString()
    };

    // Note: You'll need to create a chat_sessions table or store in existing table
    // For now, just return the session info
    
    return c.json({
      session: {
        id: sessionId,
        title: session.title,
        createdAt: session.created_at
      }
    });

  } catch (error) {
    console.error('Session creation error:', error);
    return c.json({ 
      error: { 
        code: 'SESSION_ERROR', 
        message: 'Failed to create chat session' 
      } 
    }, 500);
  }
});

// Get active tasks
chat.get('/tasks', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const status = c.req.query('status') || 'all';

    const db = new DatabaseService(c.env);
    
    // Get user's tasks
    const tasks = await db.getUserTasks(payload.sub);
    
    // Filter by status if specified
    const filteredTasks = status === 'all' 
      ? tasks 
      : tasks.filter(task => task.status === status);

    return c.json({
      tasks: filteredTasks.map(task => ({
        id: task.id,
        title: task.title,
        description: task.description,
        status: task.status,
        createdAt: task.created_at,
        updatedAt: task.updated_at,
        result: task.result
      }))
    });

  } catch (error) {
    console.error('Tasks error:', error);
    return c.json({ 
      error: { 
        code: 'TASKS_ERROR', 
        message: 'Failed to fetch tasks' 
      } 
    }, 500);
  }
});

// Get chat sessions
chat.get('/sessions', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const db = new DatabaseService(c.env);
    
    const sessions = await db.getChatSessions(payload.sub);

    return c.json({
      success: true,
      sessions: sessions.map(session => ({
        id: session.id,
        title: session.title || 'Untitled Chat',
        lastMessageAt: session.last_message_at,
        createdAt: session.created_at
      }))
    });

  } catch (error) {
    console.error('Sessions error:', error);
    return c.json({ 
      error: { 
        code: 'SESSIONS_ERROR', 
        message: 'Failed to fetch chat sessions' 
      } 
    }, 500);
  }
});

// Get messages for a specific session
chat.get('/sessions/:sessionId/messages', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const sessionId = c.req.param('sessionId');
    const db = new DatabaseService(c.env);

    const messages = await db.getSessionMessages(sessionId, payload.sub);

    return c.json({
      success: true,
      messages: messages.map(msg => ({
        id: msg.id,
        role: msg.role,
        content: msg.message || msg.bot_response,
        timestamp: msg.created_at,
        metadata: msg.metadata,
      }))
    });

  } catch (error) {
    console.error('Session messages error:', error);
    return c.json({ 
      error: { 
        code: 'SESSION_MESSAGES_ERROR', 
        message: 'Failed to fetch session messages' 
      } 
    }, 500);
  }
});

export default chat;
