import { DatabaseService } from '../database/supabase';
import { EncryptionService } from '../auth/encryption';
import { GmailService } from './gmail';
import { HubSpotOAuthService } from '../auth/hubspot';
import { RAGService } from '../chat/rag';
import { EmailBatchProcessor, BatchErrorHandler } from '../utils/batchProcessor';

export interface SyncProgress {
  userId: string;
  service: 'gmail' | 'hubspot';
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  totalItems: number;
  processedItems: number;
  errorMessage?: string;
  startedAt: Date;
  completedAt?: Date;
}

export interface SyncOptions {
  incremental?: boolean;
  maxItems?: number;
  since?: string;
}

export class SyncService {
  private env: any;
  private db: DatabaseService;
  private encryption: EncryptionService;
  private gmailService: GmailService;
  private ragService: RAGService;

  constructor(env: any) {
    this.env = env;
    this.db = new DatabaseService(env);
    this.encryption = new EncryptionService(env.ENCRYPTION_KEY);
    this.gmailService = new GmailService(env);
    this.ragService = new RAGService(env);
  }

  async syncGmail(userId: string, options: SyncOptions = {}): Promise<SyncProgress> {
    const progress: SyncProgress = {
      userId,
      service: 'gmail',
      status: 'pending',
      totalItems: 0,
      processedItems: 0,
      startedAt: new Date(),
    };

    try {
      console.log(`Starting Gmail sync for user ${userId}`);
      progress.status = 'in_progress';
      
      // Clear any previous error messages and update initial progress
      await this.updateSyncProgress(progress);

      // Get last sync date for incremental sync
      let since: string | undefined;
      if (options.incremental) {
        const lastSync = await this.getLastSyncDate(userId, 'gmail');
        if (lastSync && lastSync instanceof Date) {
          // Convert date to Gmail query format (YYYY/MM/DD)
          const isoString = lastSync.toISOString();
          const datePart = isoString.split('T')[0];
          if (datePart) {
            since = datePart.replace(/-/g, '/');
          }
        }
      } else if (options.since) {
        since = options.since;
      }

      let totalProcessed = 0;
      let nextPageToken: string | undefined;
      const maxItems = options.maxItems || 500;

      do {
        // Fetch emails in smaller batches to stay within subrequest limits
        const batchSize = Math.min(20, maxItems - totalProcessed); // Reduced from 100 to 20
        const emailResult = await this.gmailService.fetchEmails(userId, {
          maxResults: batchSize,
          pageToken: nextPageToken,
          since,
        });

        if (emailResult.messages.length === 0) {
          break;
        }

        // Process and store emails (this now handles chunking internally)
        await this.processEmailBatch(userId, emailResult.messages);

        totalProcessed += emailResult.messages.length;
        progress.processedItems = totalProcessed;
        nextPageToken = emailResult.nextPageToken;

        // Update progress in database
        await this.updateSyncProgress(progress);

        console.log(`Processed ${totalProcessed} emails for user ${userId}`);

      } while (nextPageToken && totalProcessed < maxItems);

      progress.status = 'completed';
      progress.totalItems = totalProcessed;
      progress.completedAt = new Date();

      // Update last sync timestamp
      await this.updateLastSyncDate(userId, 'gmail');

      console.log(`Gmail sync completed for user ${userId}. Processed ${totalProcessed} emails.`);

    } catch (error) {
      console.error(`Gmail sync failed for user ${userId}:`, error);
      progress.status = 'failed';
      progress.errorMessage = error instanceof Error ? error.message : 'Unknown error';
    }

    // Final progress update
    await this.updateSyncProgress(progress);
    console.log(`Gmail sync final status: ${progress.status}, processed: ${progress.processedItems}`);
    return progress;
  }

