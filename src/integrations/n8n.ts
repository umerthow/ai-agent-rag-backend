export interface N8NWebhookPayload {
  userId: string;
  message?: string;
  context?: any[];
  sessionId?: string;
  workflowType: 'chat-ai' | 'gmail-sync' | 'hubspot-sync' | 'task-execution';
  data?: any;
}

export interface N8NResponse {
  success: boolean;
  data?: any;
  error?: string;
  executionId?: string;
}

export class N8NService {
  private baseUrl: string;
  private workflowIds: {
    chatAI: string;
    gmailSync: string;
    hubspotSync: string;
  };

  constructor(env: any) {
    this.baseUrl = env.N8N_WEBHOOK_BASE_URL;
    this.workflowIds = {
      chatAI: env.N8N_WORKFLOW_CHAT_AI || '0yeksZlsyTeKyezN',
      gmailSync: env.N8N_WORKFLOW_GMAIL_SYNC || '',
      hubspotSync: env.N8N_WORKFLOW_HUBSPOT_SYNC || '',
    };
  }

  async triggerChatAI(payload: {
    userId: string;
    message: string;
    context: any[];
    sessionId?: string;
  }): Promise<N8NResponse> {
    try {
      const response = await fetch(`${this.baseUrl}/webhook/${this.workflowIds.chatAI}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workflowType: 'chat-ai',
          ...payload,
        }),
      });

      if (!response.ok) {
        throw new Error(`n8n webhook failed: ${response.status}`);
      }

      const data = await response.json() as any;
      return {
        success: true,
        data,
        executionId: data.executionId,
      };
    } catch (error) {
      console.error('n8n chat AI trigger error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async triggerGmailSync(userId: string): Promise<N8NResponse> {
    try {
      if (!this.workflowIds.gmailSync) {
        throw new Error('Gmail sync workflow not configured');
      }

      const response = await fetch(`${this.baseUrl}/webhook/${this.workflowIds.gmailSync}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workflowType: 'gmail-sync',
          userId,
        }),
      });

      if (!response.ok) {
        throw new Error(`n8n Gmail sync failed: ${response.status}`);
      }

      const data = await response.json() as any;
      return {
        success: true,
        data,
        executionId: data.executionId,
      };
    } catch (error) {
      console.error('n8n Gmail sync error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async triggerHubSpotSync(userId: string): Promise<N8NResponse> {
    try {
      if (!this.workflowIds.hubspotSync) {
        throw new Error('HubSpot sync workflow not configured');
      }

      const response = await fetch(`${this.baseUrl}/webhook/${this.workflowIds.hubspotSync}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workflowType: 'hubspot-sync',
          userId,
        }),
      });

      if (!response.ok) {
        throw new Error(`n8n HubSpot sync failed: ${response.status}`);
      }

      const data = await response.json() as any;
      return {
        success: true,
        data,
        executionId: data.executionId,
      };
    } catch (error) {
      console.error('n8n HubSpot sync error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async triggerTaskExecution(payload: {
    userId: string;
    taskId: string;
    taskType: string;
    data: any;
  }): Promise<N8NResponse> {
    try {
      const response = await fetch(`${this.baseUrl}/webhook/task-execution`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workflowType: 'task-execution',
          ...payload,
        }),
      });

      if (!response.ok) {
        throw new Error(`n8n task execution failed: ${response.status}`);
      }

      const data = await response.json() as any;
      return {
        success: true,
        data,
        executionId: data.executionId,
      };
    } catch (error) {
      console.error('n8n task execution error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  // Get workflow execution status
  async getExecutionStatus(executionId: string): Promise<{
    status: 'running' | 'success' | 'failed' | 'waiting';
    data?: any;
    error?: string;
  }> {
    try {
      const response = await fetch(`${this.baseUrl}/api/v1/executions/${executionId}`, {
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to get execution status: ${response.status}`);
      }

      const data = await response.json() as any;
      return {
        status: data.finished ? (data.stoppedAt ? 'success' : 'failed') : 'running',
        data: data.data,
        error: data.error,
      };
    } catch (error) {
      console.error('Get execution status error:', error);
      return {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }
}
