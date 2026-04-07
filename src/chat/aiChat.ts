import { ChatOpenAI } from '@langchain/openai';
import { ConversationChain } from 'langchain/chains';
import { BufferMemory } from 'langchain/memory';
import { PromptTemplate } from '@langchain/core/prompts';
import { DatabaseService } from '../database/supabase';
import { RAGService } from './rag';
import { Env } from '../types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  sources?: Array<{
    id: string;
    type: 'email' | 'hubspot' | 'document';
    title: string;
    snippet: string;
    similarity: number;
    metadata?: any;
  }>;
  timestamp: string;
  sessionId?: string;
}

export interface ChatSession {
  id: string;
  userId: string;
  title: string;
  lastMessageAt: string;
  messageCount: number;
}

export interface ChatResponse {
  message: ChatMessage;
  sources: Array<{
    id: string;
    type: string;
    title: string;
    snippet: string;
    similarity: number;
  }>;
  suggestedActions?: Array<{
    type: 'create_task' | 'send_email' | 'schedule_meeting' | 'add_contact';
    description: string;
    data: any;
  }>;
}

export class AIChatService {
  private model: ChatOpenAI;
  private memory: BufferMemory;
  private ragService: RAGService;
  private db: DatabaseService;

  constructor(private env: Env) {
    // Initialize OpenAI with LangChain
    this.model = new ChatOpenAI({
      modelName: 'gpt-4-turbo-preview',
      temperature: 0.7,
      maxTokens: 2000,
      openAIApiKey: env.OPENAI_API_KEY,
    });

    // Initialize RAG service for context retrieval
    this.ragService = new RAGService(env);
    this.db = new DatabaseService(env);

    // Initialize conversation memory
    this.memory = new BufferMemory({
      returnMessages: true,
      memoryKey: 'chat_history',
      inputKey: 'human_input',
      outputKey: 'response',
    });
  }
}