  async syncHubSpot(userId: string, options: SyncOptions = {}): Promise<SyncProgress> {
    const progress: SyncProgress = {
      userId,
      service: 'hubspot',
      status: 'pending',
      totalItems: 0,
      processedItems: 0,
      startedAt: new Date(),
    };

    try {
      console.log(`Starting HubSpot sync for user ${userId}`);
      progress.status = 'in_progress';
      
      // Clear any previous error messages and update initial progress
      await this.updateSyncProgress(progress);

      // Get HubSpot credentials
      const credentials = await this.db.getOAuthCredentials(userId, 'hubspot');
      if (!credentials) {
        throw new Error('No HubSpot credentials found. Please connect your HubSpot account first.');
      }

      console.log('HubSpot credentials found, decrypting access token...');
      let accessToken = await this.encryption.decrypt(credentials.access_token);
      console.log('Access token decrypted successfully');
      
      const hubspotService = new HubSpotOAuthService({
        clientId: this.env.HUBSPOT_CLIENT_ID,
        clientSecret: this.env.HUBSPOT_CLIENT_SECRET,
        redirectUri: this.env.HUBSPOT_REDIRECT_URI,
      });

      // Try to refresh token if we have a refresh token
      if (credentials.refresh_token) {
        try {
          console.log('Attempting to refresh HubSpot access token...');
          const refreshToken = await this.encryption.decrypt(credentials.refresh_token);
          const tokenResponse = await hubspotService.refreshAccessToken(refreshToken);
          
          // Update the access token
          accessToken = tokenResponse.access_token;
          
          // Update stored credentials with new tokens
          await this.db.updateOAuthCredentials(userId, 'hubspot', {
            access_token: await this.encryption.encrypt(tokenResponse.access_token),
            refresh_token: tokenResponse.refresh_token ? await this.encryption.encrypt(tokenResponse.refresh_token) : credentials.refresh_token,
            token_expiry: new Date(Date.now() + (tokenResponse.expires_in * 1000)).toISOString(),
          });
          
          console.log('HubSpot access token refreshed successfully');
        } catch (refreshError) {
          console.warn('Failed to refresh HubSpot token, using existing token:', refreshError);
          // Continue with existing token - it might still work
        }
      }

      let totalProcessed = 0;
      const maxItems = options.maxItems || 1000;

      // Sync contacts with automatic token refresh on failure
      try {
        await this.syncHubSpotContacts(userId, hubspotService, accessToken, maxItems, progress);
      } catch (error) {
        if (error instanceof Error && error.message === 'HUBSPOT_TOKEN_EXPIRED' && credentials.refresh_token) {
          console.log('Token expired during contacts sync, refreshing and retrying...');
          accessToken = await this.refreshHubSpotToken(userId, hubspotService, credentials);
          
          // Clear any previous error message since we're retrying
          progress.errorMessage = undefined;
          progress.status = 'in_progress';
          await this.updateSyncProgress(progress);
          
          await this.syncHubSpotContacts(userId, hubspotService, accessToken, maxItems, progress);
        } else {
          throw error;
        }
      }

      // Sync deals with automatic token refresh on failure
      try {
        await this.syncHubSpotDeals(userId, hubspotService, accessToken, maxItems, progress);
      } catch (error) {
        if (error instanceof Error && error.message === 'HUBSPOT_TOKEN_EXPIRED' && credentials.refresh_token) {
          console.log('Token expired during deals sync, refreshing and retrying...');
          accessToken = await this.refreshHubSpotToken(userId, hubspotService, credentials);
          
          // Clear any previous error message since we're retrying
          progress.errorMessage = undefined;
          progress.status = 'in_progress';
          await this.updateSyncProgress(progress);
          
          await this.syncHubSpotDeals(userId, hubspotService, accessToken, maxItems, progress);
        } else {
          throw error;
        }
      }

      progress.status = 'completed';
      progress.totalItems = progress.processedItems; // Set total items to processed items
      progress.completedAt = new Date();

      // Update last sync timestamp
      await this.updateLastSyncDate(userId, 'hubspot');

      console.log(`HubSpot sync completed for user ${userId}. Processed ${progress.processedItems} items.`);

    } catch (error) {
      console.error(`HubSpot sync failed for user ${userId}:`, error);
      progress.status = 'failed';
      progress.errorMessage = error instanceof Error ? error.message : 'Unknown error';
    }

    // Final progress update
    await this.updateSyncProgress(progress);
    console.log(`HubSpot sync final status: ${progress.status}, processed: ${progress.processedItems}`);
    return progress;
  }

