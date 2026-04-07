import { google } from 'googleapis';
import { EncryptionService } from '../auth/encryption';
import { DatabaseService } from '../database/supabase';

export interface GmailMessage {
  id: string;
  threadId: string;
  snippet: string;
  payload: {
    headers: Array<{ name: string; value: string }>;
    body: { data?: string };
    parts?: Array<{ body: { data?: string }; mimeType: string }>;
  };
  internalDate: string;
}

export interface ProcessedEmail {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  content: string;
  snippet: string;
}

export class GmailService {
  private env: any;
  private encryption: EncryptionService;
  private db: DatabaseService;

  constructor(env: any) {
    this.env = env;
    this.encryption = new EncryptionService(env.ENCRYPTION_KEY);
    this.db = new DatabaseService(env);
  }

  async getGmailClient(userId: string) {
    // Get OAuth credentials
    const credentials = await this.db.getOAuthCredentials(userId, 'google');
    if (!credentials) {
      throw new Error('No Google credentials found for user. Please reconnect your Google account.');
    }

    // Decrypt tokens with proper error handling and refresh logic
    let accessToken: string | null = null;
    let refreshToken: string | null = null;

    // Try to decrypt access token
    try {
      accessToken = await this.encryption.decrypt(credentials.access_token);
      console.log(`✅ Successfully decrypted access token for user ${userId}`);
    } catch (decryptError) {
      console.warn(`⚠️ Failed to decrypt access token for user ${userId}:`, decryptError);
      // Don't throw yet - we might be able to refresh it
    }

    // Try to decrypt refresh token
    if (credentials.refresh_token) {
      try {
        refreshToken = await this.encryption.decrypt(credentials.refresh_token);
        console.log(`✅ Successfully decrypted refresh token for user ${userId}`);
      } catch (decryptError) {
        console.warn(`⚠️ Failed to decrypt refresh token for user ${userId}:`, decryptError);
      }
    }

    // Setup OAuth2 client
    const oauth2Client = new google.auth.OAuth2(
      this.env.GOOGLE_CLIENT_ID,
      this.env.GOOGLE_CLIENT_SECRET,
      this.env.GOOGLE_REDIRECT_URI
    );

    // If access token failed to decrypt but we have refresh token, try to get new access token
    if (!accessToken && refreshToken) {
      console.log(`🔄 Attempting to refresh access token for user ${userId}...`);
      try {
        oauth2Client.setCredentials({ refresh_token: refreshToken });
        const { credentials: newCreds } = await oauth2Client.refreshAccessToken();
        
        if (newCreds.access_token) {
          accessToken = newCreds.access_token;
          console.log(`✅ Successfully refreshed access token for user ${userId}`);
          
          // Save the new access token
          await this.db.updateOAuthCredentials(userId, 'google', {
            access_token: await this.encryption.encrypt(newCreds.access_token),
            token_expiry: newCreds.expiry_date ? new Date(newCreds.expiry_date).toISOString() : undefined,
          });
        }
      } catch (refreshError) {
        console.error(`❌ Failed to refresh access token for user ${userId}:`, refreshError);
      }
    }

    // If we still don't have an access token, authentication has completely failed
    if (!accessToken) {
      console.error(`❌ No valid access token available for user ${userId} - authentication required`);
      
      // If both access and refresh tokens are corrupted, clean up the OAuth credentials
      const bothTokensCorrupted = !refreshToken; // If we couldn't decrypt refresh token either
      
      if (bothTokensCorrupted) {
        console.warn(`🧹 Both access and refresh tokens are corrupted for user ${userId}, cleaning up OAuth credentials...`);
        
        try {
          // Delete the corrupted OAuth credentials
          const supabase = this.db.getClient();
          await supabase
            .from('oauth_credentials')
            .delete()
            .eq('user_id', userId)
            .eq('provider', 'google');
          
          // Update user's connection status
          await supabase
            .from('users')
            .update({ 
              google_connected: false,
              updated_at: new Date().toISOString()
            })
            .eq('id', userId);
            
          console.log(`✅ Cleaned up corrupted Google OAuth credentials for user ${userId}`);
        } catch (cleanupError) {
          console.error(`Failed to cleanup corrupted credentials for user ${userId}:`, cleanupError);
        }
      }
      
      // Mark sync jobs as requiring re-authentication
      const supabase = this.db.getClient();
      await supabase
        .from('sync_progress')
        .upsert({
          user_id: userId,
          source: 'gmail',
          status: 'failed',
          error_message: 'Authentication required - please reconnect your Google account',
          updated_at: new Date().toISOString()
        }, {
          onConflict: 'user_id,source'
        });
      
      throw new Error('Google authentication has expired. Please reconnect your Google account.');
    }

    const credentials_to_set: any = {
      access_token: accessToken,
    };

    if (refreshToken) {
      credentials_to_set.refresh_token = refreshToken;
    }

    oauth2Client.setCredentials(credentials_to_set);

    // Handle token refresh
    oauth2Client.on('tokens', async (tokens: any) => {
      if (tokens.access_token) {
        await this.db.updateOAuthCredentials(userId, 'google', {
          access_token: await this.encryption.encrypt(tokens.access_token),
          token_expiry: tokens.expiry_date ? new Date(tokens.expiry_date).toISOString() : undefined,
        });
      }
    });

    return google.gmail({ version: 'v1', auth: oauth2Client });
  }

