import { AIChatService } from './aiChatService';

export interface StreamingStep {
  id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  message: string;
  timestamp: string;
  data?: any;
}

export class StreamingChatService {
  private chatService: AIChatService;

  constructor(env: any) {
    this.chatService = new AIChatService(env);
  }

  /**
   * Analyze the user message to determine appropriate workflow steps
   */
  public analyzeWorkflow(message: string): { steps: Array<{ id: string, name: string, message: string, duration?: number }> } {
    const lowerMessage = message.toLowerCase();
    const steps = [];

    // Contact-related requests
    if (lowerMessage.includes('contact') || lowerMessage.includes('find') || lowerMessage.includes('search')) {
      if (lowerMessage.includes('contact')) {
        steps.push({
          id: 'searching_contacts',
          name: 'Searching Contacts',
          message: '👥 Searching your contacts...',
          duration: 1000
        });
      }
    }

    // Email-related requests
    if (lowerMessage.includes('email') || lowerMessage.includes('send') || lowerMessage.includes('draft')) {
      steps.push({
        id: 'checking_emails',
        name: 'Checking Emails',
        message: '📧 Searching through your emails...',
        duration: 1200
      });
    }

    // Calendar/scheduling requests
    if (lowerMessage.includes('schedule') || lowerMessage.includes('meeting') || lowerMessage.includes('appointment') || lowerMessage.includes('calendar')) {
      steps.push({
        id: 'checking_calendar',
        name: 'Checking Calendar',
        message: '📅 Checking your calendar availability...',
        duration: 1000
      });
      
      if (lowerMessage.includes('schedule') || lowerMessage.includes('create')) {
        steps.push({
          id: 'creating_event',
          name: 'Creating Event',
          message: '✨ Creating calendar event...',
          duration: 800
        });
      }
    }

    // Deal/pipeline analysis
    if (lowerMessage.includes('deal') || lowerMessage.includes('pipeline') || lowerMessage.includes('analyze')) {
      steps.push({
        id: 'analyzing_deals',
        name: 'Analyzing Deals',
        message: '📊 Analyzing your pipeline data...',
        duration: 1500
      });
    }

    // Task creation
    if (lowerMessage.includes('task') || lowerMessage.includes('create') || lowerMessage.includes('remind')) {
      steps.push({
        id: 'creating_task',
        name: 'Creating Task',
        message: '✅ Creating task for you...',
        duration: 600
      });
    }

    // HubSpot integration
    if (lowerMessage.includes('hubspot') || lowerMessage.includes('crm')) {
      steps.push({
        id: 'hubspot_sync',
        name: 'HubSpot Sync',
        message: '🔄 Syncing with HubSpot...',
        duration: 900
      });
    }

    // Default workflow if no specific patterns detected
    if (steps.length === 0) {
      steps.push(
        {
          id: 'searching_knowledge',
          name: 'Searching Knowledge',
          message: '🔍 Searching relevant information...',
          duration: 800
        },
        {
          id: 'processing_context',
          name: 'Processing Context',
          message: '📚 Processing context and history...',
          duration: 700
        }
      );
    }

    // Always add generating response as final step
    steps.push({
      id: 'generating_response',
      name: 'Generating Response',
      message: '💭 Generating personalized response...',
      duration: 500
    });

    return { steps };
  }

  /**
   * Create a streaming response for AI chat
   */
  async createStream(message: string, userId: string, sessionId: string): Promise<ReadableStream> {
    const chatService = this.chatService;
    const streamingService = this; // Reference to this instance
    
    return new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        
        // Helper function to send streaming events
        const sendStep = (step: StreamingStep) => {
          const event = {
            type: 'step',
            step: step
          };
          
          const data = `data: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(data));
        };

        // Helper function for delays
        const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
        
        try {
          // Step 1: Analyze the request to determine workflow
          sendStep({
            id: 'analyzing',
            name: 'Analyzing Request',
            status: 'running',
            message: '🤔 Analyzing your request...',
            timestamp: new Date().toISOString()
          });

          await delay(500);
          
          // Analyze the message to determine what steps to show
          const workflow = streamingService.analyzeWorkflow(message);
          
          // Step 2: Dynamic steps based on workflow
          for (const step of workflow.steps) {
            sendStep({
              id: step.id,
              name: step.name,
              status: 'running',
              message: step.message,
              timestamp: new Date().toISOString()
            });
            
            await delay(step.duration || 800);
          }

          // Use the regular chat service to get the response
          const result = await chatService.chat(message, userId, sessionId);

          // Send completion
          sendStep({
            id: 'completion',
            name: 'Response Ready',
            status: 'completed',
            message: '✅ Response generated successfully!',
            timestamp: new Date().toISOString(),
            data: {
              response: result.response,
              sources: result.sources || [],
              tasksCreated: result.tasksCreated || [],
              hasContext: true
            }
          });

        } catch (error: any) {
          console.error('Streaming error:', error);
          
          sendStep({
            id: 'error',
            name: 'Error',
            status: 'failed',
            message: '❌ An error occurred while processing your request',
            timestamp: new Date().toISOString(),
            data: { error: error.message }
          });
        } finally {
          controller.close();
        }
      }
    });
  }
}