  private async syncHubSpotContacts(
    userId: string,
    hubspotService: HubSpotOAuthService,
    accessToken: string,
    maxItems: number,
    progress: SyncProgress
  ) {
    let after: string | undefined;
    let contactsProcessed = 0;

    do {
      const contactsResult = await hubspotService.getContacts(accessToken, 100, after);
      const contacts = contactsResult.results || [];

      if (contacts.length === 0) break;

      for (const contact of contacts) {
        try {
          // Get contact notes
          const notes = await hubspotService.getContactNotes(accessToken, contact.id);
          
          // Process contact data
          await this.processHubSpotContact(userId, contact, notes.results || []);
          
          contactsProcessed++;
          progress.processedItems++;

          if (contactsProcessed >= maxItems / 2) break; // Allocate half for contacts, half for deals

        } catch (error) {
          console.error(`Error processing contact ${contact.id}:`, error);
        }
      }

      after = contactsResult.paging?.next?.after;
      await this.updateSyncProgress(progress);

    } while (after && contactsProcessed < maxItems / 2);
  }

  private async syncHubSpotDeals(
    userId: string,
    hubspotService: HubSpotOAuthService,
    accessToken: string,
    maxItems: number,
    progress: SyncProgress
  ) {
    let after: string | undefined;
    let dealsProcessed = 0;

    do {
      const dealsResult = await hubspotService.getDeals(accessToken, 100, after);
      const deals = dealsResult.results || [];

      if (deals.length === 0) break;

      for (const deal of deals) {
        try {
          await this.processHubSpotDeal(userId, deal);
          dealsProcessed++;
          progress.processedItems++;

          if (dealsProcessed >= maxItems / 2) break;

        } catch (error) {
          console.error(`Error processing deal ${deal.id}:`, error);
        }
      }

      after = dealsResult.paging?.next?.after;
      await this.updateSyncProgress(progress);

    } while (after && dealsProcessed < maxItems / 2);
  }

  private async processEmailBatch(userId: string, emails: any[]) {
    console.log(`Processing ${emails.length} emails for user ${userId} with batch processor`);
    
    // Use EmailBatchProcessor to handle subrequest limits
    const results = await EmailBatchProcessor.processEmails(
      emails,
      async (email) => {
        // Create comprehensive email content for embedding
        const emailContent = this.formatEmailForEmbedding(email);
        
        // Generate embedding
        const embedding = await this.ragService.generateEmbedding(emailContent);

        // Store as document and metadata in parallel
        await Promise.all([
          this.db.storeDocument({
            content: emailContent,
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
          }),
          this.db.storeEmailMetadata({
            email_id: email.id,
            user_id: userId,
            thread_id: email.threadId,
            email_from: email.from,
            email_to: email.to,
            date: email.date,
            email_subject: email.subject,
            email_text: email.content,
            processed: true,
          })
        ]);

        return { success: true, emailId: email.id };
      },
      {
        maxSubrequests: 45, // Safe limit under Cloudflare's 50
        delayBetweenChunks: 200, // 200ms delay between chunks
      }
    );

    // Log processing summary
    const summary = BatchErrorHandler.createErrorSummary(results);
    console.log(`Email batch processing summary:`, summary);
    
    if (summary.failed > 0) {
      console.warn(`${summary.failed} out of ${summary.total} emails failed to process`);
    }
  }

  private async processHubSpotContact(userId: string, contact: any, notes: any[]) {
    // Format contact data for embedding
    const contactContent = this.formatContactForEmbedding(contact, notes);
    
    // Generate embedding
    const embedding = await this.ragService.generateEmbedding(contactContent);

    // Store as document
    await this.db.storeDocument({
      content: contactContent,
      embedding,
      user_id: userId,
      source_type: 'hubspot',
      source_id: contact.id,
      metadata: {
        type: 'contact',
        name: `${contact.properties.firstname || ''} ${contact.properties.lastname || ''}`.trim(),
        email: contact.properties.email,
        company: contact.properties.company,
        phone: contact.properties.phone,
        createdate: contact.properties.createdate,
        lastmodifieddate: contact.properties.lastmodifieddate,
        noteCount: notes.length,
      },
    });
  }

