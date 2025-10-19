import { createClient, SupabaseClient } from '@supabase/supabase-js';

// Database types
export interface User {
  id: string;
  email: string;
  name?: string;
  picture?: string;
  google_connected: boolean;
  hubspot_connected: boolean;
  preferences: any;
  last_login?: string;
  created_at: string;
  updated_at: string;
}

export interface OAuthCredentials {
  id: string;
  user_id: string;
  provider: 'google' | 'hubspot';
  access_token: string; // encrypted
  refresh_token: string; // encrypted
  token_expiry?: string;
  scopes: string[];
  provider_data?: any;
  created_at: string;
  updated_at: string;
}

export interface ChatSession {
  id: string;
  user_id: string;
  title?: string;
  last_message_at?: string;
  created_at: string;
}

export interface ChatMessage {
  id: string;
  user_id: string;
  session_id?: string;
  message?: string;
  bot_response?: string;
  role: 'user' | 'assistant' | 'system';
  metadata?: any;
  created_at: string;
}

export interface Task {
  id: string;
  user_id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  result?: any;
  created_at: string;
  updated_at: string;
  completed_at?: string;
}

export interface EmailMetadata {
  email_id: string;
  user_id: string;
  thread_id?: string;
  email_from?: string;
  email_to?: string;
  email_cc?: string;
  date: string;
  email_subject?: string;
  email_text?: string;
  attachments?: string[];
  processed: boolean;
  created_at?: string;
}

export interface Document {
  id: string;
  content?: string;
  metadata?: any;
  embedding?: number[];
  user_id?: string;
  source_type?: string;
  source_id?: string;
  created_at: string;
}

// Database connection
let supabaseClient: SupabaseClient | null = null;

export const getSupabaseClient = (env: any): SupabaseClient => {
  if (!supabaseClient) {
    const supabaseUrl = env.SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Missing Supabase configuration');
    }

    supabaseClient = createClient(supabaseUrl, supabaseKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: {
        headers: {
          'Connection': 'keep-alive',
        },
      },
    });
  }

  return supabaseClient;
};

// Database utilities
export class DatabaseService {
  private supabase: SupabaseClient;

  constructor(env: any) {
    this.supabase = getSupabaseClient(env);
  }

  // Getter for Supabase client
  getClient(): SupabaseClient {
    return this.supabase;
  }

