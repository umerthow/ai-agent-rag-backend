import { DatabaseService } from '../database/supabase';

export interface SearchResult {
  id: string;
  content: string;
  metadata: any;
  similarity: number;
  source: {
    type: 'email' | 'calendar' | 'hubspot' | 'document';
    subtype?: 'contact' | 'deal' | 'activity' | 'note';
    id: string;
    title?: string;
    from?: string;
    to?: string;
    date?: string;
    url?: string;
    company?: string;
    amount?: string;
    stage?: string;
  };
}

export interface SearchFilters {
  sources?: ('email' | 'hubspot' | 'document')[];
  hubspotTypes?: ('contact' | 'deal' | 'activity' | 'note')[];
  dateRange?: {
    start: string;
    end: string;
  };
  minSimilarity?: number;
  keywords?: string[];
  emailFilter?: {
    from?: string;
    to?: string;
    hasAttachments?: boolean;
  };
  hubspotFilter?: {
    company?: string;
    stage?: string;
    minAmount?: number;
  };
}

export interface MultiSourceSearchOptions {
  emailWeight?: number;
  hubspotWeight?: number;
  documentWeight?: number;
  semanticBoost?: number;
  keywordBoost?: number;
  recencyBoost?: number;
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

  /**
   * Build metadata filter for database query based on search filters
   */
  private buildMetadataFilter(filters?: SearchFilters): any {
    if (!filters) return null;

    const metadataFilter: any = {};

    // Filter by source types
    if (filters.sources && filters.sources.length > 0) {
      if (filters.sources.length === 1) {
        metadataFilter.source_type = filters.sources[0];
      } else {
        // For multiple sources, we'll handle this in post-processing
        // since JSONB @> operator works with exact matches
      }
    }

    // Filter by HubSpot types
    if (filters.hubspotTypes && filters.hubspotTypes.length > 0) {
      if (filters.hubspotTypes.length === 1) {
        metadataFilter.object_type = filters.hubspotTypes[0];
      }
    }

    // Filter by email sender
    if (filters.emailFilter?.from) {
      metadataFilter.from = filters.emailFilter.from;
    }

    // Filter by email recipient
    if (filters.emailFilter?.to) {
      metadataFilter.to = filters.emailFilter.to;
    }

    // Filter by HubSpot company
    if (filters.hubspotFilter?.company) {
      metadataFilter.company = filters.hubspotFilter.company;
    }

    // Filter by HubSpot stage
    if (filters.hubspotFilter?.stage) {
      metadataFilter.stage = filters.hubspotFilter.stage;
    }

    // Return null if no filters were applied
    return Object.keys(metadataFilter).length > 0 ? metadataFilter : null;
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
      
      // Build metadata filter for database query
      const metadataFilter = this.buildMetadataFilter(filters);
      
      // Search for similar documents with metadata filtering
      const threshold = filters?.minSimilarity || 0.3; // Lowered from 0.7 to 0.3 for better results
      const rawResults = await db.searchSimilarDocuments(
        queryEmbedding,
        userId,
        threshold,
        limit * 2, // Get more results for better filtering
        metadataFilter
      );

            console.log('rawResults', rawResults);

      // Transform results to include proper source information
      const results: SearchResult[] = rawResults.map(result => ({
        id: result.id,
        content: result.content,
        metadata: result.metadata,
        similarity: result.similarity,
        source: this.transformSource(result),
      }));

      console.log(results);

      // Apply filters and enhance relevance scoring
      let filteredResults = this.applyAdvancedFilters(results, filters);
      
      // Apply relevance boosting
      filteredResults = this.applyRelevanceBoosts(filteredResults, query, filters);

      // Sort by enhanced similarity score and return top results
      return filteredResults
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, limit);
    } catch (error) {
      console.error('Error searching similar content:', error);
      throw error;
    }
  }

  async multiSourceSearch(
    query: string,
    userId: string,
    options: MultiSourceSearchOptions = {},
    filters?: SearchFilters
  ): Promise<{
    results: SearchResult[];
    sourceBreakdown: Record<string, number>;
    totalResults: number;
  }> {
    try {
      const {
        emailWeight = 1.0,
        hubspotWeight = 1.0,
        documentWeight = 0.8,
        semanticBoost = 0.1,
        keywordBoost = 0.2,
        recencyBoost = 0.1,
      } = options;

      // Search across all sources
      const allResults = await this.searchSimilarContent(query, userId, 20, filters);

      console.log('allresu;t', allResults);
      // Apply source-specific weights
      const weightedResults = allResults.map(result => {
        let weight = 1.0;
        switch (result.source.type) {
          case 'email':
            weight = emailWeight;
            break;
          case 'hubspot':
            weight = hubspotWeight;
            break;
          case 'document':
            weight = documentWeight;
            break;
        }

        // Apply semantic boost for high similarity
        if (result.similarity > 0.85) {
          weight += semanticBoost;
        }

        // Apply keyword boost if query keywords found in content
        if (filters?.keywords) {
          const keywordCount = filters.keywords.filter(keyword =>
            result.content.toLowerCase().includes(keyword.toLowerCase())
          ).length;
          weight += (keywordCount / filters.keywords.length) * keywordBoost;
        }

        // Apply recency boost for recent content
        if (result.source.date) {
          const daysSinceCreated = (Date.now() - new Date(result.source.date).getTime()) / (1000 * 60 * 60 * 24);
          if (daysSinceCreated < 30) {
            weight += recencyBoost * (1 - daysSinceCreated / 30);
          }
        }

        return {
          ...result,
          similarity: result.similarity * weight,
        };
      });

      // Calculate source breakdown
      const sourceBreakdown = weightedResults.reduce((acc, result) => {
        acc[result.source.type] = (acc[result.source.type] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      return {
        results: weightedResults.sort((a, b) => b.similarity - a.similarity).slice(0, 10),
        sourceBreakdown,
        totalResults: allResults.length,
      };
    } catch (error) {
      console.error('Error in multi-source search:', error);
      throw error;
    }
  }

  private applyAdvancedFilters(results: SearchResult[], filters?: SearchFilters): SearchResult[] {
    let filteredResults = results;

    // Source type filter
    if (filters?.sources) {
      filteredResults = filteredResults.filter(result => 
        filters.sources!.includes(result.source.type as any)
      );
    }

    // HubSpot subtype filter
    if (filters?.hubspotTypes) {
      filteredResults = filteredResults.filter(result => 
        result.source.type !== 'hubspot' || 
        (result.source.subtype && filters.hubspotTypes!.includes(result.source.subtype))
      );
    }

    // Date range filter
    if (filters?.dateRange) {
      filteredResults = filteredResults.filter(result => {
        if (!result.source.date) return false;
        const resultDate = new Date(result.source.date);
        const startDate = new Date(filters.dateRange!.start);
        const endDate = new Date(filters.dateRange!.end);
        return resultDate >= startDate && resultDate <= endDate;
      });
    }

    // Email-specific filters
    if (filters?.emailFilter && filters.sources?.includes('email')) {
      filteredResults = filteredResults.filter(result => {
        if (result.source.type !== 'email') return true;
        
        const emailFilter = filters.emailFilter!;
        if (emailFilter.from && !result.source.from?.includes(emailFilter.from)) return false;
        if (emailFilter.to && !result.source.to?.includes(emailFilter.to)) return false;
        if (emailFilter.hasAttachments && !result.metadata?.attachments?.length) return false;
        
        return true;
      });
    }

    // HubSpot-specific filters
    if (filters?.hubspotFilter && filters.sources?.includes('hubspot')) {
      filteredResults = filteredResults.filter(result => {
        if (result.source.type !== 'hubspot') return true;
        
        const hubspotFilter = filters.hubspotFilter!;
        if (hubspotFilter.company && !result.source.company?.includes(hubspotFilter.company)) return false;
        if (hubspotFilter.stage && result.source.stage !== hubspotFilter.stage) return false;
        if (hubspotFilter.minAmount && result.source.amount) {
          const amount = parseFloat(result.source.amount.replace(/[^0-9.-]+/g, ''));
          if (amount < hubspotFilter.minAmount) return false;
        }
        
        return true;
      });
    }

    return filteredResults;
  }

  private applyRelevanceBoosts(results: SearchResult[], query: string, filters?: SearchFilters): SearchResult[] {
    const queryWords = query.toLowerCase().split(/\s+/);
    
    return results.map(result => {
      let boost = 0;

      // Boost for exact query matches in title/subject
      if (result.source.title && queryWords.some(word => 
        result.source.title!.toLowerCase().includes(word)
      )) {
        boost += 0.1;
      }

      // Boost for matches in sender/company names
      if (result.source.from && queryWords.some(word => 
        result.source.from!.toLowerCase().includes(word)
      )) {
        boost += 0.05;
      }

      if (result.source.company && queryWords.some(word => 
        result.source.company!.toLowerCase().includes(word)
      )) {
        boost += 0.05;
      }

      // Boost for keyword matches
      if (filters?.keywords) {
        const keywordMatches = filters.keywords.filter(keyword =>
          result.content.toLowerCase().includes(keyword.toLowerCase())
        ).length;
        boost += (keywordMatches / filters.keywords.length) * 0.15;
      }

      return {
        ...result,
        similarity: Math.min(1.0, result.similarity + boost),
      };
    });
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
          title: metadata.subject || 'No Subject',
          from: metadata.from,
          to: metadata.to,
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
          subtype: metadata.type, // 'contact', 'deal', 'activity', 'note'
          id: result.source_id,
          title: metadata.name || metadata.dealname || metadata.title,
          company: metadata.company,
          amount: metadata.amount,
          stage: metadata.stage || metadata.dealstage,
          date: metadata.createdate || metadata.lastmodifieddate || metadata.closedate,
        };
      default:
        return {
          type: 'document',
          id: result.source_id || result.id,
          title: metadata.title || 'Untitled Document',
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