  private async processHubSpotDeal(userId: string, deal: any) {
    // Format deal data for embedding
    const dealContent = this.formatDealForEmbedding(deal);
    
    // Generate embedding
    const embedding = await this.ragService.generateEmbedding(dealContent);

    // Store as document
    await this.db.storeDocument({
      content: dealContent,
      embedding,
      user_id: userId,
      source_type: 'hubspot',
      source_id: deal.id,
      metadata: {
        type: 'deal',
        name: deal.properties.dealname,
        amount: deal.properties.amount,
        stage: deal.properties.dealstage,
        pipeline: deal.properties.pipeline,
        createdate: deal.properties.createdate,
        closedate: deal.properties.closedate,
      },
    });
  }

  private formatEmailForEmbedding(email: any): string {
    return [
      `Subject: ${email.subject || 'No Subject'}`,
      `From: ${email.from || 'Unknown'}`,
      `To: ${email.to || 'Unknown'}`,
      `Date: ${email.date || 'Unknown'}`,
      '',
      email.content || email.snippet || 'No content available'
    ].join('\n');
  }

  private formatContactForEmbedding(contact: any, notes: any[]): string {
    const props = contact.properties;
    const contactInfo = [
      `Contact: ${props.firstname || ''} ${props.lastname || ''}`.trim() || 'Unnamed Contact',
      `Email: ${props.email || 'No email'}`,
      `Company: ${props.company || 'No company'}`,
      `Phone: ${props.phone || 'No phone'}`,
      `Created: ${props.createdate || 'Unknown'}`,
      `Lifecycle Stage: ${props.lifecyclestage || 'Unknown'}`,
      '',
    ];

    // Add notes
    if (notes.length > 0) {
      contactInfo.push('Notes:');
      notes.forEach((note) => {
        if (note.properties.hs_note_body) {
          contactInfo.push(`- ${note.properties.hs_note_body}`);
        }
      });
    }

    return contactInfo.join('\n');
  }

  private formatDealForEmbedding(deal: any): string {
    const props = deal.properties;
    return [
      `Deal: ${props.dealname || 'Unnamed Deal'}`,
      `Amount: ${props.amount || 'Unknown'}`,
      `Stage: ${props.dealstage || 'Unknown'}`,
      `Pipeline: ${props.pipeline || 'Unknown'}`,
      `Type: ${props.dealtype || 'Unknown'}`,
      `Created: ${props.createdate || 'Unknown'}`,
      `Close Date: ${props.closedate || 'Unknown'}`,
      '',
      props.description || 'No description available'
    ].join('\n');
  }

  private async updateSyncProgress(progress: SyncProgress) {
    try {
      const supabase = this.db.getClient();
      
      const progressData = {
        user_id: progress.userId,
        source: progress.service,
        status: progress.status,
        total_items: progress.totalItems,
        processed_items: progress.processedItems,
        error_message: progress.errorMessage,
        started_at: progress.startedAt.toISOString(),
        completed_at: progress.completedAt?.toISOString(),
        updated_at: new Date().toISOString(),
      };

      console.log(`Updating sync progress for ${progress.service}:`, progressData);
      
      // Upsert sync progress record
      const { data, error } = await supabase
        .from('sync_progress')
        .upsert(progressData, {
          onConflict: 'user_id,source'
        })
        .select();

      if (error) {
        console.error('Error updating sync progress:', error);
      } else {
        console.log('Sync progress updated successfully:', data);
      }
    } catch (error) {
      console.error('Error updating sync progress:', error);
    }
  }

  async getLastSyncDate(userId: string, service: string): Promise<Date | null> {
    try {
      const supabase = this.db.getClient();
      
      const { data, error } = await supabase
        .from('sync_progress')
        .select('completed_at')
        .eq('user_id', userId)
        .eq('source', service)
        .eq('status', 'completed')
        .order('completed_at', { ascending: false })
        .limit(1)
        .single();

      if (error || !data?.completed_at) {
        return null;
      }

      return new Date(data.completed_at);
    } catch (error) {
      console.error('Error getting last sync date:', error);
      return null;
    }
  }

