import { DatabaseService } from '../database/supabase';

export interface TaskStep {
  id: string;
  task_id: string;
  step_order: number;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  started_at?: string;
  completed_at?: string;
  error_message?: string;
  result?: any;
}

export interface TaskDefinition {
  title: string;
  description: string;
  steps: TaskStepDefinition[];
  metadata?: any;
}

export interface TaskStepDefinition {
  type: string;
  description: string;
  data: any;
}

export class TaskManager {
  private env: any;
  private db: DatabaseService;

  constructor(env: any) {
    this.env = env;
    this.db = new DatabaseService(env);
  }

  async createTask(userId: string, taskDef: TaskDefinition): Promise<any> {
    try {
      // Create the main task
      const task = await this.db.createTask({
        user_id: userId,
        title: taskDef.title,
        description: taskDef.description,
        status: 'pending',
      });

      // Create task steps (this would require implementing task_steps table)
      // For now, we'll store steps in the task metadata
      const updatedTask = await this.db.updateTask(task.id, {
        result: {
          steps: taskDef.steps.map((step, index) => ({
            id: `step_${index + 1}`,
            step_order: index + 1,
            type: step.type,
            description: step.description,
            status: 'pending',
            data: step.data,
          })),
        },
      });

      return updatedTask;
    } catch (error) {
      console.error('Error creating task:', error);
      throw error;
    }
  }

  async executeTask(taskId: string): Promise<void> {
    try {
      const task = await this.db.getTask(taskId);
      if (!task) {
        throw new Error('Task not found');
      }

      await this.db.updateTask(taskId, { status: 'in_progress' });

      const steps = task.result?.steps || [];
      
      for (const step of steps) {
        try {
          await this.executeStep(task.user_id, step);
          step.status = 'completed';
          step.completed_at = new Date().toISOString();
        } catch (error) {
          step.status = 'failed';
          step.error_message = error instanceof Error ? error.message : 'Unknown error';
          
          // Update task with failed status
          await this.db.updateTask(taskId, { 
            status: 'failed',
            result: { ...task.result, steps },
          });
          throw error;
        }
      }

      // Mark task as completed
      await this.db.updateTask(taskId, { 
        status: 'completed',
        completed_at: new Date().toISOString(),
        result: { ...task.result, steps },
      });

    } catch (error) {
      console.error('Error executing task:', error);
      throw error;
    }
  }

  private async executeStep(userId: string, step: any): Promise<void> {
    switch (step.type) {
      case 'send_email':
        await this.sendEmail(userId, step.data);
        break;
      case 'create_calendar_event':
        await this.createCalendarEvent(userId, step.data);
        break;
      case 'create_hubspot_contact':
        await this.createHubSpotContact(userId, step.data);
        break;
      case 'schedule_meeting':
        await this.scheduleMeeting(userId, step.data);
        break;
      case 'send_hubspot_email':
        await this.sendHubSpotEmail(userId, step.data);
        break;
      default:
        throw new Error(`Unknown step type: ${step.type}`);
    }
  }

  private async sendEmail(userId: string, data: any): Promise<void> {
    // This would integrate with Gmail API to send an email
    console.log('Sending email:', data);
    
    // Get user's Google credentials
    const credentials = await this.db.getOAuthCredentials(userId, 'google');
    if (!credentials) {
      throw new Error('Google credentials not found');
    }

    // Implementation would use Gmail API here
    // For now, we'll simulate success
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  private async createCalendarEvent(userId: string, data: any): Promise<void> {
    // This would integrate with Google Calendar API
    console.log('Creating calendar event:', data);
    
    const credentials = await this.db.getOAuthCredentials(userId, 'google');
    if (!credentials) {
      throw new Error('Google credentials not found');
    }

    // Implementation would use Calendar API here
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  private async createHubSpotContact(userId: string, data: any): Promise<void> {
    // This would integrate with HubSpot API
    console.log('Creating HubSpot contact:', data);
    
    const credentials = await this.db.getOAuthCredentials(userId, 'hubspot');
    if (!credentials) {
      throw new Error('HubSpot credentials not found');
    }

    // Implementation would use HubSpot API here
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  private async scheduleMeeting(userId: string, data: any): Promise<void> {
    // This would be a complex step that might involve:
    // 1. Checking availability in calendar
    // 2. Creating a calendar event
    // 3. Sending invitations
    // 4. Creating HubSpot meeting record
    console.log('Scheduling meeting:', data);
    
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  private async sendHubSpotEmail(userId: string, data: any): Promise<void> {
    // This would use HubSpot's email API
    console.log('Sending HubSpot email:', data);
    
    const credentials = await this.db.getOAuthCredentials(userId, 'hubspot');
    if (!credentials) {
      throw new Error('HubSpot credentials not found');
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  // Task detection from chat messages
  static detectTaskFromMessage(message: string): TaskDefinition | null {
    const lowerMessage = message.toLowerCase();

    // Schedule appointment/meeting
    if (lowerMessage.includes('schedule') && (lowerMessage.includes('appointment') || lowerMessage.includes('meeting'))) {
      const nameMatch = message.match(/with\s+([A-Za-z\s]+)/i);
      const name = nameMatch?.[1]?.trim() || 'Unknown';

      return {
        title: `Schedule appointment with ${name}`,
        description: `User requested to schedule an appointment with ${name}`,
        steps: [
          {
            type: 'create_hubspot_contact',
            description: `Look up or create contact for ${name}`,
            data: { name, source: 'chat_request' },
          },
          {
            type: 'schedule_meeting',
            description: `Schedule meeting with ${name}`,
            data: { contactName: name, duration: 30 },
          },
          {
            type: 'send_email',
            description: `Send calendar invitation to ${name}`,
            data: { to: name, subject: 'Meeting Invitation' },
          },
        ],
      };
    }

    // Create contact
    if (lowerMessage.includes('create contact') || lowerMessage.includes('add contact')) {
      const emailMatch = message.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
      const nameMatch = message.match(/(?:contact|person|client)\s+(?:for\s+)?([A-Za-z\s]+)/i);
      
      return {
        title: 'Create new contact',
        description: 'User requested to create a new contact',
        steps: [
          {
            type: 'create_hubspot_contact',
            description: 'Create contact in HubSpot',
            data: { 
              email: emailMatch ? emailMatch[0] : '',
              name: nameMatch?.[1]?.trim() || '',
            },
          },
        ],
      };
    }

    // Send email
    if (lowerMessage.includes('send email') || lowerMessage.includes('email')) {
      const toMatch = message.match(/(?:to|send)\s+(?:email\s+to\s+)?([A-Za-z\s]+)/i);
      
      return {
        title: 'Send email',
        description: 'User requested to send an email',
        steps: [
          {
            type: 'send_email',
            description: 'Send email via Gmail',
            data: { 
              to: toMatch?.[1]?.trim() || '',
              subject: 'Message from AI Assistant',
            },
          },
        ],
      };
    }

    return null;
  }
}
