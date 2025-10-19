import { AIChatService } from './aiChatService';
import { DatabaseService } from '../database/supabase';

export interface WebhookEvent {
  type: 'email_received' | 'calendar_event_created' | 'contact_added' | 'deal_updated';
  userId: string;
  data: any;
  timestamp: string;
}

export class ProactiveAgent {
  private aiChatService: AIChatService;
  private db: DatabaseService;

  constructor(env: any) {
    this.aiChatService = new AIChatService(env);
    this.db = new DatabaseService(env);
  }

  /**
   * Process incoming webhook events and trigger proactive actions
   */
  async processWebhookEvent(event: WebhookEvent): Promise<void> {
    console.log('Processing webhook event:', event);

    try {
      // Get user's ongoing instructions
      const userContext = await this.getUserContext(event.userId);
      const relevantInstructions = this.findRelevantInstructions(event, userContext.ongoingInstructions);

      if (relevantInstructions.length === 0) {
        console.log('No relevant instructions found for event');
        return;
      }

      // Process each relevant instruction
      for (const instruction of relevantInstructions) {
        await this.executeProactiveAction(event, instruction);
      }

    } catch (error) {
      console.error('Error processing webhook event:', error);
    }
  }

  /**
   * Find instructions that should be triggered by this event
   */
  private findRelevantInstructions(event: WebhookEvent, instructions: any[]): any[] {
    return instructions.filter(instruction => {
      // Check if instruction triggers match the event type
      return instruction.triggers?.includes(event.type) || 
             this.matchesInstructionPattern(event, instruction);
    });
  }

  /**
   * Check if event matches instruction patterns
   */
  private matchesInstructionPattern(event: WebhookEvent, instruction: any): boolean {
    const instructionText = instruction.instruction.toLowerCase();

    switch (event.type) {
      case 'email_received':
        // "When someone emails me that is not in HubSpot, create a contact"
        if (instructionText.includes('email') && instructionText.includes('not in hubspot')) {
          return !event.data.senderInHubSpot;
        }
        // "When I receive an email from a VIP, notify me immediately"
        if (instructionText.includes('vip') && instructionText.includes('email')) {
          return event.data.senderIsVip;
        }
        break;

      case 'calendar_event_created':
        // "When a meeting is scheduled, send thank you email to attendees"
        if (instructionText.includes('meeting') && instructionText.includes('thank you')) {
          return true;
        }
        break;

      case 'contact_added':
        // "Send welcome email to new contacts"
        if (instructionText.includes('new contact') && instructionText.includes('welcome')) {
          return true;
        }
        break;

      case 'deal_updated':
        // "When a deal moves to proposal stage, schedule follow-up call"
        if (instructionText.includes('proposal') && event.data.newStage === 'proposal') {
          return true;
        }
        break;
    }

    return false;
  }

  /**
   * Execute proactive action based on instruction
   */
  private async executeProactiveAction(event: WebhookEvent, instruction: any): Promise<void> {
    console.log('Executing proactive action:', instruction.instruction);

    // Create a proactive message for the AI to process
    const proactiveMessage = this.buildProactiveMessage(event, instruction);

    try {
      // Use AI chat service to process the proactive action
      const response = await this.aiChatService.chat(
        proactiveMessage,
        event.userId,
        `proactive_${event.type}_${Date.now()}`
      );

      // Log the proactive action
      await this.logProactiveAction({
        userId: event.userId,
        instructionId: instruction.id,
        eventType: event.type,
        action: proactiveMessage,
        response: response.response,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error executing proactive action:', error);
    }
  }

  /**
   * Build proactive message for AI to process
   */
  private buildProactiveMessage(event: WebhookEvent, instruction: any): string {
    const context = this.buildEventContext(event);
    
    return `🤖 PROACTIVE ACTION TRIGGER:

**Ongoing Instruction**: ${instruction.instruction}
**Triggered by**: ${event.type}
**Event Context**: ${context}

Please execute the appropriate action based on the ongoing instruction. Use the available tools to complete the task automatically.

**Example actions you should take:**
- If creating a contact: Use createHubSpotContact with the email information
- If sending an email: Use draftEmail then sendEmail with appropriate content
- If scheduling: Use getAvailableTimeSlots then createCalendarEvent
- If updating records: Use updateHubSpotContact with relevant notes

Execute the action now and provide a summary of what was completed.`;
  }

  /**
   * Build context string from event data
   */
  private buildEventContext(event: WebhookEvent): string {
    switch (event.type) {
      case 'email_received':
        return `
Email from: ${event.data.sender} (${event.data.senderEmail})
Subject: ${event.data.subject}
Preview: ${event.data.preview}
Sender in HubSpot: ${event.data.senderInHubSpot ? 'Yes' : 'No'}
VIP Sender: ${event.data.senderIsVip ? 'Yes' : 'No'}`;

      case 'calendar_event_created':
        return `
Meeting: ${event.data.title}
Date/Time: ${event.data.startTime}
Attendees: ${event.data.attendees?.join(', ')}
Location: ${event.data.location}`;

      case 'contact_added':
        return `
Contact: ${event.data.firstName} ${event.data.lastName}
Email: ${event.data.email}
Company: ${event.data.company}
Source: ${event.data.leadSource}`;

      case 'deal_updated':
        return `
Deal: ${event.data.dealName}
Old Stage: ${event.data.oldStage}
New Stage: ${event.data.newStage}
Value: ${event.data.amount}
Contact: ${event.data.contactName}`;

      default:
        return JSON.stringify(event.data);
    }
  }

  /**
   * Get user context including ongoing instructions
   */
  private async getUserContext(userId: string): Promise<any> {
    // In real implementation, fetch from database
    // For now, return mock data
    return {
      ongoingInstructions: [
        {
          id: 'inst_1',
          instruction: 'When someone emails me that is not in HubSpot, create a contact in HubSpot with a note about the email',
          triggers: ['email_received'],
          priority: 'high'
        },
        {
          id: 'inst_2',
          instruction: 'Send thank you emails to new contacts within 1 hour',
          triggers: ['contact_added'],
          priority: 'medium'
        },
        {
          id: 'inst_3',
          instruction: 'When a meeting is scheduled, send calendar invites to all attendees',
          triggers: ['calendar_event_created'],
          priority: 'high'
        }
      ]
    };
  }

  /**
   * Log proactive action for audit trail
   */
  private async logProactiveAction(actionLog: any): Promise<void> {
    console.log('Proactive action completed:', actionLog);
    
    // In real implementation, save to database
    // This creates an audit trail of all proactive actions
  }

  /**
   * Simulate webhook events for testing
   */
  async simulateWebhookEvent(eventType: string, userId: string, data: any): Promise<void> {
    const event: WebhookEvent = {
      type: eventType as any,
      userId,
      data,
      timestamp: new Date().toISOString()
    };

    await this.processWebhookEvent(event);
  }
}
