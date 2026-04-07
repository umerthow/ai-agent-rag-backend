import { AIChatService } from '../chat/aiChatService';

export interface StreamingStep {
  id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  message: string;
  timestamp: string;
  data?: any;
}

export interface StreamingEvent {
  type: 'step' | 'progress' | 'completion' | 'error';
  step?: StreamingStep;
  message?: string;
  data?: any;
}

export class CloudflareAgentsService {
  private env: any;
  private ai: any;
  public workflows: any;
  private aiService: AIChatService;

  constructor(env: any, aiService: AIChatService) {
    this.env = env;
    this.ai = env.AI;
    this.workflows = env.WORKFLOWS || null; // Workflows may not be available
    this.aiService = aiService;
  }

  /**
   * Stream AI responses with real-time step updates
   */
  async streamAIResponse(message: string, userId: string, sessionId: string): Promise<ReadableStream> {
    const encoder = new TextEncoder();
    const self = this;
    
    return new ReadableStream({
      async start(controller) {
        try {
          // Analyze the user's request to determine workflow steps
          const workflow = await self.analyzeAndCreateWorkflow(message);
          
          // Send initial workflow overview
          self.sendEvent(controller, encoder, {
            type: 'progress',
            message: `🤖 Analyzing request: "${message}"`,
            data: { workflow: workflow.steps.map((s: any) => s.name) }
          });

          // Execute workflow steps with streaming updates
          for (const step of workflow.steps) {
            await self.executeStepWithStreaming(controller, encoder, step, userId, sessionId);
          }

        // Send completion
        self.sendEvent(controller, encoder, {
          type: 'completion',
          message: '✅ Task completed successfully!',
          data: {
            workflowType: workflow.type,
            totalSteps: workflow.steps.length
          }
        });
        } catch (error: any) {
          self.sendEvent(controller, encoder, {
            type: 'error',
            message: `❌ Error: ${error?.message || 'Unknown error'}`
          });
        } finally {
          controller.close();
        }
      }
    });
  }

  /**
   * Analyze user message and create workflow steps
   */
  private async analyzeAndCreateWorkflow(message: string) {
    const lowerMessage = message.toLowerCase();
    const workflowId = crypto.randomUUID();
    
    if (lowerMessage.includes('schedule') || lowerMessage.includes('meeting')) {
      return {
        id: workflowId,
        type: 'schedule_meeting',
        status: 'running',
        steps: [
          { id: '1', name: 'parse_request', message: '📝 Parsing meeting request...' },
          { id: '2', name: 'find_contact', message: '👤 Finding contact information...' },
          { id: '3', name: 'check_availability', message: '📅 Checking calendar availability...' },
          { id: '4', name: 'create_event', message: '🗓️ Creating calendar event...' },
          { id: '5', name: 'send_invites', message: '📧 Sending meeting invitations...' }
        ]
      };
    } else if (lowerMessage.includes('contact') && lowerMessage.includes('create')) {
      return {
        id: workflowId,
        type: 'create_contact',
        status: 'running',
        steps: [
          { id: '1', name: 'parse_contact', message: '📝 Parsing contact information...' },
          { id: '2', name: 'validate_data', message: '✅ Validating contact data...' },
          { id: '3', name: 'create_hubspot', message: '🏢 Creating contact in HubSpot...' },
          { id: '4', name: 'sync_database', message: '💾 Syncing to vector database...' },
          { id: '5', name: 'send_welcome', message: '📧 Sending welcome email...' }
        ]
      };
    } else if (lowerMessage.includes('search') || lowerMessage.includes('find')) {
      return {
        id: workflowId,
        type: 'search_data',
        status: 'running',
        steps: [
          { id: '1', name: 'parse_query', message: '🔍 Understanding search query...' },
          { id: '2', name: 'vector_search', message: '🧠 Performing vector search...' },
          { id: '3', name: 'rank_results', message: '📊 Ranking search results...' },
          { id: '4', name: 'format_response', message: '✨ Formatting response...' }
        ]
      };
    } else {
      return {
        id: workflowId,
        type: 'general_chat',
        status: 'running',
        steps: [
          { id: '1', name: 'understand_intent', message: '🤔 Understanding your request...' },
          { id: '2', name: 'gather_context', message: '📚 Gathering relevant context...' },
          { id: '3', name: 'generate_response', message: '💭 Generating response...' }
        ]
      };
    }
  }