  // User operations
  async createUser(userData: Partial<User>): Promise<User> {
    const { data, error } = await this.supabase
      .from('users')
      .insert(userData)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getUserById(userId: string): Promise<User | null> {
    const { data, error } = await this.supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    return data;
  }

  async getUserByEmail(email: string): Promise<User | null> {
    const { data, error } = await this.supabase
      .from('users')
      .select('*')
      .eq('email', email)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    return data;
  }

  async updateUser(userId: string, updates: Partial<User>): Promise<User> {
    const { data, error } = await this.supabase
      .from('users')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', userId)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  // OAuth credentials operations
  async storeOAuthCredentials(credentials: Partial<OAuthCredentials>): Promise<OAuthCredentials> {
    const { data, error } = await this.supabase
      .from('oauth_credentials')
      .upsert(credentials, { onConflict: 'user_id,provider' })
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getOAuthCredentials(userId: string, provider: 'google' | 'hubspot'): Promise<OAuthCredentials | null> {
    const { data, error } = await this.supabase
      .from('oauth_credentials')
      .select('*')
      .eq('user_id', userId)
      .eq('provider', provider)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    return data;
  }

  async deleteOAuthCredentials(userId: string, provider: 'google' | 'hubspot'): Promise<void> {
    const { error } = await this.supabase
      .from('oauth_credentials')
      .delete()
      .eq('user_id', userId)
      .eq('provider', provider);

    if (error) throw error;
  }

  // Chat operations
  async createChatSession(session: Partial<ChatSession>): Promise<ChatSession> {
    const { data, error } = await this.supabase
      .from('chat_sessions')
      .insert(session)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getChatSession(sessionId: string): Promise<ChatSession | null> {
    const { data, error } = await this.supabase
      .from('chat_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    return data;
  }

  async updateChatSession(sessionId: string, updates: Partial<ChatSession>): Promise<ChatSession> {
    const { data, error } = await this.supabase
      .from('chat_sessions')
      .update({ ...updates, last_message_at: new Date().toISOString() })
      .eq('id', sessionId)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async createChatMessage(message: Partial<ChatMessage>): Promise<ChatMessage> {
    const { data, error } = await this.supabase
      .from('chats')
      .insert(message)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getChatHistory(userId: string, limit = 50, offset = 0): Promise<ChatMessage[]> {
    const { data, error } = await this.supabase
      .from('chats')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) throw error;
    return data || [];
  }

  async getChatSessions(userId: string): Promise<ChatSession[]> {
    const { data, error } = await this.supabase
      .from('chat_sessions')
      .select('*')
      .eq('user_id', userId)
      .order('last_message_at', { ascending: false });

    if (error) throw error;
    return data || [];
  }

  async getSessionMessages(sessionId: string, userId: string): Promise<ChatMessage[]> {
    const { data, error } = await this.supabase
      .from('chats')
      .select('*')
      .eq('session_id', sessionId)
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return data || [];
  }

  // Task operations
  async createTask(task: Partial<Task>): Promise<Task> {
    const { data, error } = await this.supabase
      .from('tasks')
      .insert(task)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getTask(taskId: string): Promise<Task | null> {
    const { data, error } = await this.supabase
      .from('tasks')
      .select('*')
      .eq('id', taskId)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    return data;
  }

  async updateTask(taskId: string, updates: Partial<Task>): Promise<Task> {
    const { data, error } = await this.supabase
      .from('tasks')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', taskId)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getUserTasks(userId: string, status?: string): Promise<Task[]> {
    let query = this.supabase
      .from('tasks')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (status) {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  // Document operations for RAG
  async searchSimilarDocuments(
    embedding: number[], 
    userId: string, 
    threshold = 0.3, // Lowered from 0.8 to 0.3 for better results
    limit = 5,
    filter: any = null
  ): Promise<any[]> {
    console.log('Search params:', {
      userId,
      threshold,
      limit,
      filter,
      embeddingLength: embedding?.length
    });

    try {
      // Use the enhanced match_documents function that handles both user filtering and metadata filtering
      const { data, error } = await this.supabase
        .rpc('match_documents', {
          query_embedding: embedding,
          user_id: userId,
          match_threshold: threshold,
          match_count: limit,
          filter: filter  // Can be null, function handles it
        });

      if (error) {
        console.error('Search error:', error);
        throw error;
      }
      
      console.log('Search results:', {
        count: data?.length || 0,
        threshold,
        results: data?.map((r: any) => ({
          id: r.id,
          similarity: r.similarity,
          source_type: r.source_type,
          contentPreview: r.content?.substring(0, 100)
        }))
      });
      
      return data || [];
    } catch (error) {
      console.error('searchSimilarDocuments error:', error);
      throw error;
    }
  }

  async storeDocument(document: Partial<Document>): Promise<Document> {
    const { data, error } = await this.supabase
      .from('documents')
      .insert(document)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  // OAuth Credentials Management
  async updateOAuthCredentials(
    userId: string, 
    provider: 'google' | 'hubspot', 
    updates: Partial<OAuthCredentials>
  ): Promise<OAuthCredentials> {
    const { data, error } = await this.supabase
      .from('oauth_credentials')
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('provider', provider)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  // Email Metadata Management
  async storeEmailMetadata(metadata: EmailMetadata): Promise<EmailMetadata> {
    const { data, error } = await this.supabase
      .from('emails_metadata')
      .upsert(metadata, { 
        onConflict: 'email_id',
        ignoreDuplicates: false 
      })
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async getEmailMetadata(userId: string, limit: number = 100): Promise<EmailMetadata[]> {
    const { data, error } = await this.supabase
      .from('emails_metadata')
      .select('*')
      .eq('user_id', userId)
      .order('date', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return data || [];
  }

  async markEmailAsProcessed(emailId: string): Promise<void> {
    const { error } = await this.supabase
      .from('emails_metadata')
      .update({ processed: true })
      .eq('email_id', emailId);

    if (error) throw error;
  }

  async getUnprocessedEmails(userId: string): Promise<EmailMetadata[]> {
    const { data, error } = await this.supabase
      .from('emails_metadata')
      .select('*')
      .eq('user_id', userId)
      .eq('processed', false)
      .order('date', { ascending: false });

    if (error) throw error;
    return data || [];
  }
}
