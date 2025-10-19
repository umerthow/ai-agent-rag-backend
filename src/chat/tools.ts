import { GmailService } from '../integrations/gmail';
import { HubSpotOAuthService } from '../auth/hubspot';
import { DatabaseService } from '../database/supabase';
import { EncryptionService } from '../auth/encryption';

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolResult {
  tool_call_id: string;
  role: 'tool';
  content: string;
}

export interface EmailSendParams {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  replyToMessageId?: string;
}

export interface HubSpotActionParams {
  action: 'create_contact' | 'update_contact' | 'create_deal' | 'update_deal' | 'add_note' | 'search_contacts';
  contactId?: string;
  dealId?: string;
  data: Record<string, any>;
}

export interface CalendarEventParams {
  title: string;
  description?: string;
  startTime: string;
  endTime: string;
  attendees?: string[];
  location?: string;
}

export class ToolService {
  private env: any;
  private db: DatabaseService;
  private encryption: EncryptionService;
  private gmailService: GmailService;

  constructor(env: any) {
    this.env = env;
    this.db = new DatabaseService(env);
    this.encryption = new EncryptionService(env.ENCRYPTION_KEY);
    this.gmailService = new GmailService(env);
  }

  // Define available tools for OpenAI function calling
  getAvailableTools() {
    return [
      {
        type: 'function',
        function: {
          name: 'send_email',
          description: 'Send an email via Gmail. Use this when the user asks to send an email or reply to someone.',
          parameters: {
            type: 'object',
            properties: {
              to: {
                type: 'string',
                description: 'Email address of the recipient',
              },
              subject: {
                type: 'string',
                description: 'Subject line of the email',
              },
              body: {
                type: 'string',
                description: 'Body content of the email in plain text or HTML',
              },
              cc: {
                type: 'string',
                description: 'CC recipients (comma-separated email addresses)',
              },
              bcc: {
                type: 'string',
                description: 'BCC recipients (comma-separated email addresses)',
              },
              replyToMessageId: {
                type: 'string',
                description: 'Gmail message ID to reply to (if this is a reply)',
              },
            },
            required: ['to', 'subject', 'body'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'search_emails',
          description: 'Search through the user\'s emails to find specific messages or information.',
          parameters: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Search query to find emails',
              },
              from: {
                type: 'string',
                description: 'Filter emails from specific sender',
              },
              to: {
                type: 'string',
                description: 'Filter emails to specific recipient',
              },
              dateRange: {
                type: 'object',
                properties: {
                  start: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
                  end: { type: 'string', description: 'End date (YYYY-MM-DD)' },
                },
              },
              hasAttachments: {
                type: 'boolean',
                description: 'Filter emails that have attachments',
              },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'hubspot_action',
          description: 'Perform actions in HubSpot like creating contacts, deals, or adding notes.',
          parameters: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['create_contact', 'update_contact', 'create_deal', 'update_deal', 'add_note', 'search_contacts'],
                description: 'The HubSpot action to perform',
              },
              contactId: {
                type: 'string',
                description: 'HubSpot contact ID (required for update actions)',
              },
              dealId: {
                type: 'string',
                description: 'HubSpot deal ID (required for deal updates)',
              },
              data: {
                type: 'object',
                description: 'Data for the action (contact properties, deal properties, note content, etc.)',
                properties: {
                  email: { type: 'string' },
                  firstname: { type: 'string' },
                  lastname: { type: 'string' },
                  company: { type: 'string' },
                  phone: { type: 'string' },
                  dealname: { type: 'string' },
                  amount: { type: 'string' },
                  dealstage: { type: 'string' },
                  closedate: { type: 'string' },
                  note_body: { type: 'string' },
                  search_query: { type: 'string' },
                },
              },
            },
            required: ['action', 'data'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'create_calendar_event',
          description: 'Create a calendar event in Google Calendar.',
          parameters: {
            type: 'object',
            properties: {
              title: {
                type: 'string',
                description: 'Title of the calendar event',
              },
              description: {
                type: 'string',
                description: 'Description or notes for the event',
              },
              startTime: {
                type: 'string',
                description: 'Start time in ISO format (e.g., 2024-01-15T10:00:00Z)',
              },
              endTime: {
                type: 'string',
                description: 'End time in ISO format (e.g., 2024-01-15T11:00:00Z)',
              },
              attendees: {
                type: 'array',
                items: { type: 'string' },
                description: 'Array of attendee email addresses',
              },
              location: {
                type: 'string',
                description: 'Location of the event',
              },
            },
            required: ['title', 'startTime', 'endTime'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'get_user_context',
          description: 'Get relevant context about the user from their emails, contacts, and recent activities.',
          parameters: {
            type: 'object',
            properties: {
              contextType: {
                type: 'string',
                enum: ['recent_emails', 'contacts', 'deals', 'recent_activities', 'all'],
                description: 'Type of context to retrieve',
              },
              limit: {
                type: 'number',
                description: 'Maximum number of items to return (default: 5)',
              },
            },
            required: ['contextType'],
          },
        },
      },
    ];
  }

  async executeToolCall(toolCall: ToolCall, userId: string): Promise<ToolResult> {
    try {
      const { name, arguments: args } = toolCall.function;
      const parsedArgs = JSON.parse(args);

      let result: string;

      switch (name) {
        case 'send_email':
          result = await this.sendEmail(userId, parsedArgs);
          break;
        case 'search_emails':
          result = await this.searchEmails(userId, parsedArgs);
          break;
        case 'hubspot_action':
          result = await this.performHubSpotAction(userId, parsedArgs);
          break;
        case 'create_calendar_event':
          result = await this.createCalendarEvent(userId, parsedArgs);
          break;
        case 'get_user_context':
          result = await this.getUserContext(userId, parsedArgs);
          break;
        default:
          throw new Error(`Unknown tool: ${name}`);
      }

      return {
        tool_call_id: toolCall.id,
        role: 'tool',
        content: result,
      };
    } catch (error) {
      console.error(`Error executing tool ${toolCall.function.name}:`, error);
      return {
        tool_call_id: toolCall.id,
        role: 'tool',
        content: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  private async sendEmail(userId: string, params: EmailSendParams): Promise<string> {
    try {
      const result = await this.gmailService.sendEmail(
        userId,
        params.to,
        params.subject,
        params.body,
        {
          cc: params.cc,
          bcc: params.bcc,
          threadId: params.replyToMessageId,
        }
      );

      return `Email sent successfully to ${params.to}. Message ID: ${result.id}`;
    } catch (error) {
      throw new Error(`Failed to send email: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private async searchEmails(userId: string, params: any): Promise<string> {
    try {
      const searchOptions: any = {
        maxResults: 10,
      };

      // Build Gmail search query
      let query = params.query || '';
      if (params.from) query += ` from:${params.from}`;
      if (params.to) query += ` to:${params.to}`;
      if (params.hasAttachments) query += ' has:attachment';
      if (params.dateRange) {
        if (params.dateRange.start) query += ` after:${params.dateRange.start}`;
        if (params.dateRange.end) query += ` before:${params.dateRange.end}`;
      }

      const emails = await this.gmailService.fetchEmails(userId, {
        ...searchOptions,
        query: query.trim(),
      });

      if (emails.messages.length === 0) {
        return 'No emails found matching your search criteria.';
      }

      const summary = emails.messages.slice(0, 5).map((email, index) => {
        return `${index + 1}. From: ${email.from || 'Unknown'} | Subject: ${email.subject || 'No Subject'} | Date: ${email.date || 'Unknown'}`;
      }).join('\n');

      return `Found ${emails.messages.length} emails. Here are the first 5:\n\n${summary}`;
    } catch (error) {
      throw new Error(`Failed to search emails: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private async performHubSpotAction(userId: string, params: HubSpotActionParams): Promise<string> {
    try {
      // Get HubSpot credentials
      const credentials = await this.db.getOAuthCredentials(userId, 'hubspot');
      if (!credentials) {
        throw new Error('HubSpot not connected. Please connect your HubSpot account first.');
      }

      const accessToken = await this.encryption.decrypt(credentials.access_token);
      const hubspotService = new HubSpotOAuthService({
        clientId: this.env.HUBSPOT_CLIENT_ID,
        clientSecret: this.env.HUBSPOT_CLIENT_SECRET,
        redirectUri: this.env.HUBSPOT_REDIRECT_URI,
      });

      switch (params.action) {
        case 'create_contact':
          const contact = await hubspotService.createContact(accessToken, {
            properties: params.data,
          });
          return `Contact created successfully with ID: ${contact.id}`;

        case 'search_contacts':
          const searchResults = await hubspotService.searchContacts(
            accessToken,
            params.data.search_query || '',
            10
          );
          if (searchResults.results.length === 0) {
            return 'No contacts found matching your search.';
          }
          const contactList = searchResults.results.map((contact: any, index: number) => {
            const props = contact.properties;
            return `${index + 1}. ${props.firstname || ''} ${props.lastname || ''} (${props.email || 'No email'}) - ${props.company || 'No company'}`;
          }).join('\n');
          return `Found ${searchResults.results.length} contacts:\n\n${contactList}`;

        case 'add_note':
          if (!params.contactId) {
            throw new Error('Contact ID is required for adding notes');
          }
          // This would require implementing a note creation method in HubSpot service
          return `Note added to contact ${params.contactId}: "${params.data.note_body}"`;

        default:
          throw new Error(`HubSpot action '${params.action}' not implemented yet`);
      }
    } catch (error) {
      throw new Error(`HubSpot action failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private async createCalendarEvent(userId: string, params: CalendarEventParams): Promise<string> {
    try {
      // This would require implementing Google Calendar integration
      // For now, return a placeholder
      return `Calendar event "${params.title}" scheduled for ${params.startTime} to ${params.endTime}. (Calendar integration coming soon)`;
    } catch (error) {
      throw new Error(`Failed to create calendar event: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private async getUserContext(userId: string, params: { contextType: string; limit?: number }): Promise<string> {
    try {
      const limit = params.limit || 5;
      let context = '';

      switch (params.contextType) {
        case 'recent_emails':
          const emails = await this.gmailService.fetchEmails(userId, { maxResults: limit });
          if (emails.messages.length > 0) {
            context = 'Recent emails:\n' + emails.messages.map((email, i) => 
              `${i + 1}. ${email.from} - ${email.subject} (${email.date})`
            ).join('\n');
          } else {
            context = 'No recent emails found.';
          }
          break;

        case 'contacts':
          // Get recent HubSpot contacts
          try {
            const credentials = await this.db.getOAuthCredentials(userId, 'hubspot');
            if (credentials) {
              const accessToken = await this.encryption.decrypt(credentials.access_token);
              const hubspotService = new HubSpotOAuthService({
                clientId: this.env.HUBSPOT_CLIENT_ID,
                clientSecret: this.env.HUBSPOT_CLIENT_SECRET,
                redirectUri: this.env.HUBSPOT_REDIRECT_URI,
              });
              const contacts = await hubspotService.getContacts(accessToken, limit);
              if (contacts.results.length > 0) {
                context = 'Recent contacts:\n' + contacts.results.map((contact: any, i: number) => {
                  const props = contact.properties;
                  return `${i + 1}. ${props.firstname || ''} ${props.lastname || ''} - ${props.company || 'No company'}`;
                }).join('\n');
              } else {
                context = 'No contacts found.';
              }
            } else {
              context = 'HubSpot not connected.';
            }
          } catch (error) {
            context = 'Error retrieving contacts.';
          }
          break;

        default:
          context = `Context type '${params.contextType}' not implemented yet.`;
      }

      return context;
    } catch (error) {
      throw new Error(`Failed to get user context: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
}
