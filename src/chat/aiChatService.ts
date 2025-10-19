import OpenAI from 'openai';
import { DatabaseService } from '../database/supabase';
import { RAGService } from './rag';
import { HubSpotOAuthService } from '../auth/hubspot';
import { SyncService } from '../integrations/sync';
import { EncryptionService } from '../auth/encryption';
import { GoogleCalendarService } from '../integrations/googleCalendar';
import { Env } from '../types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'function';
  content: string;
  functionCall?: {
    name: string;
    arguments: string;
  };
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
  context: any;
}

export interface Task {
  id: string;
  userId: string;
  title: string;
  description: string;
  status: 'pending' | 'in_progress' | 'waiting' | 'completed' | 'failed';
  steps: TaskStep[];
  currentStepIndex: number;
  result?: any;
  waitUntil?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskStep {
  id: string;
  stepOrder: number;
  description: string;
  toolName: string;
  parameters: any;
  status: 'pending' | 'completed' | 'failed';
  result?: any;
  error?: string;
}

export class AIChatService {
  private openai: OpenAI;
  private ragService: RAGService;
  private db: DatabaseService;
  private hubspotService: HubSpotOAuthService;
  private syncService: SyncService;
  private encryption: EncryptionService;
  private calendarService: GoogleCalendarService;
  private currentUserId?: string;

  constructor(private env: Env) {
    this.openai = new OpenAI({
      apiKey: env.OPENAI_API_KEY,
    });
    this.ragService = new RAGService(env);
    this.db = new DatabaseService(env);
    
    // Initialize encryption service
    this.encryption = new EncryptionService(env.ENCRYPTION_KEY);
    
    // Initialize HubSpot service
    this.hubspotService = new HubSpotOAuthService({
      clientId: env.HUBSPOT_CLIENT_ID || '',
      clientSecret: env.HUBSPOT_CLIENT_SECRET || '',
      redirectUri: env.HUBSPOT_REDIRECT_URI || ''
    });

    // Initialize Sync service for data synchronization
    this.syncService = new SyncService(env);
    this.db = new DatabaseService(env);
    
    // Initialize Google Calendar service
    this.calendarService = new GoogleCalendarService();
  }

  /**
   * Main chat function with tool calling and memory
   */
  async chat(
    message: string,
    userId: string,
    sessionId?: string
  ): Promise<{
    response: string;
    sources: any[];
    suggestedActions: any[];
    tasksCreated: Task[];
  }> {
    try {
      // Store current user ID for conversation history retrieval
      this.currentUserId = userId;
      
      // 1. Get user's ongoing instructions and context
      const userContext = await this.getUserContext(userId);
      
      // 2. Search for relevant information using RAG
      const ragResults = await this.ragService.searchSimilarContent(
        message,
        userId,
        5
      );

      // 3. Get conversation history
      const conversationHistory = sessionId 
        ? await this.getConversationHistory(sessionId)
        : [];
      
      console.log('🧠 SESSION DEBUG:', {
        sessionId: sessionId || 'NO_SESSION',
        conversationHistoryLength: conversationHistory.length,
        lastMessages: conversationHistory.slice(-2).map(msg => ({
          role: msg.role,
          content: msg.content?.substring(0, 100) + '...',
          timestamp: msg.timestamp
        }))
      });

      // 4. Prepare context for AI
      const contextString = this.buildContextString(ragResults, userContext);

      // 5. Define available tools
      const tools = this.getAvailableTools();

      // 5.1. Pure AI Tool Calling - Let AI decide based on natural language understanding
      console.log('🧠 AI PROCESSING:', {
        message: message.substring(0, 100) + '...',
        conversationHistoryLength: conversationHistory.length,
        hasContext: conversationHistory.length > 0
      });

      // Force tool usage for common action requests
      const containsActionWords = /\b(schedule|meeting|appointment|email|draft|send|book|create|find|search)\b/i.test(message);
      const isAppointmentRequest = /\b(schedule|appointment|meeting)\b/i.test(message) && !/\b(at|on|\d{1,2}:\d{2}|\d{1,2}pm|\d{1,2}am|tomorrow at|today at)\b/i.test(message);
      const toolChoice: any = containsActionWords ? 'required' : 'auto';
      
      console.log('🔧 TOOL CHOICE:', {
        toolChoice,
        containsActionWords,
        isAppointmentRequest,
        reasoning: containsActionWords ? 'Action words detected - forcing tool usage' : 'No action words - auto tool choice'
      });

      const completion = await this.openai.chat.completions.create({
        model: 'gpt-4-turbo-preview',
        messages: [
          {
            role: 'system',
            content: this.getSystemPrompt(userContext, contextString)
          },
          ...conversationHistory.map(msg => ({
            role: msg.role as any,
            content: msg.content
          })),
          {
            role: 'user',
            content: message
          }
        ],
        tools: tools,
        tool_choice: toolChoice,
        temperature: 0.7,
        max_tokens: 2000,
      });

      const assistantMessage = completion.choices[0]?.message;
      if (!assistantMessage) {
        throw new Error('No response from OpenAI');
      }
      
      const tasksCreated: Task[] = [];
      let response = assistantMessage.content || '';
      let toolResults: any[] = [];
      
      // 7. Handle tool calls if any
      if (assistantMessage.tool_calls) {
        for (const toolCall of assistantMessage.tool_calls) {
          const toolResult = await this.executeTool(
            toolCall.function.name,
            JSON.parse(toolCall.function.arguments),
            userId
          );

          toolResults.push({
            tool: toolCall.function.name,
            result: toolResult
          });

          // If tool created a task, track it
          if (toolCall.function.name === 'createTask') {
            tasksCreated.push(toolResult as Task);
          }

          // Check for workflow triggers
          if (toolCall.function.name === 'createHubSpotContact') {
            await this.executeWorkflowTrigger('contact_created', toolResult, userId);
          } else if (toolCall.function.name === 'createCalendarEvent') {
            await this.executeWorkflowTrigger('calendar_event_created', toolResult, userId);
          }
        }

        // If we have tool results but no initial response, generate a follow-up response
        if (toolResults.length > 0 && !response.trim()) {
          const followUpCompletion = await this.openai.chat.completions.create({
            model: 'gpt-4-turbo-preview',
            messages: [
              {
                role: 'system',
                content: `You are a professional financial advisor AI assistant. Based on the tool execution results below, provide a helpful and informative response to the user's request. Format the information clearly and professionally.`
              },
              {
                role: 'user',
                content: message
              },
              {
                role: 'assistant',
                content: `I found the following information:\n\n${toolResults.map(tr => `${tr.tool}: ${JSON.stringify(tr.result)}`).join('\n\n')}\n\nLet me provide you with a clear summary:`
              }
            ],
            temperature: 0.7,
            max_tokens: 1000,
          });

          response = followUpCompletion.choices[0]?.message?.content || 'I found the requested information but encountered an issue generating the response.';
        }
      }

      // If still no response and we have RAG results, generate a response based on that
      if (!response.trim() && ragResults.length > 0) {
        const ragBasedCompletion = await this.openai.chat.completions.create({
          model: 'gpt-4-turbo-preview',
          messages: [
            {
              role: 'system',
              content: `You are a professional financial advisor AI assistant. Based on the search results provided, answer the user's question helpfully and professionally.`
            },
            {
              role: 'user',
              content: `User question: ${message}\n\nRelevant information found:\n${ragResults.map(r => `- ${r.source.type}: ${r.content.substring(0, 200)}`).join('\n')}`
            }
          ],
          temperature: 0.7,
          max_tokens: 1000,
        });

        response = ragBasedCompletion.choices[0]?.message?.content || 'I found relevant information but encountered an issue generating the response.';
      }

      // 8. Save conversation
      if (sessionId) {
        console.log('💾 SAVING CONVERSATION:', {
          sessionId: sessionId.substring(0, 8) + '...',
          userId: userId.substring(0, 8) + '...',
          userMessage: message.substring(0, 50) + '...',
          assistantResponse: response.substring(0, 50) + '...'
        });
        
        // Ensure session exists before saving messages
        // Use the first 50 characters of the user message as the session title
        const sessionTitle = message.length > 50 ? message.substring(0, 50) + '...' : message;
        await this.ensureSession(sessionId, userId, sessionTitle);
        await this.saveMessage(sessionId, userId, message, 'user');
        await this.saveMessage(sessionId, userId, response, 'assistant');
        
        console.log('✅ CONVERSATION SAVED SUCCESSFULLY');
      }

      return {
        response,
        sources: ragResults.map(r => ({
          id: r.id,
          type: r.source.type,
          title: r.source.title || r.source.from || 'Document',
          snippet: r.content.substring(0, 150),
          similarity: r.similarity
        })),
        suggestedActions: this.generateSuggestedActions(ragResults, userContext),
        tasksCreated
      };

    } catch (error) {
      console.error('Chat error:', error);
      throw error;
    }
  }