  private async updateLastSyncDate(userId: string, service: string) {
    try {
      const supabase = this.db.getClient();
      
      // Update the sync progress record with completion timestamp
      const { error } = await supabase
        .from('sync_progress')
        .update({
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId)
        .eq('source', service);

      if (error) {
        console.error('Error updating last sync date:', error);
      }
    } catch (error) {
      console.error('Error updating last sync date:', error);
    }
  }

  async getSyncStatus(userId: string): Promise<{ gmail: any; hubspot: any; totals: any }> {
    try {
      const supabase = this.db.getClient();
      
      // Get latest sync progress for Gmail and HubSpot
      const { data: gmailSync, error: gmailError } = await supabase
        .from('sync_progress')
        .select('*')
        .eq('user_id', userId)
        .eq('source', 'gmail')
        .order('updated_at', { ascending: false })
        .limit(1)
        .single();

      const { data: hubspotSync, error: hubspotError } = await supabase
        .from('sync_progress')
        .select('*')
        .eq('user_id', userId)
        .eq('source', 'hubspot')
        .order('updated_at', { ascending: false })
        .limit(1)
        .single();

      console.log('Gmail sync data:', gmailSync, 'Error:', gmailError);
      console.log('HubSpot sync data:', hubspotSync, 'Error:', hubspotError);

      // Get total counts
      const { count: emailCount } = await supabase
        .from('email_metadata')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId);

      const { count: contactCount } = await supabase
        .from('documents')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('source_type', 'hubspot')
        .eq('metadata->>type', 'contact');

      const { count: dealCount } = await supabase
        .from('documents')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('source_type', 'hubspot')
        .eq('metadata->>type', 'deal');

      const { count: documentCount } = await supabase
        .from('documents')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId);

      return {
        gmail: {
          status: gmailSync?.status || 'never_synced',
          lastSync: gmailSync?.updated_at,
          processedItems: gmailSync?.processed_items || 0,
          totalItems: gmailSync?.total_items || 0,
          emailCount: emailCount || 0,
          // Only show error message if sync actually failed
          errorMessage: gmailSync?.status === 'failed' ? gmailSync?.error_message : undefined,
        },
        hubspot: {
          status: hubspotSync?.status || 'never_synced',
          lastSync: hubspotSync?.updated_at,
          processedItems: hubspotSync?.processed_items || 0,
          totalItems: hubspotSync?.total_items || 0,
          contactCount: contactCount || 0,
          dealCount: dealCount || 0,
          // Only show error message if sync actually failed
          errorMessage: hubspotSync?.status === 'failed' ? hubspotSync?.error_message : undefined,
        },
        totals: {
          documents: documentCount || 0,
          emails: emailCount || 0,
          contacts: contactCount || 0,
          deals: dealCount || 0,
        },
      };
    } catch (error) {
      console.error('Error getting sync status:', error);
      return {
        gmail: { status: 'error', lastSync: null, processedItems: 0, totalItems: 0, emailCount: 0 },
        hubspot: { status: 'error', lastSync: null, processedItems: 0, totalItems: 0, contactCount: 0 },
        totals: { documents: 0, emails: 0, contacts: 0 },
      };
    }
  }

  private async refreshHubSpotToken(userId: string, hubspotService: any, credentials: any): Promise<string> {
    console.log('Refreshing HubSpot access token...');
    const refreshToken = await this.encryption.decrypt(credentials.refresh_token);
    const tokenResponse = await hubspotService.refreshAccessToken(refreshToken);
    
    // Update stored credentials with new tokens
    await this.db.updateOAuthCredentials(userId, 'hubspot', {
      access_token: await this.encryption.encrypt(tokenResponse.access_token),
      refresh_token: tokenResponse.refresh_token ? await this.encryption.encrypt(tokenResponse.refresh_token) : credentials.refresh_token,
      token_expiry: new Date(Date.now() + (tokenResponse.expires_in * 1000)).toISOString(),
    });
    
    console.log('HubSpot access token refreshed successfully');
    return tokenResponse.access_token;
  }
}