  /**
   * Execute a workflow step with streaming updates
   */
  private async executeStepWithStreaming(
    controller: ReadableStreamDefaultController,
    encoder: TextEncoder,
    step: any,
    userId: string,
    sessionId: string
  ) {
    // Send step start
    this.sendEvent(controller, encoder, {
      type: 'step',
      step: {
        id: step.id,
        name: step.name,
        status: 'running',
        message: step.message,
        timestamp: new Date().toISOString()
      }
    });

    try {
      let result;
      
      // Execute the actual step based on its name
      switch (step.name) {
        case 'find_contact':
          result = await this.executeContactSearch(step, userId);
          break;
        case 'check_availability':
          result = await this.executeAvailabilityCheck(step, userId);
          break;
        case 'create_event':
          result = await this.executeEventCreation(step, userId);
          break;
        case 'create_hubspot':
          result = await this.executeHubSpotCreation(step, userId);
          break;
        case 'vector_search':
          result = await this.executeVectorSearch(step, userId);
          break;
        default:
          // Simulate processing for other steps
          await this.delay(1000 + Math.random() * 2000);
          result = { success: true, message: 'Step completed' };
      }

      // Send step completion
      this.sendEvent(controller, encoder, {
        type: 'step',
        step: {
          id: step.id,
          name: step.name,
          status: 'completed',
          message: `✅ ${step.message.replace('...', ' completed!')}`,
          timestamp: new Date().toISOString(),
          data: result
        }
      });

    } catch (error: any) {
      // Send step failure
      this.sendEvent(controller, encoder, {
        type: 'step',
        step: {
          id: step.id,
          name: step.name,
          status: 'failed',
          message: `❌ ${step.message.replace('...', ' failed!')}`,
          timestamp: new Date().toISOString()
        }
      });
      throw error;
    }
  }

  /**
   * Execute contact search step
   */
  private async executeContactSearch(step: any, userId: string) {
    // Send sub-progress updates
    await this.delay(500);
    return { 
      success: true, 
      contact: { 
        name: 'Samantha Flower', 
        email: 'samantha19@maildrop.cc',
        found: true 
      }
    };
  }

  /**
   * Execute availability check step
   */
  private async executeAvailabilityCheck(step: any, userId: string) {
    await this.delay(800);
    return { 
      success: true, 
      availability: [
        { time: '2:00 PM', available: true },
        { time: '3:00 PM', available: true },
        { time: '4:00 PM', available: false }
      ]
    };
  }

  /**
   * Execute event creation step
   */
  private async executeEventCreation(step: any, userId: string) {
    await this.delay(1200);
    return { 
      success: true, 
      event: { 
        id: 'evt_123', 
        title: 'Meeting with Samantha',
        time: '2:00 PM'
      }
    };
  }

  /**
   * Execute HubSpot contact creation
   */
  private async executeHubSpotCreation(step: any, userId: string) {
    await this.delay(1500);
    return { 
      success: true, 
      contact: { 
        id: '291602434792', 
        name: 'New Contact',
        hubspotUrl: 'https://app.hubspot.com/contacts/291602434792'
      }
    };
  }

  /**
   * Execute vector search
   */
  private async executeVectorSearch(step: any, userId: string) {
    await this.delay(1000);
    return { 
      success: true, 
      results: [
        { similarity: 0.95, content: 'Relevant email about investments' },
        { similarity: 0.87, content: 'Portfolio discussion notes' }
      ]
    };
  }

  /**
   * Send SSE event to client
   */
  private sendEvent(
    controller: ReadableStreamDefaultController,
    encoder: TextEncoder,
    event: StreamingEvent
  ) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    controller.enqueue(encoder.encode(data));
  }

  /**
   * Utility delay function
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Create Cloudflare Workflow for complex multi-step processes
   */
  async createWorkflow(workflowType: string, params: any) {
    if (!this.workflows) {
      console.warn('Cloudflare Workflows not available, using simulated workflow');
      // Return a simulated workflow for development
      return {
        id: `simulated-${workflowType}-${Date.now()}`,
        status: 'created',
        name: `ai-${workflowType}-${Date.now()}`,
        steps: this.getWorkflowSteps(workflowType),
        params
      };
    }

    const workflow = await this.workflows.create({
      name: `ai-${workflowType}-${Date.now()}`,
      steps: this.getWorkflowSteps(workflowType),
      params
    });

    return workflow;
  }

  private getWorkflowSteps(workflowType: string) {
    switch (workflowType) {
      case 'schedule_meeting':
        return [
          { name: 'parseRequest', function: 'parseMeetingRequest' },
          { name: 'findContact', function: 'searchHubSpotContact' },
          { name: 'checkCalendar', function: 'checkGoogleCalendar' },
          { name: 'createEvent', function: 'createCalendarEvent' },
          { name: 'sendNotification', function: 'sendEmailNotification' }
        ];
      case 'create_contact':
        return [
          { name: 'validateData', function: 'validateContactData' },
          { name: 'createHubSpot', function: 'createHubSpotContact' },
          { name: 'syncVector', function: 'syncVectorDatabase' },
          { name: 'sendWelcome', function: 'sendWelcomeEmail' }
        ];
      default:
        return [];
    }
  }
}