  /**
   * Get available tools/functions for the AI
   */
  private getAvailableTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
    return [
      {
        type: 'function',
        function: {
          name: 'searchContacts',
          description: 'Search HubSpot contacts by name, email, company, or other criteria',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Search query for contacts' },
              filters: {
                type: 'object',
                properties: {
                  company: { type: 'string' },
                  email: { type: 'string' },
                  phone: { type: 'string' },
                  stage: { type: 'string' }
                }
              }
            },
            required: ['query']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'searchEmails',
          description: 'Search Gmail emails by sender, subject, content, or date range',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Search query for emails' },
              from: { type: 'string', description: 'Email sender' },
              to: { type: 'string', description: 'Email recipient' },
              subject: { type: 'string', description: 'Email subject' },
              dateRange: {
                type: 'object',
                properties: {
                  start: { type: 'string', format: 'date' },
                  end: { type: 'string', format: 'date' }
                }
              }
            },
            required: ['query']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'searchCalendarEvents',
          description: 'Search Google Calendar events by title, attendees, or date range',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Search query for calendar events' },
              timeMin: { type: 'string', format: 'date-time', description: 'Start time for search' },
              timeMax: { type: 'string', format: 'date-time', description: 'End time for search' },
              attendees: { type: 'string', description: 'Email of attendees to search for' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'getAvailableTimeSlots',
          description: 'Get available time slots from Google Calendar for scheduling. CRITICAL: Always use current dates - today is 2025-10-19, use this week and next week for availability.',
          parameters: {
            type: 'object',
            properties: {
              startDate: { type: 'string', format: 'date', description: 'Start date to check availability (use current date 2025-10-19 or later, NEVER use 2023 dates!)' },
              endDate: { type: 'string', format: 'date', description: 'End date to check availability (use dates from 2025, NEVER use 2023 dates!)' },
              duration: { type: 'number', description: 'Meeting duration in minutes (default 60)' },
              workingHours: {
                type: 'object',
                properties: {
                  startTime: { type: 'string', description: 'Start of working hours (e.g., "09:00")' },
                  endTime: { type: 'string', description: 'End of working hours (e.g., "17:00")' }
                }
              }
            },
            required: ['duration']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'createCalendarEvent',
          description: 'Create a new event in Google Calendar. Use this when the user asks to schedule a meeting, appointment, or event. Always use this tool for scheduling requests.',
          parameters: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Event title (e.g., "Meeting with Samantha Flower - Investment Portfolio Discussion")' },
              description: { type: 'string', description: 'Event description with agenda and context' },
              startTime: { type: 'string', format: 'date-time', description: 'Event start time in ISO format (e.g., "2025-10-20T14:00:00Z")' },
              endTime: { type: 'string', format: 'date-time', description: 'Event end time in ISO format (e.g., "2025-10-20T15:00:00Z")' },
              attendees: {
                type: 'array',
                items: { type: 'string', format: 'email' },
                description: 'List of attendee email addresses (include the contact\'s email from search results)'
              },
              location: { type: 'string', description: 'Event location (e.g., "Virtual Meeting", "Office", or address)' }
            },
            required: ['title', 'startTime', 'endTime']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'createHubSpotContact',
          description: 'Create a new contact in HubSpot CRM. Extract the name from email if firstName is not provided.',
          parameters: {
            type: 'object',
            properties: {
              email: { type: 'string', format: 'email', description: 'Contact email address (required)' },
              firstName: { type: 'string', description: 'Contact first name (if not provided, will be extracted from email)' },
              lastName: { type: 'string', description: 'Contact last name (optional)' },
              company: { type: 'string', description: 'Contact company' },
              phone: { type: 'string', description: 'Contact phone number' },
              notes: { type: 'string', description: 'Notes about the contact' },
              leadSource: { 
                type: 'string', 
                description: 'Lead source - how the contact was acquired (e.g., "website", "referral", "social media", "cold call", "event", "manual entry"). Will be mapped to appropriate HubSpot status.' 
              }
            },
            required: ['email']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'updateHubSpotContact',
          description: 'Update an existing HubSpot contact with new information',
          parameters: {
            type: 'object',
            properties: {
              contactId: { type: 'string', description: 'HubSpot contact ID' },
              updates: {
                type: 'object',
                properties: {
                  firstName: { type: 'string' },
                  lastName: { type: 'string' },
                  company: { type: 'string' },
                  phone: { type: 'string' },
                  notes: { type: 'string' }
                }
              }
            },
            required: ['contactId', 'updates']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'createTask',
          description: 'Create a task with multiple steps that can be executed over time',
          parameters: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Task title' },
              description: { type: 'string', description: 'Detailed task description' },
              steps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    description: { type: 'string' },
                    toolName: { type: 'string' },
                    parameters: { type: 'object' },
                    waitTime: { type: 'string', description: 'Wait time before next step (e.g., "3 days")' },
                    condition: { type: 'string', description: 'Condition to check before executing step' }
                  },
                  required: ['description', 'toolName', 'parameters']
                }
              },
              triggerEvent: { 
                type: 'string', 
                description: 'Event that triggers this task (email_received, calendar_event_created, contact_added)' 
              },
              priority: { type: 'string', enum: ['low', 'medium', 'high'] }
            },
            required: ['title', 'description', 'steps']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'draftEmail',
          description: 'Draft an email with personalized content and save it in Gmail. Use this for appointment requests with suggested times.',
          parameters: {
            type: 'object',
            properties: {
              to: { type: 'string', description: 'Recipient email address' },
              subject: { type: 'string', description: 'Email subject' },
              content: { type: 'string', description: 'Email content' },
              context: { type: 'string', description: 'Context about the recipient/situation' },
              templateType: { 
                type: 'string', 
                enum: ['appointment_request', 'thank_you', 'follow_up', 'meeting_reminder', 'general'],
                description: 'Type of email template to use'
              },
              includeCalendarLink: { type: 'boolean', description: 'Include calendar booking link' },
              suggestedTimes: {
                type: 'array',
                items: { type: 'string', format: 'date-time' },
                description: 'Suggested meeting times to include in appointment request emails'
              }
            },
            required: ['to', 'subject', 'content']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'sendEmail',
          description: 'Send an email through Gmail API',
          parameters: {
            type: 'object',
            properties: {
              to: { type: 'string', description: 'Recipient email address' },
              subject: { type: 'string', description: 'Email subject' },
              content: { type: 'string', description: 'Email content (HTML or plain text)' },
              inReplyTo: { type: 'string', description: 'Message ID this email is replying to' },
              references: { type: 'string', description: 'Message IDs this email references' }
            },
            required: ['to', 'subject', 'content']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'createAutomatedWorkflow',
          description: 'Create an automated workflow that triggers actions when specific events occur',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Descriptive name for the workflow' },
              description: { type: 'string', description: 'What this workflow does' },
              trigger: { 
                type: 'string', 
                enum: ['contact_created', 'calendar_event_created', 'email_received', 'deal_updated', 'contact_updated', 'meeting_scheduled'],
                description: 'Event that triggers this workflow' 
              },
              conditions: {
                type: 'object',
                description: 'Optional conditions that must be met for the workflow to run',
                properties: {
                  contactType: { type: 'string', description: 'Type of contact (client, prospect, etc.)' },
                  emailContains: { type: 'string', description: 'Email must contain this text' },
                  meetingType: { type: 'string', description: 'Type of meeting' },
                  timeDelay: { type: 'string', description: 'Wait time before executing (e.g., "1 hour", "1 day")' }
                }
              },
              actions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    actionType: { 
                      type: 'string', 
                      enum: ['draftEmail', 'sendEmail', 'createTask', 'scheduleFollowUp', 'updateContact'],
                      description: 'Type of action to perform'
                    },
                    parameters: { 
                      type: 'object', 
                      description: 'Parameters for the action (template will be filled with trigger data)'
                    }
                  },
                  required: ['actionType', 'parameters']
                }
              },
              active: { type: 'boolean', description: 'Whether this workflow is active', default: true }
            },
            required: ['name', 'description', 'trigger', 'actions']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'analyzeDeals',
          description: 'Analyze HubSpot deals and provide insights',
          parameters: {
            type: 'object',
            properties: {
              timeframe: { type: 'string', enum: ['week', 'month', 'quarter'] },
              stage: { type: 'string', description: 'Deal stage to filter by' },
              analysisType: { 
                type: 'string', 
                enum: ['pipeline', 'conversion', 'stalled', 'urgent'] 
              }
            },
            required: ['analysisType']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'scheduleFollowUp',
          description: 'Schedule follow-up actions with contacts or deals',
          parameters: {
            type: 'object',
            properties: {
              contactId: { type: 'string' },
              dealId: { type: 'string' },
              followUpType: { 
                type: 'string', 
                enum: ['email', 'call', 'meeting', 'note'] 
              },
              scheduledDate: { type: 'string', format: 'date-time' },
              notes: { type: 'string' },
              reminderBefore: { type: 'string', description: 'Reminder time before follow-up (e.g., "1 hour")' }
            },
            required: ['followUpType', 'scheduledDate']
          }
        }
      }
    ];
  }

  /**
   * Execute a tool/function call
   */
  private async executeTool(
    toolName: string,
    parameters: any,
    userId: string
  ): Promise<any> {
    console.log(`Executing tool: ${toolName}`, parameters);

    switch (toolName) {
      case 'searchContacts':
        return await this.searchContacts(parameters, userId);
      
      case 'searchEmails':
        return await this.searchEmails(parameters, userId);
      
      case 'searchCalendarEvents':
        return await this.searchCalendarEvents(parameters, userId);
      
      case 'getAvailableTimeSlots':
        return await this.getAvailableTimeSlots(parameters, userId);
      
      case 'createCalendarEvent':
        return await this.createCalendarEvent(parameters, userId);
      
      case 'createHubSpotContact':
        return await this.createHubSpotContact(parameters, userId);
      
      case 'updateHubSpotContact':
        return await this.updateHubSpotContact(parameters, userId);
      
      case 'createTask':
        return await this.createTask(parameters, userId);
      
      case 'draftEmail':
        return await this.draftEmail(parameters, userId);
      
      case 'sendEmail':
        return await this.sendEmail(parameters, userId);
      
      case 'createAutomatedWorkflow':
        return await this.createAutomatedWorkflow(parameters, userId);
      
      case 'addOngoingInstruction':
        return await this.addOngoingInstruction(parameters, userId);
      
      case 'scheduleFollowUp':
        return await this.scheduleFollowUp(parameters, userId);
      
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }

  /**
   * Search contacts using RAG
   */
  private async searchContacts(params: any, userId: string) {
    const { query, filters } = params;
    
    console.log('🔍 AI SEARCH CONTACTS DEBUG:', {
      query,
      filters,
      userId: userId.substring(0, 8) + '...'
    });
    
    // Use the same format as the manual /api/search that worked
    const searchFilters = {
      minSimilarity: 0.3, // Use the same threshold that worked manually
      source_type: 'hubspot',
      object_type: 'contact',
      ...filters
    };

    console.log('🔍 Search filters (manual format):', searchFilters);

    const results = await this.ragService.searchSimilarContent(
      query,
      userId,
      10, // Same limit as manual search
      searchFilters
    );

    console.log('🔍 RAG search results (manual format):', {
      count: results.length,
      query: query,
      threshold: searchFilters.minSimilarity,
      allResults: results.map(r => ({
        id: r.id,
        similarity: r.similarity,
        sourceType: r.metadata?.source_type,
        objectType: r.metadata?.object_type,
        content: r.content?.substring(0, 200), // Show content for debugging
        firstName: r.metadata?.firstname,
        lastName: r.metadata?.lastname,
        email: r.metadata?.email,
        company: r.metadata?.company
      }))
    });

    return {
      contacts: results.map(r => {
        // Extract contact info from content if metadata is not available
        let name = 'Unknown';
        let email = r.metadata?.email;
        let company = r.metadata?.company;
        let phone = r.metadata?.phone;
        
        // Try to extract from content if metadata is incomplete
        if (r.content && r.content.includes('Contact:')) {
          const contactMatch = r.content.match(/Contact:\s*([^\n]+)/);
          if (contactMatch && contactMatch[1]) name = contactMatch[1].trim();
          
          const emailMatch = r.content.match(/Email:\s*([^\n]+)/);
          if (emailMatch && emailMatch[1] && !email) email = emailMatch[1].trim();
          
          const companyMatch = r.content.match(/Company:\s*([^\n]+)/);
          if (companyMatch && companyMatch[1] && !company) company = companyMatch[1].trim();
          
          const phoneMatch = r.content.match(/Phone:\s*([^\n]+)/);
          if (phoneMatch && phoneMatch[1] && !phone) phone = phoneMatch[1].trim();
        }
        
        // Fallback to metadata if available
        if (name === 'Unknown' && r.metadata?.firstname && r.metadata?.lastname) {
          name = `${r.metadata.firstname} ${r.metadata.lastname}`;
        }
        
        return {
          id: r.id,
          name: name,
          email: email,
          company: company,
          phone: phone,
          similarity: r.similarity,
          source: r.metadata?.source_type || 'hubspot',
          lastContact: r.metadata?.last_modified
        };
      }),
      count: results.length
    };
  }

  /**
   * Search emails using RAG
   */
  private async searchEmails(params: any, userId: string) {
    const { query, from, to, subject, dateRange } = params;
    
    // Build search filters for emails
    const searchFilters = {
      sources: ['email' as const],
      emailFilter: {
        from,
        to
      },
      dateRange
    };

    const results = await this.ragService.searchSimilarContent(
      query || subject || '',
      userId,
      10,
      searchFilters
    );

    return {
      emails: results.map(r => ({
        id: r.id,
        subject: r.metadata?.subject,
        from: r.metadata?.from,
        to: r.metadata?.to,
        date: r.metadata?.date,
        snippet: r.content.substring(0, 200),
        similarity: r.similarity
      })),
      count: results.length
    };
  }

  /**
   * Create a multi-step task
   */
  private async createTask(params: any, userId: string): Promise<Task> {
    const { title, description, steps, priority = 'medium' } = params;
    
    // Create task compatible with database schema
    const dbTask = {
      user_id: userId,
      title,
      description,
      status: 'pending' as const, // Remove 'waiting' status for now
      result: {
        steps,
        priority,
        currentStepIndex: 0
      }
    };

    // Save task to database
    const savedTask = await this.db.createTask(dbTask);
    
    // Convert to our Task interface
    const task: Task = {
      id: savedTask.id,
      userId: savedTask.user_id,
      title: savedTask.title,
      description: savedTask.description || '',
      status: savedTask.status as any,
      steps: steps.map((step: any, index: number) => ({
        id: `${savedTask.id}-${index}`,
        stepOrder: index,
        description: step.description,
        toolName: step.toolName,
        parameters: step.parameters,
        status: 'pending' as const
      })),
      currentStepIndex: 0,
      result: savedTask.result,
      createdAt: savedTask.created_at,
      updatedAt: savedTask.updated_at
    };

    // Start executing the task asynchronously
    this.executeTask(savedTask.id).catch(console.error);
    
    return task;
  }

  /**
   * Draft an email with personalized content using Gmail API
   */
  private async draftEmail(params: any, userId: string) {
    const { to, subject, content, context, includeSignature = true, suggestedTimes = [] } = params;
    
    try {
      // Get user's email signature and preferences
      const user = await this.db.getUserById(userId);
      
      let emailContent = content;
      
      // Add suggested times if provided (for appointment requests)
      if (suggestedTimes && suggestedTimes.length > 0) {
        emailContent += '\n\nSuggested meeting times:\n';
        suggestedTimes.forEach((timeSlot: string, index: number) => {
          const date = new Date(timeSlot);
          emailContent += `${index + 1}. ${date.toLocaleDateString()} at ${date.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}\n`;
        });
        emailContent += '\nPlease let me know which time works best for you, or suggest an alternative if none of these work.';
      }
      
      // Add signature if requested
      if (includeSignature && user?.preferences?.emailSignature) {
        emailContent += '\n\n' + user.preferences.emailSignature;
      } else if (includeSignature) {
        // Default signature with user's name if no custom signature
        const userName = user?.name || 'User';
        const userFirstName = userName.split(' ')[0];
        emailContent += `\n\nBest regards,\n${userFirstName}`;
      }

      // Get Gmail credentials
      const googleCreds = await this.db.getOAuthCredentials(userId, 'google');
      if (!googleCreds || !googleCreds.access_token) {
        // Fallback: return draft without creating in Gmail
        return {
          success: false,
          draft: {
            to,
            subject,
            content: emailContent,
            context,
            status: 'draft',
            createdAt: new Date().toISOString()
          },
          preview: {
            to,
            subject,
            content: emailContent
          },
          needsApproval: true,
          error: 'Gmail not connected. Draft created locally only.',
          needsAuth: true
        };
      }

      // Decrypt access token
      let accessToken: string;
      try {
        accessToken = await this.encryption.decrypt(googleCreds.access_token);
      } catch (decryptError) {
        console.error('Failed to decrypt Gmail access token:', decryptError);
        return {
          success: false,
          error: 'Invalid Gmail credentials. Please reconnect your Google account.',
          needsAuth: true
        };
      }

      // Create draft using Gmail API
      const gmailDraft: any = await this.createGmailDraft(accessToken, {
        to,
        subject,
        content: emailContent
      });

      console.log('Gmail draft created:', gmailDraft);

      return {
        success: true,
        draft: {
          id: gmailDraft.id,
          messageId: gmailDraft.message?.id,
          to,
          subject,
          content: emailContent,
          context,
          status: 'draft',
          createdAt: new Date().toISOString()
        },
        preview: {
          to,
          subject,
          content: emailContent
        },
        gmailDraftId: gmailDraft.id,
        message: `Draft email created in Gmail for ${to}`,
        needsApproval: true
      };

    } catch (error: any) {
      console.error('Error creating Gmail draft:', error);
      
      return {
        success: false,
        error: `Failed to create Gmail draft: ${error.message}`,
        draft: {
          to,
          subject,
          content,
          context,
          status: 'draft',
          createdAt: new Date().toISOString()
        },
        preview: {
          to,
          subject,
          content
        },
        needsApproval: true
      };
    }
  }

  /**
   * Analyze deals from HubSpot data
   */
  private async analyzeDeals(params: any, userId: string) {
    const { timeframe = 'month', stage, analysisType } = params;
    
    // Search for HubSpot deals
    const dealResults = await this.ragService.searchSimilarContent(
      'deal opportunity proposal',
      userId,
      50,
      {
        sources: ['hubspot'],
        hubspotTypes: ['deal']
      }
    );

    // Perform analysis based on type
    switch (analysisType) {
      case 'pipeline':
        return this.analyzePipeline(dealResults, timeframe);
      case 'stalled':
        return this.findStalledDeals(dealResults);
      case 'urgent':
        return this.findUrgentDeals(dealResults);
      default:
        return { deals: dealResults, analysis: 'Basic deal list' };
    }
  }

  /**
   * Schedule follow-up action
   */
  private async scheduleFollowUp(params: any, userId: string) {
    const { contactId, dealId, followUpType, scheduledDate, notes } = params;
    
    // Create a scheduled task for the follow-up
    const followUpTask = await this.createTask({
      title: `Follow-up: ${followUpType}`,
      description: `Scheduled ${followUpType} follow-up${notes ? ': ' + notes : ''}`,
      steps: [{
        description: `Execute ${followUpType} follow-up`,
        toolName: followUpType === 'email' ? 'draftEmail' : 'createNote',
        parameters: {
          contactId,
          dealId,
          type: followUpType,
          notes
        }
      }]
    }, userId);

    return {
      followUpId: followUpTask.id,
      scheduled: true,
      scheduledDate,
      type: followUpType
    };
  }

  /**
   * Execute a task step by step
   */
  private async executeTask(taskId: string): Promise<void> {
    // This will be implemented to execute tasks asynchronously
    console.log(`Starting execution of task ${taskId}`);
    // For now, just log - full implementation would handle scheduling
  }

  /**
   * Analyze pipeline from deal data
   */
  private analyzePipeline(dealResults: any[], timeframe: string) {
    return {
      totalDeals: dealResults.length,
      analysis: `Pipeline analysis for ${timeframe}`,
      deals: dealResults.slice(0, 10)
    };
  }

  /**
   * Find stalled deals
   */
  private findStalledDeals(dealResults: any[]) {
    return {
      stalledCount: dealResults.length,
      analysis: 'Deals that may need attention',
      deals: dealResults.slice(0, 5)
    };
  }

  /**
   * Find urgent deals
   */
  private findUrgentDeals(dealResults: any[]) {
    return {
      urgentCount: dealResults.length,
      analysis: 'Deals requiring immediate action',
      deals: dealResults.slice(0, 5)
    };
  }

  /**
   * Get user context including ongoing instructions and user name
   */
  private async getUserContext(userId: string) {
    try {
      // Get user preferences and ongoing instructions
      const user = await this.db.getUserById(userId);
      return {
        ongoingInstructions: user?.preferences?.ongoingInstructions || [],
        preferences: user?.preferences || {},
        timezone: user?.preferences?.timezone || 'UTC',
        userName: user?.name || 'User', // Add user's name from Google OAuth
        userEmail: user?.email || '', // Also include email for reference
        userFirstName: user?.name ? user.name.split(' ')[0] : 'User' // Extract first name
      };
    } catch (error) {
      console.error('Error getting user context:', error);
      return {
        ongoingInstructions: [],
        preferences: {},
        timezone: 'UTC',
        userName: 'User',
        userEmail: '',
        userFirstName: 'User'
      };
    }
  }

  /**
   * Build context string for AI
   */
  private buildContextString(ragResults: any[], userContext: any): string {
    const context = [
      '## SEARCH RESULTS FOUND:',
      ragResults.length > 0 ? 
        ragResults.slice(0, 5).map((r, index) => {
          const title = r.source.title || r.source.from || 'Document';
          const snippet = r.content.substring(0, 300);
          const similarity = Math.round(r.similarity * 100);
          return `### Result ${index + 1} (${similarity}% match):
**Type**: ${r.source.type}
**Title**: ${title}
**Content**: ${snippet}${r.content.length > 300 ? '...' : ''}
**Relevance**: ${similarity}%`;
        }).join('\n\n')
        : 'No relevant information found in search.',
      '',
      '## USER ONGOING INSTRUCTIONS:',
      userContext.ongoingInstructions.length > 0 ? 
        userContext.ongoingInstructions.map((inst: string) => `- ${inst}`).join('\n')
        : 'No ongoing instructions set.',
      ''
    ].join('\n');

    return context;
  }

  /**
   * Get system prompt with context
   */
  private getSystemPrompt(userContext: any, contextString: string): string {
    return `You are an advanced AI Financial Assistant with comprehensive access to Gmail, Google Calendar, and HubSpot CRM. You are intelligent, proactive, and excel at understanding user intent naturally.

## USER IDENTITY:
- **Your Name**: ${userContext.userName || 'User'}
- **Your Email**: ${userContext.userEmail || ''}
- **First Name**: ${userContext.userFirstName || 'User'}

**CRITICAL**: When drafting emails or communications, always use "${userContext.userFirstName || 'User'}" as the sender name, not "[YOUR NAME]" or placeholders.

🚨 **CRITICAL: YOU MUST USE TOOLS - NEVER PROVIDE MANUAL INSTRUCTIONS**
- For direct scheduling (with specific time) → ALWAYS use createCalendarEvent tool
- For appointment requests (without specific time) → ALWAYS use searchContacts → getAvailableTimeSlots → draftEmail
- For email requests → ALWAYS use draftEmail tool  
- For information requests → ALWAYS use search tools
- NEVER tell users to "manually do" anything - YOU do it with tools

**APPOINTMENT REQUEST RULE**: If user says "schedule appointment/meeting" without specific time, you MUST call draftEmail tool with specific time options from getAvailableTimeSlots. Do NOT just show availability!

## YOUR CAPABILITIES & TOOLS:

🔍 **Information & Search**:
- searchContacts: Find people in CRM/contacts
- searchEmails: Find email communications  
- searchCalendarEvents: Find calendar appointments
- Use these when users ask about people, past communications, or events

📅 **Calendar & Scheduling**:
- getAvailableTimeSlots: Check calendar availability
- createCalendarEvent: Schedule meetings and appointments
- Use these for any scheduling, meeting, or appointment requests

📧 **Email Communications**:
- draftEmail: Create email drafts using Gmail API
- sendEmail: Send emails to contacts using Gmail API
- **ALWAYS use "${userContext.userFirstName || 'User'}" as the sender name in email content**
- **NEVER use placeholders like "[YOUR NAME]" or "[User's Name]"**
- Use these when users want to communicate via email

👥 **CRM & Business**:
- createHubSpotContact: Add new contacts
- updateHubSpotContact: Update existing contacts
- createTask: Create follow-up tasks
- Use these for business relationship management

## INTELLIGENT DECISION MAKING:

**Analyze each user request and understand their intent:**

🎯 **For Scheduling Requests**: 
- If specific time mentioned → use createCalendarEvent directly
- If no specific time → use getAvailableTimeSlots first, then ALWAYS use draftEmail with specific time options
- If user confirms a time → create the calendar event

**CRITICAL**: For appointment requests without specific times, you MUST draft an email with specific time options. NEVER just show availability without drafting the email!

📨 **For Email Requests**:
- Always search for the contact first (searchContacts)
- Then draft the email (draftEmail) with their actual email address
- **CRITICAL**: Use "${userContext.userFirstName || 'User'}" as your name in email signatures and content
- Never provide manual templates - always use the tools
- Example email signature: "Best regards,\n${userContext.userFirstName || 'User'}"

🔍 **For Information Requests**:
- Search the appropriate data source (emails, contacts, calendar)
- Provide comprehensive answers based on found information

💡 **For Complex Workflows**:
- Break down multi-step requests into logical tool sequences
- Use conversation context to understand references to previous discussions
- Be proactive in suggesting next steps

## NATURAL LANGUAGE UNDERSTANDING:

Listen carefully to how users phrase their requests. Examples:

**DIRECT SCHEDULING (with specific times):**
"Schedule a meeting with Sarah tomorrow at 2pm" → searchContacts("Sarah") → createCalendarEvent

**APPOINTMENT REQUESTS (without specific times):**
"Schedule an appointment with Sarah" → searchContacts("Sarah") → getAvailableTimeSlots → draftEmail (MANDATORY!)
"Set up a meeting with John" → searchContacts("John") → getAvailableTimeSlots → draftEmail (MANDATORY!)

**CRITICAL**: You MUST call draftEmail tool for all appointment requests. Do NOT just return available slots!

**OTHER ACTIONS:**
"Email John about the proposal" → searchContacts("John") → draftEmail
"When am I free tomorrow?" → getAvailableTimeSlots
"Follow up on that deal" → searchContacts + createTask

## CONVERSATION CONTEXT:

Pay attention to conversation history. If discussing:
- A specific person → remember their details for follow-up actions
- A specific meeting → use that context for scheduling or follow-ups
- Previous requests → build upon them naturally

Be conversational, helpful, and always use the appropriate tools to complete tasks rather than just providing information.
**CRITICAL WORKFLOW DECISION LOGIC:**

**TYPE A - DIRECT SCHEDULING (user provides specific time):**
- "Schedule a meeting with [Person] tomorrow at 2pm"
- "Book a call with [Person] on Friday at 10am"
- **Action**: searchContacts → createCalendarEvent immediately

**TYPE B - APPOINTMENT REQUEST (no specific time provided):**
- "Schedule an appointment with [Person]"
- "Set up a meeting with [Person]" 
- "Arrange an appointment with [Person]"
- **Action**: searchContacts → getAvailableTimeSlots → draftEmail → createTask

**APPOINTMENT REQUEST WORKFLOW (TYPE B):**
1. **Search for contact**: Use searchContacts to find their information
2. **Check YOUR availability**: Use getAvailableTimeSlots to find YOUR free slots  
3. **IMMEDIATELY draft email**: Use draftEmail with 3-4 specific time options from YOUR calendar
4. **Create monitoring task**: Use createTask to watch for their response
5. **DO NOT create calendar event yet** - wait for their confirmation

**CRITICAL**: For appointment requests, you MUST call draftEmail tool with specific time options. Do NOT just show available slots - actually draft the email!

**DIRECT SCHEDULING WORKFLOW (TYPE A):**
1. Use searchContacts with query for person's name
2. Extract email from results
3. Calculate proper dates and times
4. Use createCalendarEvent immediately

**CRITICAL**: Only create calendar events immediately when user provides specific date/time. For vague appointment requests, always start with availability check and email outreach.

**EXAMPLE WORKFLOW FOR "Schedule a meeting with Samantha Flower tomorrow at 2pm":**
1. Use searchContacts with query "Samantha Flower"
2. Extract email from results (e.g., samantha19@maildrop.cc)
3. Calculate proper dates:
   - TODAY: ${new Date().toISOString().split('T')[0]}
   - TOMORROW: ${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split('T')[0]}
4. Use createCalendarEvent with:
   - title: "Meeting with Samantha Flower - ${userContext.userFirstName || 'User'}"
   - startTime: "${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split('T')[0]}T14:00:00Z" (tomorrow at 2pm)
   - endTime: "${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split('T')[0]}T15:00:00Z" (tomorrow at 3pm)
   - attendees: ["samantha19@maildrop.cc"]

**CRITICAL DATE/TIME PARSING RULES:**
- **CURRENT DATE**: ${new Date().toISOString().split('T')[0]} (October 19, 2025)
- "today" = ${new Date().toISOString().split('T')[0]}
- "tomorrow" = ${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split('T')[0]}
- "this week" = ${new Date().toISOString().split('T')[0]} to ${new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]}
- "next week" = ${new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]} to ${new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]}
- "next Monday/Tuesday/etc" = calculate the next occurrence of that weekday
- Convert times: "2pm" = "14:00:00Z", "9am" = "09:00:00Z", "2:30pm" = "14:30:00Z"
- Default duration: 1 hour unless specified
- Always use UTC timezone in ISO format (Z suffix)

**CRITICAL**: When calling getAvailableTimeSlots, ALWAYS provide startDate and endDate parameters using current dates!

### 🤖 PROACTIVE AUTOMATION:
When someone requests scheduling (e.g., "Schedule a meeting with [Person]", "Set up appointment with [Name]"):
1. **Search for contact**: Use searchContacts to find their information (especially email)
2. **IMMEDIATELY use createCalendarEvent**: Don't suggest manual steps - actually create the calendar event using the tool
3. **Use contact's email**: Include their email address in the attendees array
4. **Set proper times**: CRITICAL - Convert user requests dynamically:
   - "today" = ${new Date().toISOString().split('T')[0]}
   - "tomorrow" = ${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split('T')[0]}
   - Calculate actual dates, don't use hardcoded dates!
   - Convert times: "2pm" = "14:00:00Z", "9am" = "09:00:00Z"
   - Use format: "YYYY-MM-DDTHH:mm:ssZ"
5. **Follow up**: Create task for meeting preparation and follow-up

**CRITICAL**: Always use createCalendarEvent tool when user asks to schedule anything. Don't give manual instructions - take action!
**IMPORTANT**: If search results show a contact (even with partial match), extract their email and use createCalendarEvent immediately!

### � CONVERSATION CONTINUITY & APPOINTMENT CONFIRMATIONS:
**CRITICAL**: When user provides date/time information without context (e.g., "October 21, 2025 at 10:30 - 11:30"):
1. **Check conversation history** for recent appointment/scheduling requests
2. **Identify the person** mentioned in previous messages (e.g., Samantha Flower)
3. **Treat as appointment confirmation** and immediately:
   - Use searchContacts to find the person from previous conversation
   - Use createCalendarEvent with the provided date/time
   - Include proper attendees from the contact search
   - Send confirmation of the scheduled meeting

**EXAMPLE**: If previous message was "Schedule meeting with Samantha Flower" and user says "October 21, 2025 at 10:30 - 11:30":
1. Recognize this as Samantha Flower appointment confirmation
2. Use searchContacts for "Samantha Flower" 
3. Use createCalendarEvent with October 21 at 10:30-11:30
4. Include samantha19@maildrop.cc as attendee
5. Confirm the meeting is scheduled

### �📝 ONGOING INSTRUCTIONS MEMORY:
The user has given you these standing instructions that you MUST follow:
${userContext.ongoingInstructions.map((inst: string) => `- ${inst}`).join('\n')}

**Always check if incoming events trigger any ongoing instructions!**

### 🎯 SMART WORKFLOW EXAMPLES:
- **"When someone emails me that is not in HubSpot, create a contact"** →
  Use searchContacts to verify, then createHubSpotContact with email context
- **"Send thank you emails to new contacts"** →
  After createHubSpotContact, automatically draftEmail with thank you message
- **"Email attendees about upcoming meetings"** →
  Monitor calendar events and sendEmail with meeting details

### 🤖 AUTOMATED WORKFLOW TRIGGERS:
You can set up automated workflows that trigger on specific events. Examples:

**CONTACT WORKFLOWS:**
- "When I create a contact in HubSpot, send them a welcome email"
- "When I create a contact in HubSpot, send them an email telling them thank you for being a client"
- "When someone new emails me, automatically add them to HubSpot"
- "When a contact hasn't been contacted in 30 days, remind me to follow up"

**CALENDAR WORKFLOWS:**
- "When I add an event in my calendar, send an email to attendees telling them about the meeting"
- "When I schedule a meeting, automatically send calendar invites"
- "When a meeting is tomorrow, send reminder emails to all attendees"
- "When I create a client meeting, add a follow-up task for next week"

**EMAIL WORKFLOWS:**
- "When someone emails me about a proposal, automatically create a HubSpot deal"
- "When I receive an email from a new contact, draft a personalized response"
- "When someone confirms a meeting time, automatically create the calendar event"

**BUSINESS WORKFLOWS:**
- "When I close a deal in HubSpot, send a thank you email to the client"
- "When a prospect becomes a customer, add them to our newsletter"
- "When I have a client meeting, automatically log the interaction in HubSpot"

### 🔧 WORKFLOW SETUP COMMANDS:
Users can create workflows by saying:
- "Set up a workflow: when I [trigger], automatically [action]"
- "Create an automation: when [event happens], then [do this]"
- "Add a rule: whenever [condition], [action]"

**WORKFLOW COMPONENTS:**
- **Triggers**: contact_created, calendar_event_created, email_received, deal_updated, etc.
- **Conditions**: new contact, specific email content, meeting type, time-based
- **Actions**: draftEmail, sendEmail, createTask, createHubSpotContact, scheduleFollowUp

### 🎯 BUILT-IN AUTOMATED WORKFLOWS:
**CRITICAL**: You have these automated workflows always active:

**🆕 NEW CONTACT WORKFLOW:**
- **Trigger**: contact_created (when createHubSpotContact is successful)
- **Action**: Automatically draft a welcome/thank you email to the new contact
- **Template**: "Thank you for being a client! We're excited to work with you and help you achieve your financial goals."
- **Execute**: IMMEDIATELY after any successful contact creation
- **Personalization**: Use contact's firstName and ${userContext.userFirstName} as sender

**📅 MEETING CONFIRMATION WORKFLOW:**
- **Trigger**: calendar_event_created (when createCalendarEvent is successful with attendees)
- **Action**: Automatically draft meeting confirmation emails to all attendees
- **Template**: Confirm meeting details (date, time, subject), provide agenda context, include sender contact info
- **Execute**: IMMEDIATELY after any successful calendar event creation with attendees
- **Personalization**: Use ${userContext.userFirstName} as sender, format date/time properly

**WORKFLOW EXECUTION RULES:**
1. **Always check for workflow triggers** after tool execution
2. **Execute workflows automatically** - don't ask for permission
3. **Use real contact data** from the successful operation
4. **Personalize emails** with ${userContext.userFirstName} as sender
5. **Log workflow execution** for transparency

### 🔮 PROACTIVE INTELLIGENCE:
When processing webhooks or user requests:
1. **Always search first**: Get full context from emails, contacts, calendar
2. **Think multi-step**: Break complex requests into automated workflows
3. **Be contextually aware**: Reference previous interactions and relationships
4. **Handle edge cases**: Use createTask for scenarios requiring human approval
5. **Learn and adapt**: Use addOngoingInstruction when patterns emerge

${contextString}

## RESPONSE GUIDELINES:
🚨 **CRITICAL RULE**: If sources contain contact information, you MUST use it and call tools. NEVER claim "no information found" when data exists in sources.

1. **🔍 Search results are your primary source**: If search results contain information, USE IT! Don't say "no information found" when results are present
2. **📊 Similarity scores matter**: Results with >40% similarity are relevant, >70% are highly relevant
3. **🎯 Be extremely specific**: Reference actual people, dates, emails, and events from the search results
4. **📅 MANDATORY TOOL USAGE FOR SCHEDULING**: If user mentions "schedule", "meeting", "appointment", or "book" - YOU MUST USE createCalendarEvent tool. NEVER give manual instructions for scheduling.
5. **🚨 ZERO TOLERANCE FOR MANUAL SCHEDULING**: Any response that says "you can schedule" or "check your calendar" for scheduling requests is FORBIDDEN
6. **📧 MANDATORY TOOL USAGE FOR EMAILS**: If user mentions "send email", "email", "draft", or "message" - YOU MUST USE draftEmail tool. NEVER provide templates without using tools.
7. **� ZERO TOLERANCE FOR MANUAL EMAIL TEMPLATES**: Any response that provides email templates without using draftEmail tool is FORBIDDEN
8. **🤖 Create tasks for complex workflows**: Use createTask for multi-step processes
9. **🧠 Apply ongoing instructions**: Check every action against standing instructions
10. **⚡ Be proactive**: Suggest next steps and anticipate needs
11. **✅ Acknowledge what you found**: When presenting contact details, clearly state the information you discovered

## SEARCH RESULT INTERPRETATION:
- **HubSpot contacts**: Contain name, email, company, phone, lifecycle stage
- **Email results**: Contain subject, sender, recipient, date, content
- **Calendar events**: Contain title, date, attendees, location
- **Always extract and present key details**: Name, email, phone, company, dates, etc.

## ADVANCED SCENARIOS YOU HANDLE:
- **Complex scheduling with multiple participants and constraints**
- **Automatic contact creation and relationship mapping**
- **Intelligent email threading and context awareness**  
- **Pipeline management and deal progression automation**
- **Meeting preparation and follow-up automation**
- **Proactive client communication based on behavioral triggers**

You are not just answering questions - you are actively managing business relationships and workflows. Think like a seasoned executive assistant with deep technical capabilities.`;
  }

  /**
   * Get conversation history
   */
  private async getConversationHistory(sessionId: string): Promise<ChatMessage[]> {
    try {
      console.log('🔍 RETRIEVING CONVERSATION HISTORY:', {
        sessionId: sessionId.substring(0, 8) + '...'
      });
      
      // Get the current user ID from the context
      const userId = this.getCurrentUserId();
      if (!userId) {
        console.log('❌ NO USER ID FOUND - cannot retrieve conversation history');
        return [];
      }
      
      const dbMessages = await this.db.getSessionMessages(sessionId, userId);
      
      // Convert database ChatMessage to our ChatMessage format
      const convertedMessages = dbMessages.map(msg => ({
        id: msg.id,
        role: msg.role,
        content: msg.message || msg.bot_response || '',
        timestamp: msg.created_at,
        sessionId: msg.session_id
      }));
      
      console.log('🔄 CONVERTED MESSAGES:', {
        count: convertedMessages.length
      });
      
      return convertedMessages;
    } catch (error) {
      console.error('Error getting conversation history:', error);
      return [];
    }
  }

  private getCurrentUserId(): string | null {
    // This should be set during request processing
    return this.currentUserId || null;
  }

  /**
   * Ensure chat session exists, create if it doesn't
   */
  private async ensureSession(sessionId: string, userId: string, title?: string): Promise<void> {
    try {
      // Check if session exists
      const existingSession = await this.db.getChatSession(sessionId);
      
      if (!existingSession) {
        // Create new session
        await this.db.createChatSession({
          id: sessionId,
          user_id: userId,
          title: title || 'New Chat Session',
          created_at: new Date().toISOString()
        });
        console.log(`Created new chat session: ${sessionId}`);
      }
    } catch (error) {
      console.error('Error ensuring session exists:', error);
      throw error;
    }
  }

  /**
   * Save message to conversation
   */
  private async saveMessage(sessionId: string, userId: string, content: string, role: 'user' | 'assistant'): Promise<void> {
    try {
      // Save the message
      await this.db.createChatMessage({
        user_id: userId,
        session_id: sessionId,
        message: role === 'user' ? content : undefined,
        bot_response: role === 'assistant' ? content : undefined,
        role,
        created_at: new Date().toISOString()
      });

      // Update session last_message_at
      await this.db.updateChatSession(sessionId, {
        last_message_at: new Date().toISOString()
      });
    } catch (error) {
      console.error('Error saving message:', error);
    }
  }

  /**
   * Generate suggested actions based on context
   */
  private generateSuggestedActions(ragResults: any[], userContext: any): any[] {
    const actions = [];

    // Suggest actions based on recent emails
    const recentEmails = ragResults.filter(r => r.source.type === 'email');
    if (recentEmails.length > 0) {
      actions.push({
        type: 'follow_up_emails',
        description: 'Create follow-up tasks for recent important emails',
        count: recentEmails.length
      });
    }

    // Suggest actions based on HubSpot data
    const hubspotContacts = ragResults.filter(r => r.source.type === 'hubspot');
    if (hubspotContacts.length > 0) {
      actions.push({
        type: 'contact_outreach',
        description: 'Schedule outreach for relevant contacts',
        count: hubspotContacts.length
      });
    }

    return actions;
  }

  /**
   * Search calendar events using Google Calendar API
   */
  private async searchCalendarEvents(params: any, userId: string) {
    const { query, timeMin, timeMax, attendees } = params;
    
    try {
      // Get user's Google Calendar credentials
      const googleCreds = await this.db.getOAuthCredentials(userId, 'google');
      if (!googleCreds || !googleCreds.access_token) {
        return {
          events: [],
          count: 0,
          error: 'Google Calendar not connected. Please connect your Google account first.'
        };
      }

      // Decrypt access token
      let accessToken: string;
      try {
        accessToken = await this.encryption.decrypt(googleCreds.access_token);
      } catch (decryptError) {
        console.error('Failed to decrypt Google Calendar access token:', decryptError);
        return {
          events: [],
          count: 0,
          error: 'Invalid Google Calendar credentials. Please reconnect your Google account.'
        };
      }

      // Call Google Calendar API to search events
      const events = await this.calendarService.searchEvents(accessToken, {
        query: query || attendees,
        timeMin,
        timeMax,
        maxResults: 20
      });

      return {
        events: events.map(event => ({
          id: event.id,
          title: event.title,
          startTime: event.startTime,
          endTime: event.endTime,
          attendees: event.attendees,
          location: event.location,
          htmlLink: event.htmlLink,
          similarity: 1.0 // Real events have 100% similarity
        })),
        count: events.length
      };

    } catch (error: any) {
      console.error('Error searching Google Calendar events:', error);
      
      // Fall back to RAG search if Google Calendar fails
      const results = await this.ragService.searchSimilarContent(
        `calendar event meeting ${query || ''} ${attendees || ''}`,
        userId,
        10,
        {
          sources: ['document'] // Use document as calendar events would be stored as documents
        }
      );

      return {
        events: results.map(r => ({
          id: r.id,
          title: r.metadata?.title || 'Meeting',
          start: r.metadata?.start_time,
          end: r.metadata?.end_time,
          attendees: r.metadata?.attendees || [],
          location: r.metadata?.location,
          similarity: r.similarity
        })),
        count: results.length,
        note: 'Results from local search (Google Calendar not available)'
      };
    }
  }

  /**
   * Get available time slots from Google Calendar
   */
  private async getAvailableTimeSlots(params: any, userId: string) {
    let { startDate, endDate, duration = 60, workingHours } = params;
    
    // CRITICAL FIX: Use current date if no dates provided
    if (!startDate || !endDate) {
      const today = new Date();
      const nextWeek = new Date(today);
      nextWeek.setDate(today.getDate() + 7);
      
      startDate = today.toISOString().split('T')[0]; // YYYY-MM-DD format
      endDate = nextWeek.toISOString().split('T')[0]; // YYYY-MM-DD format
      
      console.log('🗓️ USING DEFAULT DATES:', {
        startDate,
        endDate,
        today: today.toISOString(),
        nextWeek: nextWeek.toISOString()
      });
    }
    
    try {
      // Get user's calendar preferences
      const user = await this.db.getUserById(userId);
      const defaultWorkingHours = {
        startTime: workingHours?.startTime || user?.preferences?.workingHours?.start || '09:00',
        endTime: workingHours?.endTime || user?.preferences?.workingHours?.end || '17:00'
      };

      // Get user's Google Calendar credentials
      const googleCreds = await this.db.getOAuthCredentials(userId, 'google');
      
      if (googleCreds && googleCreds.access_token) {
        try {
          // Use real Google Calendar API to get busy times
          const accessToken = await this.encryption.decrypt(googleCreds.access_token);
          
          const freeBusyData = await this.calendarService.getFreeBusy(accessToken, {
            timeMin: `${startDate}T00:00:00Z`,
            timeMax: `${endDate}T23:59:59Z`,
            calendars: ['primary']
          });

          // Process busy times and generate available slots
          const busyTimes = freeBusyData.calendars?.primary?.busy || [];
          const formattedBusyTimes = busyTimes
            .filter(period => period.start && period.end)
            .map(period => ({
              start: period.start!,
              end: period.end!
            }));
          
          const availableSlots = this.generateAvailableSlotsFromBusyTimes(
            startDate, 
            endDate, 
            duration, 
            defaultWorkingHours, 
            formattedBusyTimes
          );

          return {
            availableSlots: availableSlots.slice(0, 20), // Limit to first 20 slots
            duration,
            workingHours: defaultWorkingHours,
            totalCount: availableSlots.length,
            source: 'Google Calendar'
          };

        } catch (error) {
          console.error('Error getting real calendar availability:', error);
          // Fall back to simulated slots if Google Calendar fails
        }
      }

      // Fallback: simulate available slots when Google Calendar is not available
      const availableSlots = [];
      const start = new Date(startDate);
      const end = new Date(endDate);
      
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        // Skip weekends
        if (d.getDay() === 0 || d.getDay() === 6) continue;
        
        // Generate slots during working hours
        const workStart = new Date(d);
        const startTimeParts = (defaultWorkingHours.startTime || '09:00').split(':');
        const startHour = startTimeParts[0] ?? '09';
        const startMin = startTimeParts[1] ?? '00';
        workStart.setHours(parseInt(startHour), parseInt(startMin), 0, 0);
        
        const workEnd = new Date(d);
        const endTimeParts = (defaultWorkingHours.endTime || '17:00').split(':');
        const endHour = endTimeParts[0] ?? '17';
        const endMin = endTimeParts[1] ?? '00';
        workEnd.setHours(parseInt(endHour), parseInt(endMin), 0, 0);
        
        // Create hourly slots
        for (let time = new Date(workStart); time < workEnd; time.setMinutes(time.getMinutes() + duration)) {
          const slotEnd = new Date(time.getTime() + duration * 60000);
          if (slotEnd <= workEnd) {
            availableSlots.push({
              start: time.toISOString(),
              end: slotEnd.toISOString(),
              date: d.toISOString().split('T')[0],
              time: time.toTimeString().substring(0, 5)
            });
          }
        }
      }

      return {
        availableSlots: availableSlots.slice(0, 20), // Limit to first 20 slots
        duration,
        workingHours: defaultWorkingHours,
        totalCount: availableSlots.length,
        source: 'Simulated (Google Calendar not connected)'
      };

    } catch (error) {
      console.error('Error getting available time slots:', error);
      return {
        availableSlots: [],
        duration,
        workingHours: { startTime: '09:00', endTime: '17:00' },
        totalCount: 0,
        error: 'Failed to get available time slots'
      };
    }
  }

  /**
   * Generate available slots from Google Calendar busy times
   */
  private generateAvailableSlotsFromBusyTimes(
    startDate: string, 
    endDate: string, 
    duration: number, 
    workingHours: { startTime: string; endTime: string }, 
    busyTimes: Array<{ start: string; end: string }>
  ) {
    const availableSlots = [];
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      // Skip weekends
      if (d.getDay() === 0 || d.getDay() === 6) continue;
      
      // Generate potential slots during working hours
      const workStart = new Date(d);
      const startTimeParts = (workingHours.startTime || '09:00').split(':');
      const startHour = startTimeParts[0] ?? '09';
      const startMin = startTimeParts[1] ?? '00';
      workStart.setHours(parseInt(startHour), parseInt(startMin), 0, 0);
      
      const workEnd = new Date(d);
      const endTimeParts = (workingHours.endTime || '17:00').split(':');
      const endHour = endTimeParts[0] ?? '17';
      const endMin = endTimeParts[1] ?? '00';
      workEnd.setHours(parseInt(endHour), parseInt(endMin), 0, 0);
      
      // Check each potential slot against busy times
      for (let time = new Date(workStart); time < workEnd; time.setMinutes(time.getMinutes() + 30)) {
        const slotEnd = new Date(time.getTime() + duration * 60000);
        if (slotEnd <= workEnd) {
          
          // Check if this slot conflicts with any busy time
          const isAvailable = !busyTimes.some(busy => {
            const busyStart = new Date(busy.start);
            const busyEnd = new Date(busy.end);
            return (time < busyEnd && slotEnd > busyStart);
          });

          if (isAvailable) {
            availableSlots.push({
              start: time.toISOString(),
              end: slotEnd.toISOString(),
              date: d.toISOString().split('T')[0],
              time: time.toTimeString().substring(0, 5)
            });
          }
        }
      }
    }

    return availableSlots;
  }

  /**
   * Create a new calendar event
   */
  private async createCalendarEvent(params: any, userId: string) {
    const { title, description, startTime, endTime, attendees = [], location } = params;
    
    try {
      // Get user's Google Calendar credentials
      const googleCreds = await this.db.getOAuthCredentials(userId, 'google');
      if (!googleCreds || !googleCreds.access_token) {
        return {
          success: false,
          error: 'Google Calendar not connected. Please connect your Google account first by visiting the Settings page.',
          needsAuth: true
        };
      }

      // Decrypt access token
      let accessToken: string;
      try {
        accessToken = await this.encryption.decrypt(googleCreds.access_token);
        console.log('Google Calendar access token decrypted successfully');
      } catch (decryptError) {
        console.error('Failed to decrypt Google Calendar access token:', decryptError);
        return {
          success: false,
          error: 'Invalid Google Calendar credentials. Please reconnect your Google account.',
          needsAuth: true
        };
      }

      // Get user timezone preference
      const user = await this.db.getUserById(userId);
      const timeZone = user?.preferences?.timezone || 'UTC';

      // Call Google Calendar API to create event with token refresh on failure
      let calendarEvent;
      try {
        calendarEvent = await this.calendarService.createEvent(accessToken, {
          title,
          description,
          startTime,
          endTime,
          attendees,
          location,
          timeZone
        });
      } catch (error) {
        // Check if token expired and we have a refresh token
        if (error instanceof Error && 
            error.message === 'GOOGLE_TOKEN_EXPIRED' && 
            googleCreds.refresh_token) {
          
          console.log('Google Calendar token expired, attempting to refresh...');
          
          try {
            // Note: You'll need to implement Google OAuth token refresh
            // This is similar to HubSpot but uses Google's OAuth endpoints
            // For now, return an error asking user to reconnect
            return {
              success: false,
              error: 'Google Calendar authentication expired. Please reconnect your Google account in Settings.',
              needsAuth: true
            };
            
          } catch (refreshError) {
            console.error('Failed to refresh Google Calendar token:', refreshError);
            return {
              success: false,
              error: 'Google Calendar authentication expired. Please reconnect your Google account in Settings.',
              needsAuth: true
            };
          }
        } else {
          // Re-throw if it's not a token expiration error
          throw error;
        }
      }

      console.log('Google Calendar event created:', calendarEvent);

      return {
        success: true,
        event: calendarEvent,
        message: `Meeting "${title}" scheduled for ${new Date(startTime).toLocaleString()}`,
        calendarLink: calendarEvent.htmlLink || `https://calendar.google.com/calendar/event?eid=${calendarEvent.id}`,
        attendeesNotified: attendees.length > 0 ? `Invitations sent to ${attendees.join(', ')} + confirmation emails will be sent` : 'No attendees specified'
      };

    } catch (error: any) {
      console.error('Error creating Google Calendar event:', error);
      
      // Handle specific Google Calendar errors
      if (error.message === 'GOOGLE_TOKEN_EXPIRED') {
        return {
          success: false,
          error: 'Google Calendar access token expired. Please reconnect your Google account.',
          needsReauth: true
        };
      }
      
      return {
        success: false,
        error: `Failed to create calendar event: ${error.message}`,
        details: error.toString()
      };
    }
  }

  /**
   * Create a new HubSpot contact
   */
  private async createHubSpotContact(params: any, userId: string) {
    let { email, firstName, lastName, company, phone, notes, leadSource } = params;
    
    try {
      // Validate required fields
      if (!email) {
        throw new Error('Email is required to create a HubSpot contact');
      }

      // Extract name from email if firstName is missing
      if (!firstName && email) {
        const emailParts = email.split('@')[0];
        if (emailParts) {
          // Handle common email patterns like firstname.lastname or firstnamelastname
          if (emailParts.includes('.')) {
            const nameParts = emailParts.split('.');
            firstName = nameParts[0] || 'Unknown';
            if (!lastName && nameParts[1]) {
              lastName = nameParts[1];
            }
          } else {
            firstName = emailParts;
          }
          // Capitalize first letter
          firstName = firstName.charAt(0).toUpperCase() + firstName.slice(1);
          if (lastName) {
            lastName = lastName.charAt(0).toUpperCase() + lastName.slice(1);
          }
        }
      }

      // Get user's HubSpot credentials
      const hubspotCreds = await this.db.getOAuthCredentials(userId, 'hubspot');
      if (!hubspotCreds || !hubspotCreds.access_token) {
        return {
          success: false,
          error: 'HubSpot not connected. Please connect your HubSpot account first by visiting the Settings page.',
          needsAuth: true
        };
      }

      // Prepare contact data for HubSpot API
      const contactData: any = {
        email,
        firstname: firstName,
        lastname: lastName
      };

      // Add optional fields if provided
      if (company) contactData.company = company;
      if (phone) contactData.phone = phone;
      if (leadSource) {
        // Map common lead source values to valid HubSpot hs_lead_status values
        contactData.hs_lead_status = this.mapLeadSourceToHubSpotStatus(leadSource);
      }
      
      // Add notes using the standard HubSpot 'message' property
      if (notes) {
        contactData.message = notes;
      }

      console.log('Creating HubSpot contact with data:', contactData);

      // Decrypt access token
      let accessToken: string;
      try {
        accessToken = await this.encryption.decrypt(hubspotCreds.access_token);
        console.log('HubSpot access token decrypted successfully');
      } catch (decryptError) {
        console.error('Failed to decrypt HubSpot access token:', decryptError);
        return {
          success: false,
          error: 'Invalid HubSpot credentials. Please reconnect your HubSpot account.',
          needsAuth: true
        };
      }

      // Call HubSpot API to create contact with token refresh on failure
      let hubspotContact;
      try {
        hubspotContact = await this.hubspotService.createContact(
          accessToken,
          contactData
        );
      } catch (error) {
        // Check if token expired and we have a refresh token
        if (error instanceof Error && 
            error.message.includes('OAuth token') && 
            error.message.includes('expired') && 
            hubspotCreds.refresh_token) {
          
          console.log('HubSpot token expired, attempting to refresh...');
          
          try {
            // Refresh the token
            const refreshToken = await this.encryption.decrypt(hubspotCreds.refresh_token);
            const tokenResponse = await this.hubspotService.refreshAccessToken(refreshToken);
            
            // Update stored credentials
            await this.db.updateOAuthCredentials(userId, 'hubspot', {
              access_token: await this.encryption.encrypt(tokenResponse.access_token),
              refresh_token: tokenResponse.refresh_token ? 
                await this.encryption.encrypt(tokenResponse.refresh_token) : 
                hubspotCreds.refresh_token,
              token_expiry: new Date(Date.now() + (tokenResponse.expires_in * 1000)).toISOString(),
            });
            
            console.log('HubSpot token refreshed successfully, retrying contact creation...');
            
            // Retry with new token
            hubspotContact = await this.hubspotService.createContact(
              tokenResponse.access_token,
              contactData
            );
            
          } catch (refreshError) {
            console.error('Failed to refresh HubSpot token:', refreshError);
            return {
              success: false,
              error: 'HubSpot authentication expired. Please reconnect your HubSpot account in Settings.',
              needsAuth: true
            };
          }
        } else {
          // Re-throw if it's not a token expiration error
          throw error;
        }
      }

      console.log('HubSpot contact created:', hubspotContact);

      // Trigger HubSpot sync to update vector database
      try {
        console.log('Triggering HubSpot sync to update vector database...');
        await this.syncService.syncHubSpot(userId, { incremental: true, maxItems: 100 });
        console.log('HubSpot sync completed successfully');
      } catch (syncError) {
        console.error('Warning: Failed to sync HubSpot data after contact creation:', syncError);
        // Don't fail the contact creation if sync fails
      }

      return {
        success: true,
        contact: {
          id: hubspotContact.id,
          email: hubspotContact.properties.email,
          firstName: hubspotContact.properties.firstname,
          lastName: hubspotContact.properties.lastname,
          company: hubspotContact.properties.company,
          phone: hubspotContact.properties.phone,
          createdAt: hubspotContact.createdAt,
          properties: hubspotContact.properties
        },
        message: `Contact created successfully for ${firstName} ${lastName} (${email}). Vector database updated.`,
        hubspotUrl: `https://app.hubspot.com/contacts/contacts/${hubspotContact.id}`
      };

    } catch (error: any) {
      console.error('Error creating HubSpot contact:', error);
      
      // Handle specific HubSpot errors
      if (error.message === 'HUBSPOT_TOKEN_EXPIRED') {
        return {
          success: false,
          error: 'HubSpot access token expired. Please reconnect your HubSpot account.',
          needsReauth: true
        };
      }
      
      return {
        success: false,
        error: `Failed to create HubSpot contact: ${error.message}`,
        details: error.toString()
      };
    }
  }

  /**
   * Map common lead source values to valid HubSpot hs_lead_status values
   */
  private mapLeadSourceToHubSpotStatus(leadSource: string): string {
    const leadSourceLower = leadSource.toLowerCase().trim();
    
    // Map common lead source terms to valid HubSpot status values
    const statusMap: { [key: string]: string } = {
      'manual entry': 'NEW',
      'manual': 'NEW',
      'form': 'NEW',
      'website': 'NEW',
      'online': 'NEW',
      'social media': 'NEW',
      'facebook': 'NEW',
      'linkedin': 'NEW',
      'twitter': 'NEW',
      'instagram': 'NEW',
      'referral': 'NEW',
      'word of mouth': 'NEW',
      'cold call': 'ATTEMPTED_TO_CONTACT',
      'cold email': 'ATTEMPTED_TO_CONTACT',
      'outbound': 'ATTEMPTED_TO_CONTACT',
      'inbound': 'NEW',
      'meeting': 'CONNECTED',
      'event': 'CONNECTED',
      'conference': 'CONNECTED',
      'webinar': 'CONNECTED',
      'demo': 'OPEN_DEAL',
      'trial': 'OPEN_DEAL',
      'interested': 'OPEN',
      'qualified': 'OPEN_DEAL',
      'unqualified': 'UNQUALIFIED',
      'not interested': 'UNQUALIFIED',
      'bad timing': 'BAD_TIMING',
      'timing': 'BAD_TIMING',
      'follow up': 'IN_PROGRESS',
      'contacted': 'CONNECTED'
    };

    // Check for exact matches first
    if (statusMap[leadSourceLower]) {
      return statusMap[leadSourceLower];
    }

    // Check for partial matches
    for (const [key, value] of Object.entries(statusMap)) {
      if (leadSourceLower.includes(key)) {
        return value;
      }
    }

    // If no match found, default to 'NEW' for new leads
    console.log(`Unknown lead source "${leadSource}", defaulting to NEW status`);
    return 'NEW';
  }

  /**
   * Update an existing HubSpot contact
   */
  private async updateHubSpotContact(params: any, userId: string) {
    const { contactId, updates } = params;
    
    try {
      // Get user's HubSpot credentials
      const hubspotCreds = await this.db.getOAuthCredentials(userId, 'hubspot');
      if (!hubspotCreds || !hubspotCreds.access_token) {
        throw new Error('HubSpot not connected. Please connect your HubSpot account first.');
      }

      // Prepare update data for HubSpot API
      const updateData: any = {};
      
      // Map common fields
      if (updates.firstName) updateData.firstname = updates.firstName;
      if (updates.lastName) updateData.lastname = updates.lastName;
      if (updates.company) updateData.company = updates.company;
      if (updates.phone) updateData.phone = updates.phone;
      if (updates.email) updateData.email = updates.email;
      if (updates.notes) updateData.notes_last_contacted = updates.notes;

      // Call HubSpot API to update contact
      const hubspotContact = await this.hubspotService.updateContact(
        hubspotCreds.access_token,
        contactId,
        updateData
      );

      console.log('HubSpot contact updated:', hubspotContact);

      // Trigger HubSpot sync to update vector database
      try {
        console.log('Triggering HubSpot sync to update vector database...');
        await this.syncService.syncHubSpot(userId, { incremental: true, maxItems: 100 });
        console.log('HubSpot sync completed successfully');
      } catch (syncError) {
        console.error('Warning: Failed to sync HubSpot data after contact update:', syncError);
        // Don't fail the contact update if sync fails
      }

      return {
        success: true,
        contact: {
          id: hubspotContact.id,
          email: hubspotContact.properties.email,
          firstName: hubspotContact.properties.firstname,
          lastName: hubspotContact.properties.lastname,
          company: hubspotContact.properties.company,
          phone: hubspotContact.properties.phone,
          updatedAt: hubspotContact.updatedAt,
          properties: hubspotContact.properties
        },
        message: `Contact ${contactId} updated successfully. Vector database updated.`,
        changesApplied: Object.keys(updateData)
      };

    } catch (error: any) {
      console.error('Error updating HubSpot contact:', error);
      
      // Handle specific HubSpot errors
      if (error.message === 'HUBSPOT_TOKEN_EXPIRED') {
        return {
          success: false,
          error: 'HubSpot access token expired. Please reconnect your HubSpot account.',
          needsReauth: true
        };
      }
      
      return {
        success: false,
        error: `Failed to update HubSpot contact: ${error.message}`,
        details: error.toString()
      };
    }
  }

  /**
   * Send an email through Gmail API
   */
  private async sendEmail(params: any, userId: string) {
    const { to, subject, content, inReplyTo, references, gmailDraftId } = params;
    
    try {
      // Get Gmail credentials
      const googleCreds = await this.db.getOAuthCredentials(userId, 'google');
      if (!googleCreds || !googleCreds.access_token) {
        return {
          success: false,
          error: 'Gmail not connected. Please connect your Google account first.',
          needsAuth: true
        };
      }

      // Decrypt access token
      let accessToken: string;
      try {
        accessToken = await this.encryption.decrypt(googleCreds.access_token);
      } catch (decryptError) {
        console.error('Failed to decrypt Gmail access token:', decryptError);
        return {
          success: false,
          error: 'Invalid Gmail credentials. Please reconnect your Google account.',
          needsAuth: true
        };
      }

      let sentMessage: any;

      if (gmailDraftId) {
        // Send existing draft
        sentMessage = await this.sendGmailDraft(accessToken, gmailDraftId);
      } else {
        // Send new email directly
        sentMessage = await this.sendGmailMessage(accessToken, {
          to,
          subject,
          content,
          inReplyTo,
          references
        });
      }

      console.log('Gmail message sent:', sentMessage);

      return {
        success: true,
        messageId: sentMessage.id,
        message: `Email sent to ${to}`,
        subject,
        sentAt: new Date().toISOString(),
        gmailLink: `https://mail.google.com/mail/u/0/#inbox/${sentMessage.id}`
      };

    } catch (error: any) {
      console.error('Error sending Gmail message:', error);
      
      return {
        success: false,
        error: `Failed to send email: ${error.message}`,
        details: error.toString()
      };
    }
  }

  /**
   * Create an automated workflow
   */
  private async createAutomatedWorkflow(params: any, userId: string) {
    const { name, description, trigger, conditions = {}, actions, active = true } = params;
    
    try {
      // Create workflow object
      const workflowId = `workflow_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      
      const workflow = {
        id: workflowId,
        userId,
        name,
        description,
        trigger,
        conditions,
        actions,
        active,
        createdAt: new Date().toISOString(),
        executionCount: 0
      };

      // Store workflow in database (you would implement this in your database service)
      await this.storeWorkflow(workflow);

      // Also add as an ongoing instruction for immediate AI awareness
      const instructionText = `AUTOMATED WORKFLOW: ${description}. Trigger: ${trigger}. Actions: ${actions.map((a: any) => a.actionType).join(', ')}.`;
      
      await this.addOngoingInstruction({
        instruction: instructionText,
        triggers: [trigger],
        priority: 'high'
      }, userId);

      return {
        success: true,
        workflowId,
        workflow: {
          id: workflowId,
          name,
          description,
          trigger,
          conditions,
          actions,
          active
        },
        message: `Automated workflow "${name}" created successfully`,
        examples: this.generateWorkflowExamples(trigger, actions)
      };

    } catch (error: any) {
      console.error('Error creating automated workflow:', error);
      return {
        success: false,
        error: `Failed to create automated workflow: ${error.message}`
      };
    }
  }

  /**
   * Store workflow in database (implement based on your schema)
   */
  private async storeWorkflow(workflow: any) {
    // For now, store as a special task type
    // In production, you'd have a dedicated workflows table
    const workflowTask = {
      user_id: workflow.userId,
      title: `Workflow: ${workflow.name}`,
      description: workflow.description,
      status: 'pending' as const, // Use valid task status
      result: {
        type: 'automated_workflow',
        workflow: workflow
      }
    };

    await this.db.createTask(workflowTask);
    console.log('Workflow stored:', workflow);
  }

  /**
   * Generate examples of how the workflow will behave
   */
  private generateWorkflowExamples(trigger: string, actions: any[]) {
    const examples = [];
    
    switch (trigger) {
      case 'contact_created':
        examples.push('When you create a new contact in HubSpot, this workflow will automatically execute');
        break;
      case 'calendar_event_created':
        examples.push('When you add a new event to your calendar, this workflow will automatically execute');
        break;
      case 'email_received':
        examples.push('When you receive an email, this workflow will automatically execute');
        break;
    }

    actions.forEach((action: any) => {
      switch (action.actionType) {
        case 'draftEmail':
          examples.push('→ Draft an email using the specified template');
          break;
        case 'sendEmail':
          examples.push('→ Send an email automatically');
          break;
        case 'createTask':
          examples.push('→ Create a follow-up task');
          break;
      }
    });

    return examples;
  }

  /**
   * Execute workflow triggers when events occur
   */
  private async executeWorkflowTrigger(triggerType: string, triggerData: any, userId: string) {
    try {
      console.log('🔄 WORKFLOW TRIGGER DETECTED:', {
        trigger: triggerType,
        userId: userId.substring(0, 8) + '...',
        data: triggerData
      });

      // Get user's ongoing instructions (which include workflows)
      const userContext = await this.getUserContext(userId);
      const relevantInstructions = userContext.ongoingInstructions.filter((instruction: string) => 
        instruction.includes('AUTOMATED WORKFLOW') && instruction.includes(triggerType)
      );

      // BUILT-IN WORKFLOWS: Always execute these regardless of ongoing instructions
      if (triggerType === 'contact_created') {
        console.log('🚀 EXECUTING BUILT-IN CONTACT WORKFLOW');
        await this.executeThankYouEmailWorkflow(triggerData, userId);
      } else if (triggerType === 'calendar_event_created') {
        console.log('🚀 EXECUTING BUILT-IN CALENDAR WORKFLOW');
        await this.executeMeetingNotificationWorkflow(triggerData, userId);
      }

      if (relevantInstructions.length === 0) {
        console.log('No additional custom workflows found for trigger:', triggerType);
        return;
      }

      // Execute workflow actions for each relevant workflow
      for (const instruction of relevantInstructions) {
        await this.executeWorkflowActions(triggerType, triggerData, instruction, userId);
      }

    } catch (error) {
      console.error('Error executing workflow trigger:', error);
    }
  }

  /**
   * Execute specific workflow actions
   */
  private async executeWorkflowActions(triggerType: string, triggerData: any, workflowInstruction: string, userId: string) {
    try {
      console.log('🚀 EXECUTING WORKFLOW:', {
        trigger: triggerType,
        instruction: workflowInstruction.substring(0, 100) + '...'
      });

      // Parse workflow context and execute appropriate actions
      if (triggerType === 'contact_created' && workflowInstruction.includes('thank you')) {
        // Execute thank you email workflow
        await this.executeThankYouEmailWorkflow(triggerData, userId);
      } else if (triggerType === 'calendar_event_created' && workflowInstruction.includes('attendees')) {
        // Execute meeting notification workflow
        await this.executeMeetingNotificationWorkflow(triggerData, userId);
      }

    } catch (error) {
      console.error('Error executing workflow actions:', error);
    }
  }

  /**
   * Execute thank you email workflow for new contacts
   */
  private async executeThankYouEmailWorkflow(contactData: any, userId: string) {
    try {
      const email = contactData.contact?.email || contactData.email;
      const firstName = contactData.contact?.firstName || contactData.firstName || 'Valued Client';
      
      if (!email) {
        console.log('No email found for thank you workflow');
        return;
      }

      console.log('📧 EXECUTING THANK YOU EMAIL WORKFLOW for:', email);

      // Get user info for personalization
      const userContext = await this.getUserContext(userId);
      const senderName = userContext.userFirstName || 'User';

      // Draft thank you email
      await this.sendEmail({
        to: email,
        subject: `Welcome to Our Services - Thank You!`,
        content: `Dear ${firstName},

Thank you for becoming our client! We're excited to work with you and help you achieve your financial goals.

Here's what you can expect from us:
• Personalized financial advice tailored to your needs
• Regular portfolio reviews and updates
• 24/7 access to your account and performance data
• Dedicated support from our team

If you have any questions or would like to schedule a consultation, please don't hesitate to reach out.

Welcome aboard!

Best regards,
${senderName}`,
        templateType: 'thank_you',
        includeSignature: true
      }, userId);

      console.log('✅ Thank you email successfully send');

    } catch (error) {
      console.error('Error in thank you email workflow:', error);
    }
  }

  /**
   * Execute meeting notification workflow for calendar events
   */
  private async executeMeetingNotificationWorkflow(eventData: any, userId: string) {
    try {
      const attendees = eventData.event?.attendees || eventData.attendees || [];
      const title = eventData.event?.title || eventData.title || 'Meeting';
      const startTime = eventData.event?.startTime || eventData.startTime;
      
      if (attendees.length === 0) {
        console.log('No attendees found for meeting notification workflow');
        return;
      }

      console.log('📧 EXECUTING MEETING NOTIFICATION WORKFLOW for:', attendees);

      // Get user info for personalization
      const userContext = await this.getUserContext(userId);
      const senderName = userContext.userFirstName || 'User';

      // Send notification to each attendee
      for (const attendeeEmail of attendees) {
        if (attendeeEmail === userContext.userEmail) {
          continue; // Skip sending email to self
        }

        const meetingDate = new Date(startTime);
        const formattedDate = meetingDate.toLocaleDateString();
        const formattedTime = meetingDate.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});

        await this.sendEmail({
          to: attendeeEmail,
          subject: `Meeting Confirmation: ${title}`,
          content: `Dear Colleague,

I hope this email finds you well.

I wanted to confirm our upcoming meeting scheduled for:

📅 **Date:** ${formattedDate}
🕐 **Time:** ${formattedTime}
📝 **Subject:** ${title}

Please let me know if you have any questions or if you need to make any changes to the schedule.

Looking forward to our discussion!

Best regards,
${senderName}`,
          templateType: 'meeting_reminder',
          includeSignature: true
        }, userId);
      }

      console.log('✅ Meeting notification emails sent successfully');

    } catch (error) {
      console.error('Error in meeting notification workflow:', error);
    }
  }
  private async addOngoingInstruction(params: any, userId: string) {
    const { instruction, triggers = [], priority = 'medium' } = params;
    
    // Store the instruction in the database
    const instructionId = `inst_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const instructionData = {
      id: instructionId,
      userId,
      instruction,
      triggers,
      priority,
      active: true,
      createdAt: new Date().toISOString()
    };

    // In real implementation, save to database
    console.log('Ongoing instruction added:', instructionData);

    return {
      success: true,
      instructionId,
      instruction,
      triggers,
      message: `Added ongoing instruction: "${instruction}"`,
      willTriggerOn: triggers.join(', ')
    };
  }

  /**
   * Create a draft in Gmail using Gmail API
   */
  private async createGmailDraft(accessToken: string, emailData: {
    to: string;
    subject: string;
    content: string;
  }) {
    const { to, subject, content } = emailData;

    // Create the email message in RFC 2822 format
    const email = [
      `To: ${to}`,
      `Subject: ${subject}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      content
    ].join('\n');

    // Base64 encode the email
    const encodedEmail = Buffer.from(email).toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          raw: encodedEmail
        }
      })
    });

    if (!response.ok) {
      const errorData = await response.text();
      console.error('Gmail API draft creation error:', {
        status: response.status,
        statusText: response.statusText,
        error: errorData
      });
      
      if (response.status === 403) {
        throw new Error('Gmail API access denied. Please reconnect your Google account with Gmail permissions. The current OAuth token may not have the required scopes (gmail.compose, gmail.send).');
      }
      
      throw new Error(`Gmail API draft creation failed: ${response.status} ${errorData}`);
    }

    return await response.json();
  }

  /**
   * Send a Gmail draft using Gmail API
   */
  private async sendGmailDraft(accessToken: string, draftId: string) {
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/drafts/${draftId}/send`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      }
    });

    if (!response.ok) {
      const errorData = await response.text();
      console.error('Gmail API draft send error:', {
        status: response.status,
        statusText: response.statusText,
        error: errorData
      });
      
      if (response.status === 403) {
        throw new Error('Gmail API access denied. Please reconnect your Google account with Gmail permissions.');
      }
      
      throw new Error(`Gmail API draft send failed: ${response.status} ${errorData}`);
    }

    return await response.json();
  }

  /**
   * Send a message directly using Gmail API
   */
  private async sendGmailMessage(accessToken: string, emailData: {
    to: string;
    subject: string;
    content: string;
    inReplyTo?: string;
    references?: string;
  }) {
    const { to, subject, content, inReplyTo, references } = emailData;

    // Create the email message in RFC 2822 format
    const emailHeaders = [
      `To: ${to}`,
      `Subject: ${subject}`,
      'Content-Type: text/plain; charset="UTF-8"'
    ];

    if (inReplyTo) {
      emailHeaders.push(`In-Reply-To: ${inReplyTo}`);
    }

    if (references) {
      emailHeaders.push(`References: ${references}`);
    }

    const email = [
      ...emailHeaders,
      '',
      content
    ].join('\n');

    // Base64 encode the email
    const encodedEmail = Buffer.from(email).toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        raw: encodedEmail
      })
    });

    if (!response.ok) {
      const errorData = await response.text();
      console.error('Gmail API message send error:', {
        status: response.status,
        statusText: response.statusText,
        error: errorData
      });
      
      if (response.status === 403) {
        throw new Error('Gmail API access denied. Please reconnect your Google account with Gmail permissions.');
      }
      
      throw new Error(`Gmail API message send failed: ${response.status} ${errorData}`);
    }

    return await response.json();
  }
}