  async fetchEmails(
    userId: string, 
    options: {
      maxResults?: number;
      pageToken?: string;
      query?: string;
      since?: string;
    } = {}
  ): Promise<{ messages: ProcessedEmail[]; nextPageToken?: string }> {
    try {
      const gmail = await this.getGmailClient(userId);
      const {
        maxResults = 50,
        pageToken,
        query = 'in:inbox OR in:sent',
        since
      } = options;

      // Build query with date filter if provided
      let searchQuery = query;
      if (since) {
        searchQuery += ` after:${since}`;
      }

      // List messages
      const listResponse = await gmail.users.messages.list({
        userId: 'me',
        maxResults,
        pageToken,
        q: searchQuery,
      });

      const messageIds = listResponse.data.messages || [];
      const processedEmails: ProcessedEmail[] = [];

      // Fetch detailed message data in batches
      const batchSize = 10;
      for (let i = 0; i < messageIds.length; i += batchSize) {
        const batch = messageIds.slice(i, i + batchSize);
        const promises = batch.map(async (msg: any) => {
          try {
            const response = await gmail.users.messages.get({
              userId: 'me',
              id: msg.id!,
              format: 'full',
            });
            return this.processGmailMessage(response.data as GmailMessage);
          } catch (error) {
            console.error(`Error fetching email ${msg.id}:`, error);
            return null;
          }
        });

        const batchResults = await Promise.all(promises);
        processedEmails.push(...batchResults.filter(Boolean) as ProcessedEmail[]);
      }

      return {
        messages: processedEmails,
        nextPageToken: listResponse.data.nextPageToken || undefined,
      };
    } catch (error) {
      console.error('Error fetching emails:', error);
      throw error;
    }
  }

  private processGmailMessage(message: GmailMessage): ProcessedEmail {
    const headers = message.payload.headers;
    const getHeader = (name: string) => 
      headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';

    // Extract text content
    const content = this.extractTextContent(message.payload);

    return {
      id: message.id,
      threadId: message.threadId,
      subject: getHeader('Subject'),
      from: getHeader('From'),
      to: getHeader('To'),
      date: new Date(parseInt(message.internalDate)).toISOString(),
      content,
      snippet: message.snippet,
    };
  }

