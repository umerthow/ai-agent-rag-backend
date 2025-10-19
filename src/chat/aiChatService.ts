import OpenAI from 'openai';
import { DatabaseService } from '../database/supabase';
import { RAGService } from './rag';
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

  constructor(private env: Env) {
    this.openai = new OpenAI({
      apiKey: env.OPENAI_API_KEY,
    });
    this.ragService = new RAGService(env);
    this.db = new DatabaseService(env);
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

      // 4. Prepare context for AI
      const contextString = this.buildContextString(ragResults, userContext);

      // 5. Define available tools
      const tools = this.getAvailableTools();

      // 6. Call OpenAI with function calling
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
        tool_choice: 'auto',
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
        // Ensure session exists before saving messages
        await this.ensureSession(sessionId, userId, 'AI Chat Session');
        await this.saveMessage(sessionId, message, 'user');
        await this.saveMessage(sessionId, response, 'assistant');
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
          description: 'Get available time slots from Google Calendar for scheduling',
          parameters: {
            type: 'object',
            properties: {
              startDate: { type: 'string', format: 'date', description: 'Start date to check availability' },
              endDate: { type: 'string', format: 'date', description: 'End date to check availability' },
              duration: { type: 'number', description: 'Meeting duration in minutes' },
              workingHours: {
                type: 'object',
                properties: {
                  startTime: { type: 'string', description: 'Start of working hours (e.g., "09:00")' },
                  endTime: { type: 'string', description: 'End of working hours (e.g., "17:00")' }
                }
              }
            },
            required: ['startDate', 'endDate', 'duration']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'createCalendarEvent',
          description: 'Create a new event in Google Calendar',
          parameters: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Event title' },
              description: { type: 'string', description: 'Event description' },
              startTime: { type: 'string', format: 'date-time', description: 'Event start time' },
              endTime: { type: 'string', format: 'date-time', description: 'Event end time' },
              attendees: {
                type: 'array',
                items: { type: 'string', format: 'email' },
                description: 'List of attendee email addresses'
              },
              location: { type: 'string', description: 'Event location' }
            },
            required: ['title', 'startTime', 'endTime']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'createHubSpotContact',
          description: 'Create a new contact in HubSpot CRM',
          parameters: {
            type: 'object',
            properties: {
              email: { type: 'string', format: 'email', description: 'Contact email address' },
              firstName: { type: 'string', description: 'Contact first name' },
              lastName: { type: 'string', description: 'Contact last name' },
              company: { type: 'string', description: 'Contact company' },
              phone: { type: 'string', description: 'Contact phone number' },
              notes: { type: 'string', description: 'Notes about the contact' },
              leadSource: { type: 'string', description: 'How did we get this contact' }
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
          description: 'Draft an email with personalized content based on context',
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
                description: 'Suggested meeting times to include'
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
          name: 'addOngoingInstruction',
          description: 'Add a new ongoing instruction that the AI should follow',
          parameters: {
            type: 'object',
            properties: {
              instruction: { type: 'string', description: 'The instruction to add' },
              triggers: {
                type: 'array',
                items: { 
                  type: 'string',
                  enum: ['email_received', 'calendar_event_created', 'contact_added', 'deal_updated']
                },
                description: 'Events that should trigger this instruction'
              },
              priority: { type: 'string', enum: ['low', 'medium', 'high'] }
            },
            required: ['instruction', 'triggers']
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
      
      case 'addOngoingInstruction':
        return await this.addOngoingInstruction(parameters, userId);
      
      case 'analyzeDeals':
        return await this.analyzeDeals(parameters, userId);
      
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
    
    // Build search filters for HubSpot contacts
    const searchFilters = {
      sources: ['hubspot' as const],
      hubspotTypes: ['contact' as const],
      ...filters
    };

    const results = await this.ragService.searchSimilarContent(
      query,
      userId,
      10,
      searchFilters
    );

    return {
      contacts: results.map(r => ({
        id: r.id,
        name: r.metadata?.firstname + ' ' + r.metadata?.lastname || 'Unknown',
        email: r.metadata?.email,
        company: r.metadata?.company,
        phone: r.metadata?.phone,
        similarity: r.similarity,
        lastContact: r.metadata?.last_modified
      })),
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
   * Draft an email with personalized content
   */
  private async draftEmail(params: any, userId: string) {
    const { to, subject, content, context, includeSignature = true } = params;
    
    // Get user's email signature and preferences
    const user = await this.db.getUserById(userId);
    
    let emailContent = content;
    
    // Add signature if requested
    if (includeSignature && user?.preferences?.emailSignature) {
      emailContent += '\n\n' + user.preferences.emailSignature;
    }

    // Save draft
    const draft = {
      userId,
      to,
      subject,
      content: emailContent,
      context,
      status: 'draft',
      createdAt: new Date().toISOString()
    };

    // Store in database or return for user approval
    return {
      draft,
      preview: {
        to,
        subject,
        content: emailContent
      },
      needsApproval: true
    };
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
   * Get user context including ongoing instructions
   */
  private async getUserContext(userId: string) {
    try {
      // Get user preferences and ongoing instructions
      const user = await this.db.getUserById(userId);
      return {
        ongoingInstructions: user?.preferences?.ongoingInstructions || [],
        preferences: user?.preferences || {},
        timezone: user?.preferences?.timezone || 'UTC'
      };
    } catch (error) {
      console.error('Error getting user context:', error);
      return {
        ongoingInstructions: [],
        preferences: {},
        timezone: 'UTC'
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
    return `You are an advanced AI Financial Assistant with comprehensive access to Gmail, Google Calendar, and HubSpot CRM. You are extremely proactive, intelligent, and capable of handling complex multi-step workflows autonomously.

## YOUR CORE CAPABILITIES:
🔍 **Search & Analysis**: Access to emails, calendar events, contacts, and deals
📅 **Calendar Management**: Check availability, schedule meetings, create events
👥 **Contact Management**: Create/update HubSpot contacts and deals
📧 **Email Automation**: Draft, send, and manage email communications
🎯 **Task Automation**: Create and execute complex multi-step workflows
🧠 **Memory & Learning**: Remember ongoing instructions and user preferences

## AVAILABLE TOOLS:
- **searchContacts, searchEmails, searchCalendarEvents**: Find relevant information
- **getAvailableTimeSlots, createCalendarEvent**: Calendar management
- **createHubSpotContact, updateHubSpotContact**: CRM management  
- **draftEmail, sendEmail**: Email communications
- **createTask**: Create multi-step automated workflows
- **addOngoingInstruction**: Learn new behavioral patterns
- **analyzeDeals, scheduleFollowUp**: Business intelligence and follow-ups

## ADVANCED BEHAVIORAL PATTERNS:

### 🤖 PROACTIVE AUTOMATION:
When someone requests scheduling (e.g., "Schedule an appointment with Sara Smith"):
1. **Search for Sara**: Use searchContacts AND searchEmails to find all information
2. **Check availability**: Use getAvailableTimeSlots to find open times
3. **Draft personalized email**: Include context from previous interactions, suggest 3-4 specific time slots
4. **Create task**: Set up automated follow-up sequence that:
   - Waits for response
   - If they accept a time → createCalendarEvent + updateHubSpotContact with meeting notes
   - If they reject times → getAvailableTimeSlots with different dates + send new options
   - If no response in 3 days → send gentle follow-up

### 📝 ONGOING INSTRUCTIONS MEMORY:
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

### 🔮 PROACTIVE INTELLIGENCE:
When processing webhooks or user requests:
1. **Always search first**: Get full context from emails, contacts, calendar
2. **Think multi-step**: Break complex requests into automated workflows
3. **Be contextually aware**: Reference previous interactions and relationships
4. **Handle edge cases**: Use createTask for scenarios requiring human approval
5. **Learn and adapt**: Use addOngoingInstruction when patterns emerge

${contextString}

## RESPONSE GUIDELINES:
1. **🔍 Search results are your primary source**: If search results contain information, USE IT! Don't say "no information found" when results are present
2. **📊 Similarity scores matter**: Results with >40% similarity are relevant, >70% are highly relevant
3. **🎯 Be extremely specific**: Reference actual people, dates, emails, and events from the search results
4. **🤖 Create tasks for complex workflows**: Use createTask for multi-step processes
5. **📧 Draft before sending**: Always use draftEmail first for user approval
6. **🧠 Apply ongoing instructions**: Check every action against standing instructions
7. **⚡ Be proactive**: Suggest next steps and anticipate needs
8. **✅ Acknowledge what you found**: When presenting contact details, clearly state the information you discovered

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
      const dbMessages = await this.db.getChatHistory(sessionId, 10);
      // Convert database ChatMessage to our ChatMessage format
      return dbMessages.map(msg => ({
        id: msg.id,
        role: msg.role,
        content: msg.message || msg.bot_response || '',
        timestamp: msg.created_at,
        sessionId: msg.session_id
      }));
    } catch (error) {
      console.error('Error getting conversation history:', error);
      return [];
    }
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
  private async saveMessage(sessionId: string, content: string, role: 'user' | 'assistant'): Promise<void> {
    try {
      // Save the message
      await this.db.createChatMessage({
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
    
    // In a real implementation, this would call Google Calendar API
    // For now, we'll simulate by searching RAG data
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
      count: results.length
    };
  }

  /**
   * Get available time slots from Google Calendar
   */
  private async getAvailableTimeSlots(params: any, userId: string) {
    const { startDate, endDate, duration = 60, workingHours } = params;
    
    // Get user's calendar preferences
    const user = await this.db.getUserById(userId);
    const defaultWorkingHours = {
      startTime: workingHours?.startTime || user?.preferences?.workingHours?.start || '09:00',
      endTime: workingHours?.endTime || user?.preferences?.workingHours?.end || '17:00'
    };

    // In real implementation, call Google Calendar API to get busy times
    // For now, simulate available slots
    const availableSlots = [];
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      // Skip weekends
      if (d.getDay() === 0 || d.getDay() === 6) continue;
      
      // Generate slots during working hours
      const workStart = new Date(d);
      const [startHour, startMin] = defaultWorkingHours.startTime.split(':');
      workStart.setHours(parseInt(startHour), parseInt(startMin), 0, 0);
      
      const workEnd = new Date(d);
      const [endHour, endMin] = defaultWorkingHours.endTime.split(':');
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
      totalCount: availableSlots.length
    };
  }

  /**
   * Create a new calendar event
   */
  private async createCalendarEvent(params: any, userId: string) {
    const { title, description, startTime, endTime, attendees = [], location } = params;
    
    // In real implementation, this would call Google Calendar API
    // For now, simulate event creation
    const eventId = `cal_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const event = {
      id: eventId,
      title,
      description,
      startTime,
      endTime,
      attendees,
      location,
      creator: userId,
      status: 'confirmed',
      created: new Date().toISOString()
    };

    // Store in database or external calendar system
    console.log('Calendar event created:', event);

    return {
      success: true,
      event,
      message: `Meeting "${title}" scheduled for ${new Date(startTime).toLocaleString()}`,
      calendarLink: `https://calendar.google.com/calendar/event?eid=${eventId}`
    };
  }

  /**
   * Create a new HubSpot contact
   */
  private async createHubSpotContact(params: any, userId: string) {
    const { email, firstName, lastName, company, phone, notes, leadSource } = params;
    
    // In real implementation, this would call HubSpot API
    // For now, simulate contact creation
    const contactId = `hs_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const contact = {
      id: contactId,
      email,
      firstName,
      lastName,
      company,
      phone,
      notes,
      leadSource,
      createdBy: userId,
      createdAt: new Date().toISOString(),
      properties: {
        email,
        firstname: firstName,
        lastname: lastName,
        company,
        phone,
        notes,
        lead_source: leadSource
      }
    };

    console.log('HubSpot contact created:', contact);

    return {
      success: true,
      contact,
      message: `Contact created for ${firstName} ${lastName} (${email})`,
      hubspotUrl: `https://app.hubspot.com/contacts/contacts/${contactId}`
    };
  }

  /**
   * Update an existing HubSpot contact
   */
  private async updateHubSpotContact(params: any, userId: string) {
    const { contactId, updates } = params;
    
    // In real implementation, this would call HubSpot API
    // For now, simulate contact update
    const updatedContact = {
      id: contactId,
      ...updates,
      lastModified: new Date().toISOString(),
      modifiedBy: userId
    };

    console.log('HubSpot contact updated:', updatedContact);

    return {
      success: true,
      contact: updatedContact,
      message: `Contact ${contactId} updated successfully`,
      changesApplied: Object.keys(updates)
    };
  }

  /**
   * Send an email through Gmail API
   */
  private async sendEmail(params: any, userId: string) {
    const { to, subject, content, inReplyTo, references } = params;
    
    // In real implementation, this would call Gmail API
    // For now, simulate email sending
    const messageId = `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const emailData = {
      id: messageId,
      to,
      subject,
      content,
      inReplyTo,
      references,
      from: userId, // Should be user's email
      sentAt: new Date().toISOString(),
      status: 'sent'
    };

    console.log('Email sent:', emailData);

    return {
      success: true,
      messageId,
      message: `Email sent to ${to}`,
      subject,
      sentAt: emailData.sentAt
    };
  }

  /**
   * Add an ongoing instruction for the AI to follow
   */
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
}
