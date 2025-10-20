import { DatabaseService } from '../database/supabase';
import { SyncService } from './sync';
import type { Env } from '../types';

export interface ScheduledSyncJob {
  id: string;
  userId: string;
  service: 'gmail' | 'hubspot';
  priority: 'high' | 'medium' | 'low';
  lastAttempt?: Date;
  nextAttempt: Date;
  retryCount: number;
  maxRetries: number;
  status: 'pending' | 'running' | 'completed' | 'failed';
  errorMessage?: string;
}

export class SyncSchedulerService {
  private env: Env;
  private db: DatabaseService;
  private syncService: SyncService;

  constructor(env: Env) {
    this.env = env;
    this.db = new DatabaseService(env);
    this.syncService = new SyncService(env);
  }

  /**
   * Main scheduler function called by cron job every 5 minutes
   */
  async runScheduledSync(): Promise<void> {
    try {
      console.log('🕐 SYNC SCHEDULER: Starting scheduled sync check at', new Date().toISOString());

      // Get users who need sync
      const usersToSync = await this.getUsersNeedingSync();
      console.log(`📊 SYNC SCHEDULER: Found ${usersToSync.length} users needing sync`);

      if (usersToSync.length === 0) {
        console.log('✅ SYNC SCHEDULER: No users need sync at this time');
        return;
      }

      // Process sync jobs in parallel but with concurrency limit
      await this.processSyncJobs(usersToSync);

    } catch (error) {
      console.error('❌ SYNC SCHEDULER ERROR:', error);
    }
  }

  /**
   * Get users who need data sync based on various criteria
   */
  private async getUsersNeedingSync(): Promise<Array<{
    userId: string;
    service: 'gmail' | 'hubspot';
    priority: 'high' | 'medium' | 'low';
    reason: string;
  }>> {
    const usersToSync: Array<{
      userId: string;
      service: 'gmail' | 'hubspot';
      priority: 'high' | 'medium' | 'low';
      reason: string;
    }> = [];

    try {
      const supabase = this.db.getClient();

      // 1. Users with failed syncs (retry mechanism)
      const { data: failedSyncs, error: failedError } = await supabase
        .from('sync_progress')
        .select('user_id, source, updated_at, error_message')
        .eq('status', 'failed')
        .gte('updated_at', this.getRetryThreshold().toISOString()); // Only retry recent failures

      if (failedSyncs && !failedError) {
        failedSyncs.forEach(sync => {
          usersToSync.push({
            userId: sync.user_id,
            service: sync.source as 'gmail' | 'hubspot',
            priority: 'high',
            reason: `Retry failed sync: ${sync.error_message}`
          });
        });
      }

      // 2. Users with no recent syncs (periodic sync)
      const { data: staleSyncs, error: staleError } = await supabase
        .from('sync_progress')
        .select('user_id, source, completed_at')
        .eq('status', 'completed')
        .lt('completed_at', this.getStaleThreshold().toISOString());

      if (staleSyncs && !staleError) {
        staleSyncs.forEach(sync => {
          usersToSync.push({
            userId: sync.user_id,
            service: sync.source as 'gmail' | 'hubspot',
            priority: 'medium',
            reason: `Periodic sync - last sync: ${sync.completed_at}`
          });
        });
      }

      // 3. Users who have OAuth credentials but never synced
      const { data: users, error: usersError } = await supabase
        .from('oauth_credentials')
        .select('user_id, provider')
        .in('provider', ['google', 'hubspot']);

      if (users && !usersError) {
        for (const user of users) {
          const service = user.provider === 'google' ? 'gmail' : 'hubspot';
          
          // Check if user has any sync record
          const { data: existingSync } = await supabase
            .from('sync_progress')
            .select('id')
            .eq('user_id', user.user_id)
            .eq('source', service)
            .single();

          if (!existingSync) {
            usersToSync.push({
              userId: user.user_id,
              service,
              priority: 'low',
              reason: 'First time sync - new OAuth connection'
            });
          }
        }
      }

      // 4. Users with pending sync status (stuck syncs)
      const { data: pendingSyncs, error: pendingError } = await supabase
        .from('sync_progress')
        .select('user_id, source, started_at')
        .in('status', ['pending', 'in_progress'])
        .lt('started_at', this.getStuckThreshold().toISOString());

      if (pendingSyncs && !pendingError) {
        pendingSyncs.forEach(sync => {
          usersToSync.push({
            userId: sync.user_id,
            service: sync.source as 'gmail' | 'hubspot',
            priority: 'high',
            reason: `Stuck sync detected - started: ${sync.started_at}`
          });
        });
      }

      // Remove duplicates and prioritize
      const uniqueJobs = this.deduplicateAndPrioritize(usersToSync);
      
      console.log(`📋 SYNC SCHEDULER: Identified sync jobs:`, uniqueJobs.map(job => ({
        user: job.userId.substring(0, 8) + '...',
        service: job.service,
        priority: job.priority,
        reason: job.reason
      })));

      return uniqueJobs;

    } catch (error) {
      console.error('Error getting users needing sync:', error);
      return [];
    }
  }

