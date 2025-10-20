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
  private static syncInProgress = false; // Global sync lock

  constructor(env: Env) {
    this.env = env;
    this.db = new DatabaseService(env);
    this.syncService = new SyncService(env);
  }

  /**
   * Main scheduler function called by cron job every 5 minutes
   */
  async runScheduledSync(): Promise<void> {
    // Check if another sync is already running
    if (SyncSchedulerService.syncInProgress) {
      console.log('⏸️ SYNC SCHEDULER: Another sync is already in progress, skipping this run');
      return;
    }

    try {
      SyncSchedulerService.syncInProgress = true;
      console.log('🕐 SYNC SCHEDULER: Starting scheduled sync check at', new Date().toISOString());

      // Get users who need sync
      const usersToSync = await this.getUsersNeedingSync();
      
      // Enhanced logging
      console.log(`📊 SYNC SCHEDULER: Found ${usersToSync.length} users needing sync`);
      if (usersToSync.length > 0) {
        console.log('📋 SYNC SCHEDULER: Sync jobs breakdown:');
        const breakdown = usersToSync.reduce((acc, user) => {
          const key = `${user.service}-${user.priority}`;
          acc[key] = (acc[key] || 0) + 1;
          return acc;
        }, {} as Record<string, number>);
        console.log('📊 SYNC SCHEDULER: Jobs by service/priority:', breakdown);
      }

      if (usersToSync.length === 0) {
        console.log('✅ SYNC SCHEDULER: No users need sync at this time');
        return;
      }

      // Process sync jobs sequentially to avoid subrequest limits
      await this.processSyncJobs(usersToSync);

    } catch (error) {
      console.error('❌ SYNC SCHEDULER ERROR:', error);
    } finally {
      SyncSchedulerService.syncInProgress = false;
      console.log('🔓 SYNC SCHEDULER: Released sync lock');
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

      // Debug: Show current sync progress status
      const { data: allSyncs, error: debugError } = await supabase
        .from('sync_progress')
        .select('user_id, source, status, updated_at, error_message')
        .order('updated_at', { ascending: false });

      if (allSyncs && !debugError) {
        console.log(`🔍 SYNC SCHEDULER DEBUG: Current sync_progress table status:`);
        const statusCounts = allSyncs.reduce((acc, sync) => {
          acc[sync.status] = (acc[sync.status] || 0) + 1;
          return acc;
        }, {} as Record<string, number>);
        console.log(`📊 SYNC SCHEDULER DEBUG: Status counts:`, statusCounts);
        
        // Show recent syncs
        const recentSyncs = allSyncs.slice(0, 5);
        console.log(`🕐 SYNC SCHEDULER DEBUG: Recent syncs:`, recentSyncs.map(s => ({
          user: s.user_id.substring(0, 8) + '...',
          source: s.source,
          status: s.status,
          updated: s.updated_at,
          error: s.error_message?.substring(0, 50) + (s.error_message?.length > 50 ? '...' : '')
        })));
      }

      // 1. Users with failed syncs (retry mechanism) - but skip authentication failures
      const { data: failedSyncs, error: failedError } = await supabase
        .from('sync_progress')
        .select('user_id, source, updated_at, error_message')
        .eq('status', 'failed')
        .gte('updated_at', this.getRetryThreshold().toISOString()); // Only retry recent failures

      console.log(`🔍 SYNC SCHEDULER: Found ${failedSyncs?.length || 0} failed syncs to potentially retry`);

      if (failedSyncs && !failedError) {
        let skippedAuthErrors = 0;
        failedSyncs.forEach(sync => {
          // Skip users who need re-authentication - they can't sync until they reconnect
          const isAuthError = sync.error_message && (
            sync.error_message.includes('Authentication required') ||
            sync.error_message.includes('authentication has expired') ||
            sync.error_message.includes('reconnect your account')
          );
          
          if (!isAuthError) {
            usersToSync.push({
              userId: sync.user_id,
              service: sync.source as 'gmail' | 'hubspot',
              priority: 'high',
              reason: `Retry failed sync: ${sync.error_message}`
            });
          } else {
            skippedAuthErrors++;
            console.log(`⏸️ SYNC SCHEDULER: Skipping user ${sync.user_id.substring(0, 8)}... (${sync.source}) - needs re-authentication`);
          }
        });
        if (skippedAuthErrors > 0) {
          console.log(`⏸️ SYNC SCHEDULER: Skipped ${skippedAuthErrors} users needing re-authentication`);
        }
      }

      // 2. Users with stuck in_progress syncs (reset and retry)
      const { data: stuckSyncs, error: stuckError } = await supabase
        .from('sync_progress')
        .select('user_id, source, updated_at, started_at')
        .eq('status', 'in_progress')
        .lt('updated_at', this.getStuckThreshold().toISOString()); // Stuck for more than 30 minutes

      console.log(`🔍 SYNC SCHEDULER: Found ${stuckSyncs?.length || 0} stuck in_progress syncs`);

      if (stuckSyncs && !stuckError) {
        stuckSyncs.forEach(sync => {
          console.log(`🔄 SYNC SCHEDULER: Found stuck sync for user ${sync.user_id.substring(0, 8)}... (${sync.source}) - resetting`);
          usersToSync.push({
            userId: sync.user_id,
            service: sync.source as 'gmail' | 'hubspot',
            priority: 'high',
            reason: `Reset stuck sync - running since: ${sync.started_at || sync.updated_at}`
          });
        });
      }

      // 3. Users with no recent syncs (periodic sync)
      const { data: staleSyncs, error: staleError } = await supabase
        .from('sync_progress')
        .select('user_id, source, completed_at')
        .eq('status', 'completed')
        .lt('completed_at', this.getStaleThreshold().toISOString());

      console.log(`🔍 SYNC SCHEDULER: Found ${staleSyncs?.length || 0} stale completed syncs`);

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

      // 4. Users who have OAuth credentials but never synced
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
    const maxConcurrentJobs = 1; // Process one sync at a time to avoid subrequest limits
    const chunks = this.chunkArray(jobs, maxConcurrentJobs);

    for (const chunk of chunks) {
      console.log(`🔄 SYNC SCHEDULER: Processing batch of ${chunk.length} sync jobs (sequential to avoid subrequest limits)`);
      
      // Process jobs sequentially to avoid subrequest limit issues
      for (const job of chunk) {
        try {
          await this.executeSyncJob(job);
        } catch (error) {
          console.error(`Error in sync job for user ${job.userId.substring(0, 8)}... (${job.service}):`, error);
        }
        
        // Small delay between individual jobs
        if (chunk.indexOf(job) < chunk.length - 1) {
          await this.delay(1000); // 1 second delay between individual jobs
        }
      }

      // Delay between batches (though with maxConcurrentJobs=1, each chunk has only 1 job)
      if (chunks.indexOf(chunk) < chunks.length - 1) {
        await this.delay(3000); // 3 second delay between jobs for subrequest limit recovery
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
      const errorMessage = error instanceof Error ? error.message : String(error);
      
      // Check if this is an authentication error
      if (errorMessage.includes('authentication has expired') || 
          errorMessage.includes('reconnect your') || 
          errorMessage.includes('Authentication required')) {
        
        console.warn(`🔒 SYNC SCHEDULER: Authentication required for user ${job.userId.substring(0, 8)}... (${job.service})`);
        console.log(`📝 SYNC SCHEDULER: User needs to reconnect their ${job.service === 'gmail' ? 'Google' : 'HubSpot'} account`);
        
        // Don't treat authentication errors as critical failures - just log them
        await this.logSyncError(job.userId, job.service, new Error('Authentication required - please reconnect your account'));
        
      } else {
        console.error(`❌ SYNC SCHEDULER: Sync job failed for user ${job.userId.substring(0, 8)}... after ${duration}ms:`, error);
        
        // Log the error to sync_progress table
        try {
          await this.logSyncError(job.userId, job.service, error);
        } catch (logError) {
          console.error('Failed to log sync error:', logError);
        }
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

    // Set max items based on priority (conservative due to subrequest limits)
    switch (job.priority) {
      case 'high':
        options.maxItems = 20; // Conservative for high priority
        break;
      case 'medium':
        options.maxItems = 15; // Standard sync
        options.incremental = true; // Use incremental for regular syncs
        break;
      case 'low':
        options.maxItems = 10; // Light sync for new users
        break;
    }

    // Adjust based on reason
    if (job.reason.includes('First time')) {
      options.incremental = false; // Full sync for new users
      options.maxItems = 15; // Conservative initial sync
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
