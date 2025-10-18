import { DatabaseService } from '../database/supabase';

export interface SearchResult {
  id: string;
  content: string;
  metadata: any;
  similarity: number;
  source: {
    type: 'email' | 'calendar' | 'hubspot' | 'document';
    id: string;
    title?: string;
    from?: string;
    date?: string;
    url?: string;
  };
}

export interface SearchFilters {
  sources?: string[];
  dateRange?: {
    start: string;
    end: string;
  };
  minSimilarity?: number;
}

export class RAGService {
  private env: any;
  private openaiApiKey: string;

  constructor(env: any) {
    this.env = env;
    this.openaiApiKey = env.OPENAI_API_KEY;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    try {
      const response = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.openaiApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.env.EMBEDDING_MODEL || 'text-embedding-3-small',
          input: text.substring(0, 8000), // Limit input length
        }),
      });

      if (!response.ok) {
        throw new Error(`OpenAI API error: ${response.status}`);
      }

      const data = await response.json() as {
        data: Array<{ embedding: number[] }>;
      };
      
      if (!data.data || data.data.length === 0) {
        throw new Error('No embedding data received from OpenAI');
      }
      
      const embedding = data.data[0]?.embedding;
      if (!embedding) {
        throw new Error('Invalid embedding data received from OpenAI');
      }
      
      return embedding;
    } catch (error) {
      console.error('Error generating embedding:', error);
      throw error;
    }
  }

  async searchSimilarContent(
    query: string,
    userId: string,
    limit: number = 5,
    filters?: SearchFilters
  ): Promise<SearchResult[]> {
    try {
      // Generate embedding for the query
      const queryEmbedding = await this.generateEmbedding(query);
      
      const db = new DatabaseService(this.env);
      
      // Search for similar documents
      const threshold = filters?.minSimilarity || 0.7;
      const rawResults = await db.searchSimilarDocuments(
        queryEmbedding,
        userId,
        threshold,
        limit
      );

      // Transform results to include proper source information
      const results: SearchResult[] = rawResults.map(result => ({
        id: result.id,
        content: result.content,
        metadata: result.metadata,
        similarity: result.similarity,
        source: this.transformSource(result),
      }));

      // Apply additional filters
      let filteredResults = results;

      if (filters?.sources) {
        filteredResults = filteredResults.filter(result => 
          filters.sources!.includes(result.source.type)
        );
      }

      if (filters?.dateRange) {
        filteredResults = filteredResults.filter(result => {
          if (!result.source.date) return false;
          const resultDate = new Date(result.source.date);
          const startDate = new Date(filters.dateRange!.start);
          const endDate = new Date(filters.dateRange!.end);
          return resultDate >= startDate && resultDate <= endDate;
        });
      }

      return filteredResults;
    } catch (error) {
      console.error('Error searching similar content:', error);
      throw error;
    }
  }

  async generateContextualResponse(
    query: string,
    context: SearchResult[],
    userId: string,
    conversationHistory?: any[]
  ): Promise<{
    response: string;
    sources: SearchResult[];
    confidence: number;
  }> {
    try {
      // Prepare context from search results
      const contextText = context
        .map(result => `Source: ${result.source.type}\nContent: ${result.content}`)
        .join('\n\n');

      // Prepare conversation history
      const historyText = conversationHistory
        ? conversationHistory
            .slice(-5) // Last 5 messages for context
            .map(msg => `${msg.role}: ${msg.content}`)
            .join('\n')
        : '';

      const systemPrompt = `You are an AI financial advisor assistant. Use the provided context to answer questions about the user's financial data, emails, calendar events, and contacts. Be helpful, accurate, and cite your sources.

Context:
${contextText}

Previous conversation:
${historyText}`;

      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.openaiApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.env.CHAT_MODEL || 'gpt-4-turbo-preview',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: query }
          ],
          temperature: 0.7,
          max_tokens: 1000,
        }),
      });

      if (!response.ok) {
        throw new Error(`OpenAI Chat API error: ${response.status}`);
      }

      const data = await response.json() as {
        choices: Array<{
          message: {
            content: string | null;
          };
        }>;
      };
      
      const aiResponse = data.choices?.[0]?.message?.content;
      if (!aiResponse) {
        throw new Error('No response content received from OpenAI');
      }

      // Calculate confidence based on context relevance
      const avgSimilarity = context.length > 0 
        ? context.reduce((sum, result) => sum + result.similarity, 0) / context.length
        : 0;

      return {
        response: aiResponse,
        sources: context,
        confidence: avgSimilarity,
      };
    } catch (error) {
      console.error('Error generating contextual response:', error);
      throw error;
    }
  }

  private transformSource(result: any): SearchResult['source'] {
    const metadata = result.metadata || {};
    
    switch (result.source_type) {
      case 'email':
        return {
          type: 'email',
          id: result.source_id,
          title: metadata.subject,
          from: metadata.from,
          date: metadata.date,
        };
      case 'calendar':
        return {
          type: 'calendar',
          id: result.source_id,
          title: metadata.summary,
          date: metadata.start?.dateTime || metadata.start?.date,
        };
      case 'hubspot':
        return {
          type: 'hubspot',
          id: result.source_id,
          title: metadata.title || metadata.name,
          date: metadata.createdate || metadata.lastmodifieddate,
        };
      default:
        return {
          type: 'document',
          id: result.source_id || result.id,
          title: metadata.title,
          date: metadata.created_at,
        };
    }
  }
}

// Standalone function for use in routes
export async function searchSimilarContent(
  query: string,
  userId: string,
  limit: number = 5,
  filters?: SearchFilters
): Promise<SearchResult[]> {
  // This would need access to env, typically passed via context
  // For now, it's a placeholder
  throw new Error('Use RAGService class instead');
}
