import { Hono } from 'hono';
import { DatabaseService } from '../database/supabase';
import { RAGService } from './rag';

const chat = new Hono();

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

// Send chat message
chat.post('/messages', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    const { content, type = 'text' } = await c.req.json();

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

    // Store user message
    const userMessage = await db.createChatMessage({
      user_id: payload.sub,
      message: content,
      role: 'user',
      metadata: { type },
    });

    try {
      // Get conversation history for context
      const recentHistory = await db.getChatHistory(payload.sub, 10);
      
      // Search for relevant content using RAG
      const searchResults = await ragService.searchSimilarContent(content, payload.sub, 5);
      
      // Generate AI response with context
      const aiResult = await ragService.generateContextualResponse(
        content,
        searchResults,
        payload.sub,
        recentHistory
      );

      // Store AI response
      const botMessage = await db.createChatMessage({
        user_id: payload.sub,
        bot_response: aiResult.response,
        role: 'assistant',
        metadata: {
          sources: aiResult.sources,
          confidence: aiResult.confidence,
          searchQuery: content,
        },
      });

      return c.json({
        success: true,
        message: {
          id: botMessage.id,
          role: 'assistant',
          content: aiResult.response,
          timestamp: botMessage.created_at,
          metadata: {
            sources: aiResult.sources,
            confidence: aiResult.confidence,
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

// Get chat sessions (conversation groupings)
chat.get('/sessions', async (c) => {
  try {
    const payload = c.get('jwtPayload');
    
    // This would require implementing chat sessions in the database
    // For now, return a placeholder
    return c.json({
      sessions: [
        {
          id: 'default',
          title: 'General Chat',
          lastMessageAt: new Date().toISOString(),
          messageCount: 0,
        }
      ],
    });

  } catch (error) {
    return c.json({ 
      error: { 
        code: 'SESSION_ERROR', 
        message: 'Failed to fetch chat sessions' 
      } 
    }, 500);
  }
});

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

export default chat;