  private extractTextContent(payload: any): string {
    let content = '';

    // Handle direct body data
    if (payload.body?.data) {
      content += this.decodeBase64(payload.body.data);
    }

    // Handle multipart messages
    if (payload.parts) {
      for (const part of payload.parts) {
        if (part.mimeType === 'text/plain' || part.mimeType === 'text/html') {
          if (part.body?.data) {
            let partContent = this.decodeBase64(part.body.data);
            
            // Simple HTML to text conversion
            if (part.mimeType === 'text/html') {
              partContent = this.htmlToText(partContent);
            }
            
            content += partContent + '\n';
          }
        }
        
        // Recursively handle nested parts
        if (part.parts) {
          content += this.extractTextContent(part);
        }
      }
    }

    return content.trim();
  }

  private decodeBase64(data: string): string {
    try {
      // Gmail API uses URL-safe base64
      const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
      return Buffer.from(base64, 'base64').toString('utf-8');
    } catch (error) {
      console.error('Error decoding base64:', error);
      return '';
    }
  }

  private htmlToText(html: string): string {
    // Basic HTML to text conversion
    return html
      .replace(/<script[^>]*>.*?<\/script>/gis, '')
      .replace(/<style[^>]*>.*?<\/style>/gis, '')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  async syncEmailsToDatabase(userId: string, emails: ProcessedEmail[]): Promise<void> {
    const { RAGService } = await import('../chat/rag');
    const ragService = new RAGService(this.env);

    for (const email of emails) {
      try {
        // Store email metadata
        await this.db.storeEmailMetadata({
          email_id: email.id,
          user_id: userId,
          thread_id: email.threadId,
          email_from: email.from,
          email_to: email.to,
          date: email.date,
          email_subject: email.subject,
          email_text: email.content,
          processed: false,
        });

        // Generate embedding and store as document
        const emailText = `Subject: ${email.subject}\nFrom: ${email.from}\nTo: ${email.to}\nDate: ${email.date}\n\n${email.content}`;
        const embedding = await ragService.generateEmbedding(emailText);

        await this.db.storeDocument({
          content: emailText,
          embedding,
          user_id: userId,
          source_type: 'email',
          source_id: email.id,
          metadata: {
            subject: email.subject,
            from: email.from,
            to: email.to,
            date: email.date,
            threadId: email.threadId,
            snippet: email.snippet,
          },
        });

        // Mark as processed
        await this.db.markEmailAsProcessed(email.id);

      } catch (error) {
        console.error(`Error syncing email ${email.id}:`, error);
      }
    }
  }

  async sendEmail(
    userId: string,
    to: string,
    subject: string,
    body: string,
    options: {
      cc?: string;
      bcc?: string;
      replyTo?: string;
      threadId?: string;
    } = {}
  ): Promise<{ id: string; threadId: string }> {
    try {
      const gmail = await this.getGmailClient(userId);
      
      // Build email content
      const { cc, bcc, replyTo, threadId } = options;
      let emailContent = [
        `To: ${to}`,
        `Subject: ${subject}`,
      ];

      if (cc) emailContent.push(`Cc: ${cc}`);
      if (bcc) emailContent.push(`Bcc: ${bcc}`);
      if (replyTo) emailContent.push(`Reply-To: ${replyTo}`);
      
      emailContent.push('Content-Type: text/plain; charset="UTF-8"');
      emailContent.push('');
      emailContent.push(body);

      const email = emailContent.join('\n');
      const encodedEmail = Buffer.from(email).toString('base64url');

      // Send email
      const response = await gmail.users.messages.send({
        userId: 'me',
        requestBody: {
          raw: encodedEmail,
          threadId,
        },
      });

      return {
        id: response.data.id!,
        threadId: response.data.threadId!,
      };
    } catch (error) {
      console.error('Error sending email:', error);
      throw error;
    }
  }

  async getEmailThread(userId: string, threadId: string): Promise<ProcessedEmail[]> {
    try {
      const gmail = await this.getGmailClient(userId);
      
      const response = await gmail.users.threads.get({
        userId: 'me',
        id: threadId,
        format: 'full',
      });

      const messages = response.data.messages || [];
      return messages.map((msg: any) => this.processGmailMessage(msg as GmailMessage));
    } catch (error) {
      console.error('Error fetching email thread:', error);
      throw error;
    }
  }
}