  /**
   * Process sync jobs with concurrency control and error handling
   */
  private async processSyncJobs(jobs: Array<{
    userId: string;
    service: 'gmail' | 'hubspot';
    priority: 'high' | 'medium' | 'low';
    reason: string;
  }>): Promise<void> {
    const maxConcurrentJobs = 3; // Limit concurrent syncs to avoid resource exhaustion
    const chunks = this.chunkArray(jobs, maxConcurrentJobs);

    for (const chunk of chunks) {
      console.log(`🔄 SYNC SCHEDULER: Processing batch of ${chunk.length} sync jobs`);
      
      const syncPromises = chunk.map(job => this.executeSyncJob(job));
      
      try {
        await Promise.allSettled(syncPromises);
      } catch (error) {
        console.error('Error in sync job batch:', error);
      }

      // Small delay between batches to prevent overwhelming the system
      if (chunks.indexOf(chunk) < chunks.length - 1) {
        await this.delay(2000); // 2 second delay between batches
      }
    }
  }

  /**
   * Execute individual sync job with comprehensive error handling
   */
  private async executeSyncJob(job: {
    userId: string;
    service: 'gmail' | 'hubspot';
    priority: 'high' | 'medium' | 'low';
    reason: string;
  }): Promise<void> {
    const startTime = Date.now();
    console.log(`🚀 SYNC SCHEDULER: Starting ${job.service} sync for user ${job.userId.substring(0, 8)}... (${job.priority} priority)`);
    console.log(`📝 SYNC SCHEDULER: Reason: ${job.reason}`);

    try {
      // Check if user still has valid OAuth credentials
      const credentials = await this.db.getOAuthCredentials(
        job.userId, 
        job.service === 'gmail' ? 'google' : 'hubspot'
      );

      if (!credentials) {
        console.log(`⚠️ SYNC SCHEDULER: No OAuth credentials found for user ${job.userId.substring(0, 8)}... ${job.service}`);
        return;
      }

      // Determine sync options based on priority and reason
      const syncOptions = this.getSyncOptions(job);

      // Execute the appropriate sync
      let result;
      if (job.service === 'gmail') {
        result = await this.syncService.syncGmail(job.userId, syncOptions);
      } else {
        result = await this.syncService.syncHubSpot(job.userId, syncOptions);
      }

      const duration = Date.now() - startTime;
      
      if (result.status === 'completed') {
        console.log(`✅ SYNC SCHEDULER: ${job.service} sync completed for user ${job.userId.substring(0, 8)}... in ${duration}ms`);
        console.log(`📊 SYNC SCHEDULER: Processed ${result.processedItems} items`);
      } else {
        console.log(`❌ SYNC SCHEDULER: ${job.service} sync failed for user ${job.userId.substring(0, 8)}...`);
        console.log(`📝 SYNC SCHEDULER: Error: ${result.errorMessage}`);
      }

    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ SYNC SCHEDULER: Sync job failed for user ${job.userId.substring(0, 8)}... after ${duration}ms:`, error);
      
      // Log the error to sync_progress table
      try {
        await this.logSyncError(job.userId, job.service, error);
      } catch (logError) {
        console.error('Failed to log sync error:', logError);
      }
    }
  }

  /**
   * Get sync options based on job priority and type
   */
  private getSyncOptions(job: {
    priority: 'high' | 'medium' | 'low';
    reason: string;
  }): { incremental?: boolean; maxItems?: number; since?: string } {
    const options: { incremental?: boolean; maxItems?: number; since?: string } = {};

    // Set max items based on priority
    switch (job.priority) {
      case 'high':
        options.maxItems = 1000; // More comprehensive sync for high priority
        break;
      case 'medium':
        options.maxItems = 500; // Standard sync
        options.incremental = true; // Use incremental for regular syncs
        break;
      case 'low':
        options.maxItems = 100; // Light sync for new users
        break;
    }

    // Adjust based on reason
    if (job.reason.includes('First time')) {
      options.incremental = false; // Full sync for new users
      options.maxItems = 200; // Limit initial sync
    } else if (job.reason.includes('Retry failed')) {
      options.incremental = true; // Incremental for retries
    } else if (job.reason.includes('Periodic')) {
      options.incremental = true; // Always incremental for periodic syncs
    }

    return options;
  }

  /**
   * Log sync errors to the database
   */
  private async logSyncError(userId: string, service: 'gmail' | 'hubspot', error: any): Promise<void> {
    try {
      const supabase = this.db.getClient();
      
      await supabase
        .from('sync_progress')
        .upsert({
          user_id: userId,
          source: service,
          status: 'failed',
          error_message: error instanceof Error ? error.message : String(error),
          updated_at: new Date().toISOString()
        }, {
          onConflict: 'user_id,source'
        });
        
    } catch (logError) {
      console.error('Failed to log sync error to database:', logError);
    }
  }

  /**
   * Remove duplicate jobs and prioritize them
   */
  private deduplicateAndPrioritize(jobs: Array<{
    userId: string;
    service: 'gmail' | 'hubspot';
    priority: 'high' | 'medium' | 'low';
    reason: string;
  }>): Array<{
    userId: string;
    service: 'gmail' | 'hubspot';
    priority: 'high' | 'medium' | 'low';
    reason: string;
  }> {
    const jobMap = new Map<string, {
      userId: string;
      service: 'gmail' | 'hubspot';
      priority: 'high' | 'medium' | 'low';
      reason: string;
    }>();

    const priorityOrder = { high: 3, medium: 2, low: 1 };

    // Keep highest priority job for each user+service combination
    jobs.forEach(job => {
      const key = `${job.userId}-${job.service}`;
      const existing = jobMap.get(key);
      
      if (!existing || priorityOrder[job.priority] > priorityOrder[existing.priority]) {
        jobMap.set(key, job);
      }
    });

    // Sort by priority (high first)
    return Array.from(jobMap.values()).sort((a, b) => 
      priorityOrder[b.priority] - priorityOrder[a.priority]
    );
  }

  /**
   * Helper functions for time thresholds
   */
  private getRetryThreshold(): Date {
    // Retry failed syncs that are less than 2 hours old
    return new Date(Date.now() - 2 * 60 * 60 * 1000);
  }

  private getStaleThreshold(): Date {
    // Consider syncs stale if they're older than 6 hours
    return new Date(Date.now() - 6 * 60 * 60 * 1000);
  }

  private getStuckThreshold(): Date {
    // Consider syncs stuck if they've been running for more than 30 minutes
    return new Date(Date.now() - 30 * 60 * 1000);
  }

  /**
   * Utility functions
   */
  private chunkArray<T>(array: T[], chunkSize: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += chunkSize) {
      chunks.push(array.slice(i, i + chunkSize));
    }
    return chunks;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
